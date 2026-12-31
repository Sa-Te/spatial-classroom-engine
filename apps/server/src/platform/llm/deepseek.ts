/**
 * The DeepSeek adapter (docs/TECHNICAL_DESIGN.md §5; frozen decisions
 * `P6V-adapter`, `P6V-usage`, `P6V-errors`, `P6V-wiring`, `P6V-json-output`,
 * `P6V-adapter-timeout`).
 *
 * One LlmProvider behind the port: OpenAI-compatible chat completions at
 * https://api.deepseek.com, outbound only through `guardedFetch` with the host
 * allowlisted and https-only, and repairs bounded by `completeWithRepair` — the
 * adapter never re-implements the repair loop. The transport is injected so
 * every test runs offline.
 *
 * Request shape is model + messages + `response_format: { type: 'json_object' }`;
 * the last user message carries a JSON-only instruction (one json object, no
 * prose, no markdown fences) plus the JSON Schema rendered from the caller's
 * schema via `toJSONSchema` (P6V-json-output). A schema that cannot be rendered
 * falls back to the schema-less instruction and the caller is not asked to
 * change the schema. The key travels only in the Authorization header and
 * never reaches a message, a log, a thrown error or the instruction.
 */
import type { ZodType } from '@sce/contracts';

import { guardedFetch } from '../http/guarded-fetch.js';
import { completeWithRepair } from './repair.js';
import {
  ProviderError,
  type LlmCallResult,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
} from './provider.js';

export const DEEPSEEK_CHAT_COMPLETIONS_URL = 'https://api.deepseek.com/chat/completions';

/**
 * Per-call timeout handed to `guardedFetch` (`P6V-adapter-timeout`). T79's
 * failed research stage spanned 67,619.6 ms across two attempts (~33.8 s each)
 * and a T79B capture hit the guard's 10,000 ms default before headers. 60,000 ms
 * per call gives ~1.8x headroom over the measured per-attempt duration while
 * still bounding a hung call. The guard default stays unchanged for other
 * callers.
 */
export const DEEPSEEK_TIMEOUT_MS = 60_000;

/**
 * The DeepSeek JSON output mode needs both `response_format: { type: 'json_object' }`
 * and the word "json" plus a shape in the prompt. The instruction carries no
 * request or environment content — only this fixed wording and the caller's
 * schema rendered as JSON Schema.
 */
const JSON_ONLY_INSTRUCTION =
  'Respond with exactly one json object only: no prose, no markdown fences, and nothing before or after the object.';

function jsonInstructionFor<T>(schema: ZodType<T>): string {
  let rendered: string | undefined;
  try {
    // Zod v4's schema method is the same renderer as z.toJSONSchema; schemas
    // that cannot be rendered (refinements, transforms, dates) throw here.
    rendered = JSON.stringify(schema.toJSONSchema());
  } catch {
    rendered = undefined;
  }
  if (rendered === undefined || rendered.length === 0) return JSON_ONLY_INSTRUCTION;
  return `${JSON_ONLY_INSTRUCTION} The json object must match this JSON Schema: ${rendered}`;
}

/**
 * Pinned peak cache-miss prices in nanodollars per token: $0.30 per million
 * input tokens is 300 nanodollars per token, $1.20 per million output tokens is
 * 1200. Off-peak is half price, so the estimate is conservative (P6V-provider).
 * Integer nanodollars keep the sum exact; six-decimal dollars are micro-dollars.
 */
const INPUT_NANODOLLARS_PER_TOKEN = 300;
const OUTPUT_NANODOLLARS_PER_TOKEN = 1200;
const NANODOLLARS_PER_MICRODOLLAR = 1000;

/** The one request shape the injected transport sees, after the guard's init. */
export interface DeepSeekHttpRequest {
  readonly method: 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly redirect: 'manual';
  readonly signal: AbortSignal;
}

export type DeepSeekTransport = (url: string, request: DeepSeekHttpRequest) => Promise<Response>;

export interface DeepSeekOptions {
  readonly apiKey: string;
  /** The pinned model id (`deepseek-flash`); configuration, never a floating alias. */
  readonly model: string;
  /** Injected so tests use a fake and no network; production uses global fetch. */
  readonly transport?: DeepSeekTransport;
}

const defaultTransport: DeepSeekTransport = (url, request) => fetch(url, request);

function abortedError(request: LlmRequest): ProviderError {
  return new ProviderError(
    'PROVIDER_ABORTED',
    `deepseek call for kind '${request.kind}' was aborted before it answered`,
  );
}

/** A function call so control-flow narrowing cannot assume `aborted` stays false. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function formatMicros(micros: number): string {
  const whole = Math.floor(micros / 1_000_000);
  const fraction = String(micros % 1_000_000).padStart(6, '0');
  return `${whole}.${fraction}`;
}

/** A missing or malformed usage block is a refusal, never a zero-cost call. */
function usageFrom(record: Record<string, unknown>): LlmUsage {
  const rawUsage = record['usage'];
  if (rawUsage === undefined || rawUsage === null) {
    throw new ProviderError('PROVIDER_SCHEMA_MISMATCH', 'deepseek reply carried no usage');
  }
  if (typeof rawUsage !== 'object' || Array.isArray(rawUsage)) {
    throw new ProviderError('PROVIDER_SCHEMA_MISMATCH', 'deepseek reply usage is not an object');
  }
  const usage = rawUsage as Record<string, unknown>;
  const inputTokens = nonNegativeInteger(usage['prompt_tokens']);
  const outputTokens = nonNegativeInteger(usage['completion_tokens']);
  if (inputTokens === null || outputTokens === null) {
    throw new ProviderError(
      'PROVIDER_SCHEMA_MISMATCH',
      'deepseek reply usage has non-integer token counts',
    );
  }
  const nanos =
    inputTokens * INPUT_NANODOLLARS_PER_TOKEN + outputTokens * OUTPUT_NANODOLLARS_PER_TOKEN;
  const micros = Math.floor(
    (nanos + NANODOLLARS_PER_MICRODOLLAR / 2) / NANODOLLARS_PER_MICRODOLLAR,
  );
  return { inputTokens, outputTokens, estimatedCost: formatMicros(micros) };
}

function replyContentOf(record: Record<string, unknown>): string {
  const choices = record['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ProviderError('PROVIDER_SCHEMA_MISMATCH', 'deepseek reply has no choices');
  }
  const first = choices[0];
  if (typeof first !== 'object' || first === null) {
    throw new ProviderError('PROVIDER_SCHEMA_MISMATCH', 'deepseek reply choice is not an object');
  }
  const message = (first as Record<string, unknown>)['message'];
  if (typeof message !== 'object' || message === null) {
    throw new ProviderError('PROVIDER_SCHEMA_MISMATCH', 'deepseek reply choice has no message');
  }
  const content = (message as Record<string, unknown>)['content'];
  if (typeof content !== 'string') {
    throw new ProviderError('PROVIDER_SCHEMA_MISMATCH', 'deepseek reply message has no content');
  }
  return content;
}

/**
 * Strips at most ONE leading and trailing markdown fence (GOTCHAS §5.5), with
 * an optional language tag on the opening line. Two nested fences lose their
 * outer pair only, so the inner fence fails the JSON parse and one repair runs.
 */
function stripOneFence(content: string): string {
  const trimmed = content.trim();
  if (trimmed.length < 6 || !trimmed.startsWith('```') || !trimmed.endsWith('```')) {
    return trimmed;
  }
  const body = trimmed.slice(3, trimmed.length - 3);
  const firstNewline = body.indexOf('\n');
  if (firstNewline === -1) return body.trim();
  const firstLine = body.slice(0, firstNewline).trim();
  return /^[A-Za-z0-9_-]*$/.test(firstLine) ? body.slice(firstNewline + 1).trim() : body.trim();
}

async function callOnce<T>(
  options: DeepSeekOptions,
  request: LlmRequest,
  schema: ZodType<T>,
  signal: AbortSignal | undefined,
): Promise<LlmCallResult<T>> {
  if (isAborted(signal)) throw abortedError(request);
  const transport = options.transport ?? defaultTransport;
  const messages = [
    ...(request.system === undefined ? [] : [{ role: 'system', content: request.system }]),
    { role: 'user', content: `${request.user}\n\n${jsonInstructionFor(schema)}` },
  ];
  const body = JSON.stringify({
    model: options.model,
    messages,
    response_format: { type: 'json_object' },
  });
  const result = await guardedFetch(DEEPSEEK_CHAT_COMPLETIONS_URL, {
    allowedHosts: ['api.deepseek.com'],
    timeoutMs: DEEPSEEK_TIMEOUT_MS,
    fetchImpl: (url, init) =>
      transport(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
        },
        body,
        redirect: init.redirect,
        signal: init.signal,
      }),
  });
  if (isAborted(signal)) throw abortedError(request);
  if (!result.ok) {
    throw new ProviderError('PROVIDER_UNAVAILABLE', `deepseek request refused: ${result.code}`);
  }
  const { response } = result;
  if (!response.ok) {
    throw new ProviderError(
      'PROVIDER_UNAVAILABLE',
      `deepseek request failed with status ${response.status}`,
    );
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    if (isAborted(signal)) throw abortedError(request);
    throw new ProviderError('PROVIDER_UNAVAILABLE', 'deepseek reply body could not be read');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new ProviderError('PROVIDER_SCHEMA_MISMATCH', 'deepseek reply body was not JSON');
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new ProviderError(
      'PROVIDER_SCHEMA_MISMATCH',
      'deepseek reply body was not a JSON object',
    );
  }
  const record = payload as Record<string, unknown>;
  // Usage is measured before content is parsed so a schema mismatch still
  // carries what that call cost, letting one repair bill both attempts.
  const usage = usageFrom(record);
  const content = replyContentOf(record);
  let parsedContent: unknown;
  try {
    parsedContent = JSON.parse(stripOneFence(content));
  } catch {
    throw new ProviderError(
      'PROVIDER_SCHEMA_MISMATCH',
      'deepseek assistant content was not JSON after one markdown-fence strip',
      usage,
    );
  }
  const parsed = schema.safeParse(parsedContent);
  if (!parsed.success) {
    throw new ProviderError(
      'PROVIDER_SCHEMA_MISMATCH',
      'deepseek assistant content does not satisfy the required output shape',
      usage,
    );
  }
  return { value: parsed.data, usage };
}

/**
 * The provider the composition root wires for `LLM_PROVIDER=deepseek`. Each
 * call is a bounded repair attempt whose failure after two schema mismatches is
 * a ProviderError carrying the existing closed code — never a third call.
 */
export function createDeepSeekProvider(options: DeepSeekOptions): LlmProvider {
  return {
    async complete<T>(
      request: LlmRequest,
      schema: ZodType<T>,
      signal?: AbortSignal,
    ): Promise<LlmCallResult<T>> {
      if (isAborted(signal)) throw abortedError(request);
      const attemptProvider: LlmProvider = {
        complete<T>(attemptRequest: LlmRequest, attemptSchema: ZodType<T>) {
          return callOnce(options, attemptRequest, attemptSchema, signal);
        },
      };
      const repaired = await completeWithRepair(attemptProvider, request, schema);
      if (!repaired.ok) {
        throw new ProviderError(repaired.refusal.providerCode, repaired.refusal.message);
      }
      return { value: repaired.value, usage: repaired.usage };
    },
  };
}

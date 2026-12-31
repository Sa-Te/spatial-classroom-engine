/**
 * The repair retry bound (docs/TECHNICAL_DESIGN.md §17; frozen decisions
 * P6-repair and P6-repair-contract): call the provider once, repair one
 * PROVIDER_SCHEMA_MISMATCH with a single second call, then stop.
 *
 * The wrapper bounds attempts only. Stripping markdown fences (GOTCHAS §5.5)
 * belongs to the adapter; this module passes the caller's output type straight
 * through and writes no accounting row. `attempts` and `units` are the call
 * count (1 or 2) and `usage` sums every call made, so a repair bills both.
 */
import type { ZodType } from '@sce/contracts';
import {
  ProviderError,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
  type ProviderErrorCode,
} from './provider.js';

export const REPAIR_FAILURE_SUMMARY_MAX_CHARS = 400;

const REPAIR_PROMPT_PREFIX =
  'Your previous reply did not match the required output format. Return only a corrected reply. Failure: ';

export type RepairAttempts = 1 | 2;

export interface RepairSuccess<T> {
  readonly ok: true;
  readonly value: T;
  readonly attempts: RepairAttempts;
  readonly units: RepairAttempts;
  /** Summed usage of every call made: one call normally, both calls after a repair. */
  readonly usage: LlmUsage;
}

export interface RepairRefusal {
  readonly code: 'REPAIR_EXHAUSTED';
  readonly attempts: 2;
  readonly providerCode: ProviderErrorCode;
  readonly message: string;
}

export type RepairResult<T> =
  RepairSuccess<T> | { readonly ok: false; readonly refusal: RepairRefusal };

function boundedFailureSummary(message: string): string {
  return message.slice(0, REPAIR_FAILURE_SUMMARY_MAX_CHARS);
}

/**
 * Usage strings are six-decimal numeric strings from the adapter. Summing in
 * integer micro-dollars keeps the total exact and a malformed string throws
 * instead of entering a result as NaN.
 */
function costMicros(estimatedCost: string): number {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(estimatedCost);
  if (match === null) {
    throw new Error(`usage: estimatedCost "${estimatedCost}" is not a decimal cost string`);
  }
  const whole = Number(match[1] ?? '0');
  const fraction = (match[2] ?? '').padEnd(6, '0');
  return whole * 1_000_000 + Number(fraction);
}

function costStringOf(micros: number): string {
  const whole = Math.floor(micros / 1_000_000);
  const fraction = String(micros % 1_000_000).padStart(6, '0');
  return `${whole}.${fraction}`;
}

function sumUsage(parts: readonly (LlmUsage | undefined)[]): LlmUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let micros = 0;
  for (const usage of parts) {
    if (usage === undefined) continue;
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
    micros += costMicros(usage.estimatedCost);
  }
  return { inputTokens, outputTokens, estimatedCost: costStringOf(micros) };
}

function repairRequestFor(request: LlmRequest, failure: ProviderError): LlmRequest {
  return {
    ...request,
    promptVersion: `${request.promptVersion}:repair`,
    user: `${request.user}\n\n${REPAIR_PROMPT_PREFIX}${boundedFailureSummary(failure.message)}`,
  };
}

function isRepairable(error: unknown): error is ProviderError {
  return error instanceof ProviderError && error.code === 'PROVIDER_SCHEMA_MISMATCH';
}

async function repairAfterMismatch<T>(
  provider: LlmProvider,
  request: LlmRequest,
  outputSchema: ZodType<T>,
  firstFailure: ProviderError,
): Promise<RepairResult<T>> {
  try {
    const { value, usage } = await provider.complete(
      repairRequestFor(request, firstFailure),
      outputSchema,
    );
    return { ok: true, value, attempts: 2, units: 2, usage: sumUsage([firstFailure.usage, usage]) };
  } catch (error: unknown) {
    if (!isRepairable(error)) throw error;
    return {
      ok: false,
      refusal: {
        code: 'REPAIR_EXHAUSTED',
        attempts: 2,
        providerCode: error.code,
        message: `repair exhausted after 2 attempts: ${error.code}`,
      },
    };
  }
}

/**
 * Returns a typed result for a mismatched reply and never throws for one: a
 * second mismatch is the REPAIR_EXHAUSTED refusal. PROVIDER_ABORTED,
 * PROVIDER_NO_FIXTURE and any non-provider error are rethrown unchanged and
 * never repaired — an abort is the caller's signal, not a model mistake.
 */
export async function completeWithRepair<T>(
  provider: LlmProvider,
  request: LlmRequest,
  outputSchema: ZodType<T>,
): Promise<RepairResult<T>> {
  try {
    const { value, usage } = await provider.complete(request, outputSchema);
    return { ok: true, value, attempts: 1, units: 1, usage: sumUsage([usage]) };
  } catch (error: unknown) {
    if (!isRepairable(error)) throw error;
    return repairAfterMismatch(provider, request, outputSchema, error);
  }
}

import { afterEach, describe, expect, it, vi } from 'vitest';

import { SourceSchema, type Source, type ZodType } from '@sce/contracts';

import {
  DEEPSEEK_TIMEOUT_MS,
  createDeepSeekProvider,
  type DeepSeekHttpRequest,
  type DeepSeekTransport,
} from './deepseek.js';
import { ProviderError, type LlmRequest } from './provider.js';

// Every call runs against an injected transport: no fetch, no network, no key.
const TEST_KEY = 'unit-test-key-not-real';
const TEST_MODEL = 'deepseek-flash';
const CHAT_URL = 'https://api.deepseek.com/chat/completions';

const SOURCE: Source = {
  id: 'src-1',
  url: 'https://example.org/axial-tilt',
  title: 'Axial tilt',
  publisher: 'Example Observatory',
  retrievedAt: '2026-12-01T00:00:00.000Z',
  excerpt: 'Earth rotates on an axis tilted 23.4 degrees from its orbital plane.',
};

const REQUEST: LlmRequest = {
  kind: 'research',
  promptVersion: 'research-v1',
  system: 'Answer with one source record.',
  user: 'produce the research artefact',
};

const USAGE = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 };

interface RecordedCall {
  readonly url: string;
  readonly request: DeepSeekHttpRequest;
  readonly body: {
    readonly model?: unknown;
    readonly response_format?: unknown;
    readonly messages?: readonly { readonly role?: unknown; readonly content?: unknown }[];
  };
}

function completionResponse(content: string, usage: unknown = USAGE, status = 200): Response {
  const body = {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    model: TEST_MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    ...(usage === null ? {} : { usage }),
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function recordingTransport(
  respond: (request: DeepSeekHttpRequest, callIndex: number) => Response | Promise<Response>,
): { readonly transport: DeepSeekTransport; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const transport: DeepSeekTransport = async (url, request) => {
    calls.push({ url, request, body: JSON.parse(request.body) as RecordedCall['body'] });
    return await respond(request, calls.length - 1);
  };
  return { transport, calls };
}

function lastUserContent(call: RecordedCall | undefined): string {
  if (call === undefined) throw new Error('expected a recorded call');
  const content = call.body.messages?.at(-1)?.content;
  if (typeof content !== 'string') throw new Error('expected a string user content');
  return content;
}

function unrenderableSchema(): ZodType<Source> {
  return {
    safeParse: (value: unknown) => SourceSchema.safeParse(value),
    toJSONSchema() {
      throw new Error('schema cannot be rendered as JSON Schema');
    },
  } as unknown as ZodType<Source>;
}

function schemaWithoutJsonRendering(): ZodType<Source> {
  return {
    safeParse: (value: unknown) => SourceSchema.safeParse(value),
  } as unknown as ZodType<Source>;
}

function providerWith(transport: DeepSeekTransport) {
  return createDeepSeekProvider({ apiKey: TEST_KEY, model: TEST_MODEL, transport });
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof ProviderError) return error;
    throw new Error('expected a ProviderError');
  }
  throw new Error('expected the call to refuse');
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('deepseek adapter — request shape', () => {
  it('posts model, response_format and system/user messages to the chat completions URL with bearer auth', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    if (call === undefined) throw new Error('expected one transport call');
    expect(call.url).toBe(CHAT_URL);
    expect(call.request.method).toBe('POST');
    expect(call.request.redirect).toBe('manual');
    expect(call.request.signal).toBeInstanceOf(AbortSignal);
    expect(call.request.headers['content-type']).toBe('application/json');
    expect(call.request.headers.authorization).toBe(`Bearer ${TEST_KEY}`);
    expect(Object.keys(call.body).sort()).toEqual(['messages', 'model', 'response_format']);
    expect(call.body.model).toBe(TEST_MODEL);
    expect(call.body.response_format).toEqual({ type: 'json_object' });
    const messages = call.body.messages ?? [];
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ role: 'system', content: REQUEST.system });
    expect(messages[1]?.role).toBe('user');
    expect(String(messages[1]?.content).startsWith(REQUEST.user)).toBe(true);
  });

  it('omits the system message when the request has no system prompt', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    await providerWith(fake.transport).complete({ ...REQUEST, system: undefined }, SourceSchema);

    const call = fake.calls[0];
    if (call === undefined) throw new Error('expected one transport call');
    const messages = call.body.messages ?? [];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('user');
    expect(String(messages[0]?.content).startsWith(REQUEST.user)).toBe(true);
  });

  it('never touches the global fetch when a transport is injected', async () => {
    const networkSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('global fetch was called');
    });
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
    expect(networkSpy).not.toHaveBeenCalled();
  });
});

describe('deepseek adapter — JSON output contract', () => {
  it('appends a JSON-only instruction containing the schema rendered via toJSONSchema to the last user message', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    const call = fake.calls[0];
    if (call === undefined) throw new Error('expected one transport call');
    expect(call.body.response_format).toEqual({ type: 'json_object' });
    const content = lastUserContent(call);
    expect(content.startsWith(REQUEST.user)).toBe(true);
    // The appended instruction, not the caller's request text, carries the contract.
    const appended = content.slice(REQUEST.user.length);
    expect(appended).toContain('json');
    expect(appended.toLowerCase()).toContain('one json object');
    expect(appended).toContain('no prose');
    expect(appended).toContain('markdown fences');
    expect(appended).not.toContain('```');
    const rendered = JSON.stringify(SourceSchema.toJSONSchema());
    expect(appended).toContain(rendered);
    expect(appended).toContain('"url"');
  });

  it('falls back to a schema-less JSON-only instruction when toJSONSchema throws, without failing the call', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    const result = await providerWith(fake.transport).complete(REQUEST, unrenderableSchema());

    expect(result.value).toEqual(SOURCE);
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    if (call === undefined) throw new Error('expected one transport call');
    expect(call.body.response_format).toEqual({ type: 'json_object' });
    const appended = lastUserContent(call).slice(REQUEST.user.length);
    expect(appended).toContain('json');
    expect(appended).toContain('no prose');
    expect(appended).toContain('markdown fences');
    expect(appended).not.toContain('```');
    expect(appended).not.toContain('"properties"');
    expect(appended).not.toContain(JSON.stringify(SourceSchema.toJSONSchema()));
  });

  it('falls back to a schema-less JSON-only instruction when the schema has no toJSONSchema method', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    const result = await providerWith(fake.transport).complete(
      REQUEST,
      schemaWithoutJsonRendering(),
    );

    expect(result.value).toEqual(SOURCE);
    const call = fake.calls[0];
    if (call === undefined) throw new Error('expected one transport call');
    expect(call.body.response_format).toEqual({ type: 'json_object' });
    const appended = lastUserContent(call).slice(REQUEST.user.length);
    expect(appended).toContain('json');
    expect(appended).toContain('no prose');
    expect(appended).not.toContain('"properties"');
  });

  it('sends response_format and the JSON-only instruction on the repair attempt too', async () => {
    const invalid = JSON.stringify({ ...SOURCE, url: 'not a url' });
    const fake = recordingTransport((_request, callIndex) =>
      callIndex === 0 ? completionResponse(invalid) : completionResponse(JSON.stringify(SOURCE)),
    );

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
    expect(fake.calls).toHaveLength(2);
    const rendered = JSON.stringify(SourceSchema.toJSONSchema());
    for (const call of fake.calls) {
      expect(call.body.response_format).toEqual({ type: 'json_object' });
      const content = lastUserContent(call);
      expect(content).toContain('json');
      expect(content).toContain('no prose');
      expect(content).toContain('markdown fences');
      expect(content).toContain(rendered);
    }
    expect(lastUserContent(fake.calls[0])).not.toContain(
      'previous reply did not match the required output format',
    );
    expect(lastUserContent(fake.calls[1])).toContain(
      'previous reply did not match the required output format',
    );
  });

  it('never copies a planted key-looking environment value into the request body or instruction', async () => {
    const plantedKey = ['sk-planted-env', 'sentinel', 'do-not-print'].join('-');
    const envName = 'LLM_API_KEY';
    const previous = process.env[envName];
    process.env[envName] = plantedKey;
    try {
      const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));
      const provider = createDeepSeekProvider({
        apiKey: plantedKey,
        model: TEST_MODEL,
        transport: fake.transport,
      });

      const result = await provider.complete(REQUEST, SourceSchema);

      expect(result.value).toEqual(SOURCE);
      const call = fake.calls[0];
      if (call === undefined) throw new Error('expected one transport call');
      // The key is allowed only in the Authorization header, never in the body.
      expect(call.request.headers.authorization).toBe(`Bearer ${plantedKey}`);
      expect(call.request.body).not.toContain(plantedKey);
      expect(JSON.stringify(call.body)).not.toContain(plantedKey);
      const appended = lastUserContent(call).slice(REQUEST.user.length);
      expect(appended).not.toContain(plantedKey);
      expect(appended).not.toContain('sk-planted-env');
    } finally {
      if (previous === undefined) delete process.env[envName];
      else process.env[envName] = previous;
    }
  });
});

describe('deepseek adapter — usage arithmetic', () => {
  it('prices 1000 prompt and 500 completion tokens as 0.000900', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.usage).toEqual({
      inputTokens: 1000,
      outputTokens: 500,
      estimatedCost: '0.000900',
    });
  });

  it('prices 2000 prompt and 1000 completion tokens as 0.001800', async () => {
    const fake = recordingTransport(() =>
      completionResponse(JSON.stringify(SOURCE), {
        prompt_tokens: 2000,
        completion_tokens: 1000,
        total_tokens: 3000,
      }),
    );

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.usage.estimatedCost).toBe('0.001800');
  });

  it('rounds 1 prompt + 1 completion token to 0.000002 in integer arithmetic', async () => {
    const fake = recordingTransport(() =>
      completionResponse(JSON.stringify(SOURCE), {
        prompt_tokens: 1,
        completion_tokens: 1,
        total_tokens: 2,
      }),
    );

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    // 1 * $0.30/M + 1 * $1.20/M = $0.0000015, rounded half-up to six decimals.
    expect(result.usage.estimatedCost).toBe('0.000002');
  });

  it('refuses a response with no usage instead of metering zero, after one repair', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE), null));

    const error = await failureOf(providerWith(fake.transport).complete(REQUEST, SourceSchema));

    expect(error.code).toBe('PROVIDER_SCHEMA_MISMATCH');
    expect(fake.calls).toHaveLength(2);
  });

  it.each([
    { prompt_tokens: -1, completion_tokens: 5 },
    { prompt_tokens: 1.5, completion_tokens: 5 },
    { prompt_tokens: 5 },
    { prompt_tokens: '5', completion_tokens: 5 },
  ])('refuses malformed usage %p as a schema mismatch', async (usage) => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE), usage));

    const error = await failureOf(providerWith(fake.transport).complete(REQUEST, SourceSchema));

    expect(error.code).toBe('PROVIDER_SCHEMA_MISMATCH');
    expect(fake.calls).toHaveLength(2);
  });
});

describe('deepseek adapter — fences and parsing', () => {
  it('parses unfenced JSON content', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
  });

  it('strips one leading and trailing fence and its language tag, then parses', async () => {
    const fenced = '```json\n' + JSON.stringify(SOURCE) + '\n```';
    const fake = recordingTransport(() => completionResponse(fenced));

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
    expect(fake.calls).toHaveLength(1);
  });

  it('treats two nested fences as a schema mismatch and repairs exactly once', async () => {
    const doubleFenced = '```json\n```json\n' + JSON.stringify(SOURCE) + '\n```\n```';
    const firstUsage = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 };
    const secondUsage = { prompt_tokens: 2000, completion_tokens: 1000, total_tokens: 3000 };
    const fake = recordingTransport((_request, callIndex) =>
      callIndex === 0
        ? completionResponse(doubleFenced, firstUsage)
        : completionResponse(JSON.stringify(SOURCE), secondUsage),
    );

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
    expect(fake.calls).toHaveLength(2);
    // The second call came from the shared repair wrapper, not a re-implementation.
    const repairUser = fake.calls[1]?.body.messages?.at(-1)?.content;
    expect(typeof repairUser).toBe('string');
    expect(String(repairUser)).toContain('previous reply did not match the required output format');
    // Attempts 2 bills both calls: 0.000900 + 0.001800 = 0.002700.
    expect(result.usage).toEqual({
      inputTokens: 3000,
      outputTokens: 1500,
      estimatedCost: '0.002700',
    });
  });

  it('throws PROVIDER_SCHEMA_MISMATCH when both replies are double-fenced, after two calls', async () => {
    const doubleFenced = '```json\n```json\n' + JSON.stringify(SOURCE) + '\n```\n```';
    const fake = recordingTransport(() => completionResponse(doubleFenced));

    const error = await failureOf(providerWith(fake.transport).complete(REQUEST, SourceSchema));

    expect(error.code).toBe('PROVIDER_SCHEMA_MISMATCH');
    expect(fake.calls).toHaveLength(2);
  });

  it('refuses an unparseable response body as PROVIDER_SCHEMA_MISMATCH, then one repair succeeds', async () => {
    const fake = recordingTransport((_request, callIndex) =>
      callIndex === 0
        ? new Response('<html>not json</html>', { status: 200 })
        : completionResponse(JSON.stringify(SOURCE)),
    );

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
    expect(fake.calls).toHaveLength(2);
    expect(result.usage.estimatedCost).toBe('0.000900');
  });

  it('refuses content failing the caller schema as PROVIDER_SCHEMA_MISMATCH and repairs once', async () => {
    const invalid = JSON.stringify({ ...SOURCE, url: 'not a url' });
    const fake = recordingTransport((_request, callIndex) =>
      callIndex === 0 ? completionResponse(invalid) : completionResponse(JSON.stringify(SOURCE)),
    );

    const result = await providerWith(fake.transport).complete(REQUEST, SourceSchema);

    expect(result.value).toEqual(SOURCE);
    expect(fake.calls).toHaveLength(2);
  });
});

describe('deepseek adapter — error mapping', () => {
  it('maps a non-2xx reply to PROVIDER_UNAVAILABLE with the status and never repairs', async () => {
    const fake = recordingTransport(() => new Response('upstream error', { status: 503 }));

    const error = await failureOf(providerWith(fake.transport).complete(REQUEST, SourceSchema));

    expect(error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(error.message).toContain('503');
    expect(error.message).not.toContain(TEST_KEY);
    expect(fake.calls).toHaveLength(1);
  });

  it('maps a transport refusal to PROVIDER_UNAVAILABLE without repairing or leaking the key', async () => {
    const fake = recordingTransport(() => Promise.reject(new Error('socket hang up')));

    const error = await failureOf(providerWith(fake.transport).complete(REQUEST, SourceSchema));

    expect(error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(error.message).not.toContain(TEST_KEY);
    expect(fake.calls).toHaveLength(1);
  });

  it('maps an already-aborted signal to PROVIDER_ABORTED before any transport call', async () => {
    const fake = recordingTransport(() => completionResponse(JSON.stringify(SOURCE)));
    const controller = new AbortController();
    controller.abort();

    const error = await failureOf(
      providerWith(fake.transport).complete(REQUEST, SourceSchema, controller.signal),
    );

    expect(error.code).toBe('PROVIDER_ABORTED');
    expect(fake.calls).toHaveLength(0);
  });

  it('maps an abort that fires before the transport resolves to PROVIDER_ABORTED', async () => {
    const controller = new AbortController();
    const fake = recordingTransport(() => {
      controller.abort();
      return completionResponse(JSON.stringify(SOURCE));
    });

    const error = await failureOf(
      providerWith(fake.transport).complete(REQUEST, SourceSchema, controller.signal),
    );

    expect(error.code).toBe('PROVIDER_ABORTED');
    expect(fake.calls).toHaveLength(1);
  });
});

describe('deepseek adapter — timeout', () => {
  it('passes the adapter timeout so the 10 000 ms guard default does not abort a slow call, then maps TIMEOUT to PROVIDER_UNAVAILABLE', async () => {
    vi.useFakeTimers();
    const fake = recordingTransport(() => new Promise<Response>(() => {}));
    const pending = providerWith(fake.transport).complete(REQUEST, SourceSchema);
    const settled = failureOf(pending);
    let done = false;
    void settled.then(
      () => {
        done = true;
      },
      () => {
        done = true;
      },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(1);
    // Beyond the 10 000 ms guard default: the adapter must have passed its own timeout.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(DEEPSEEK_TIMEOUT_MS - 10_001);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const error = await settled;
    expect(error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(error.message).toContain('TIMEOUT');
    expect(error.message).not.toContain(TEST_KEY);
    expect(fake.calls).toHaveLength(1);
  });
});

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiErrorSchema, BuildEventViewSchema, type BuildEventView } from '@sce/contracts';

import { buildApp } from './app.js';
import * as schema from './db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from './db/test-database.js';
import { MockLlmProvider } from './platform/llm/mock.js';
import { MockTtsProvider } from './platform/tts/mock.js';
import { recordBuildEvent, type BuildDeps } from './modules/builder/builder.js';
import { createSession } from './modules/session/session.js';
import { PRODUCTION_LIMITS, type RequestLimits } from './security/limits.js';
import { GENEROUS_TEST_LIMITS } from './test-helpers/limits.js';

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;

type EventState =
  | 'queued'
  | 'researching'
  | 'planning'
  | 'composing'
  | 'directing'
  | 'validating'
  | 'ready'
  | 'failed';

let db: NodePgDatabase<typeof schema>;
let buildDeps: BuildDeps;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  buildDeps = {
    db,
    llm: new MockLlmProvider({}),
    tts: new MockTtsProvider('withWordTimings'),
    provider: 'mock',
    model: 'mock-llm-v1',
    promptVersion: 'build-v1',
    voiceId: 'teacher.maya',
  };
});

afterAll(async () => {
  await closeTestDatabase();
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function addTestRoutes(app: FastifyInstance, slowMs = 300): void {
  void app.register(async (instance) => {
    instance.post('/__limits/echo', async () => ({ ok: true }));
    instance.post('/__limits/slow', async () => {
      await delay(slowMs);
      return { ok: true };
    });
    instance.post('/__limits/fast', async () => {
      await delay(20);
      return { ok: true };
    });
    for (const path of ['/__limits/rate/a', '/__limits/rate/b']) {
      instance.post(path, async () => ({ ok: true }));
      instance.get(path, async () => ({ ok: true }));
    }
    instance.get('/__limits/ip', async (request) => ({ ip: request.ip }));
  });
}

function limitsApp(overrides: Partial<RequestLimits> = {}, slowMs = 300): FastifyInstance {
  const limits: RequestLimits = { ...GENEROUS_TEST_LIMITS, ...overrides };
  const app = buildApp({ isReady: async () => true, limits });
  addTestRoutes(app, slowMs);
  return app;
}

function defaultApp(): FastifyInstance {
  const app = buildApp({ isReady: async () => true });
  addTestRoutes(app);
  return app;
}

interface SseFrame {
  readonly id: number;
  readonly event: string;
  readonly data: BuildEventView;
}

async function readFrames(
  body: ReadableStream<Uint8Array> | null,
  stop: (frames: readonly SseFrame[]) => boolean = () => false,
): Promise<SseFrame[]> {
  if (body === null) throw new Error('the stream response has no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const frames: SseFrame[] = [];
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (block.trim() !== '') {
        frames.push(parseFrame(block));
        if (stop(frames)) {
          await reader.cancel();
          return frames;
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
  return frames;
}

function parseFrame(block: string): SseFrame {
  const lines = block.split('\n');
  const idLine = lines.find((line) => line.startsWith('id: '));
  const eventLine = lines.find((line) => line.startsWith('event: '));
  const dataLine = lines.find((line) => line.startsWith('data: '));
  if (idLine === undefined || eventLine === undefined || dataLine === undefined) {
    throw new Error(`malformed SSE frame: ${JSON.stringify(block)}`);
  }
  return {
    id: Number(idLine.slice('id: '.length)),
    event: eventLine.slice('event: '.length),
    data: BuildEventViewSchema.parse(JSON.parse(dataLine.slice('data: '.length))),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`the stream did not close within ${ms}ms`)), ms);
    }),
  ]);
}

async function sessionWith(states: readonly EventState[]): Promise<string> {
  const session = await createSession(db, {
    topic: 'Why does Earth have seasons?',
    audience: AUDIENCE,
  });
  for (const state of states) {
    await recordBuildEvent(db, session.id, state);
  }
  return session.id;
}

function sseApp(overrides: Partial<RequestLimits> = {}): FastifyInstance {
  const limits: RequestLimits = { ...GENEROUS_TEST_LIMITS, ...overrides };
  return buildApp({ isReady: async () => true, db, buildDeps, limits });
}

describe('production defaults', () => {
  it('applies the production defaults when buildApp receives no limits argument', async () => {
    expect(PRODUCTION_LIMITS.bodyLimitBytes).toBe(65_536);
    expect(PRODUCTION_LIMITS.requestTimeoutMs).toBe(15_000);
    expect(PRODUCTION_LIMITS.handlerTimeoutMs).toBe(15_000);
    expect(PRODUCTION_LIMITS.connectionTimeoutMs).toBe(10_000);
    expect(PRODUCTION_LIMITS.sseMaxMs).toBe(300_000);
    expect(PRODUCTION_LIMITS.rateLimit.GET).toBe(60);
    expect(PRODUCTION_LIMITS.rateLimit.POST).toBe(10);

    const app = buildApp({ isReady: async () => true });
    try {
      const config = app.initialConfig as unknown as Record<string, unknown>;
      expect(config['bodyLimit']).toBe(65_536);
      expect(config['requestTimeout']).toBe(15_000);
      expect(config['handlerTimeout']).toBe(15_000);
      expect(config['connectionTimeout']).toBe(10_000);
      expect((app.server as unknown as Record<string, unknown>)['timeout']).toBe(10_000);
      expect(config['trustProxy'] ?? false).toBe(false);
      const response = await app.inject({ method: 'GET', url: '/health/live' });
      expect(response.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('body limit and error envelope', () => {
  it('rejects a JSON body over 64 KiB with a 413 PAYLOAD_TOO_LARGE envelope', async () => {
    const app = defaultApp();
    try {
      const payload = JSON.stringify({ data: 'x'.repeat(65_536) });
      const response = await app.inject({
        method: 'POST',
        url: '/__limits/echo',
        headers: { 'content-type': 'application/json' },
        payload,
      });

      expect(response.statusCode).toBe(413);
      const parsed = ApiErrorSchema.parse(response.json());
      expect(parsed.error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(parsed.error.requestId.length).toBeGreaterThan(0);
      expect(response.body).not.toContain('FST_ERR');
    } finally {
      await app.close();
    }
  });

  it('never surfaces Fastify FST_ERR_CTP_BODY_TOO_LARGE as the response body', async () => {
    const app = defaultApp();
    try {
      const payload = JSON.stringify({ data: 'x'.repeat(1_200_000) });
      const response = await app.inject({
        method: 'POST',
        url: '/__limits/echo',
        headers: { 'content-type': 'application/json' },
        payload,
      });

      expect(response.statusCode).toBe(413);
      const parsed = ApiErrorSchema.parse(response.json());
      expect(parsed.error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(response.body).not.toContain('FST_ERR');
    } finally {
      await app.close();
    }
  });

  it('accepts a JSON body just under 64 KiB', async () => {
    const app = defaultApp();
    try {
      const payload = JSON.stringify({ data: 'x'.repeat(65_500) });
      expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(65_536);
      const response = await app.inject({
        method: 'POST',
        url: '/__limits/echo',
        headers: { 'content-type': 'application/json' },
        payload,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });

  it('maps malformed JSON to the API envelope instead of a Fastify error body', async () => {
    const app = defaultApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/__limits/echo',
        headers: { 'content-type': 'application/json' },
        payload: '{"data":',
      });

      expect(response.statusCode).toBe(400);
      const parsed = ApiErrorSchema.parse(response.json());
      expect(parsed.error.code).toBe('VALIDATION_FAILED');
      expect(response.body).not.toContain('FST_ERR');
    } finally {
      await app.close();
    }
  });
});

describe('rate limiting', () => {
  it('enforces 60 GET requests per minute on production defaults and shapes 429 with Retry-After', async () => {
    const app = defaultApp();
    try {
      for (let index = 0; index < 60; index += 1) {
        const allowed = await app.inject({ method: 'GET', url: '/__limits/rate/a' });
        expect(allowed.statusCode).toBe(200);
      }

      const blocked = await app.inject({ method: 'GET', url: '/__limits/rate/a' });
      expect(blocked.statusCode).toBe(429);
      const parsed = ApiErrorSchema.parse(blocked.json());
      expect(parsed.error.code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(blocked.body).not.toContain('Rate limit exceeded, retry in');
    } finally {
      await app.close();
    }
  });

  it('enforces 10 POST requests per minute on production defaults', async () => {
    const app = defaultApp();
    try {
      for (let index = 0; index < 10; index += 1) {
        const allowed = await app.inject({ method: 'POST', url: '/__limits/echo' });
        expect(allowed.statusCode).toBe(200);
      }

      const blocked = await app.inject({ method: 'POST', url: '/__limits/echo' });
      expect(blocked.statusCode).toBe(429);
      const parsed = ApiErrorSchema.parse(blocked.json());
      expect(parsed.error.code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('returns 429 RATE_LIMITED with Retry-After after the POST limit and allows under-limit requests', async () => {
    const app = limitsApp({ rateLimit: { GET: 2, POST: 1, windowMs: 60_000 } });
    try {
      const allowed = await app.inject({ method: 'POST', url: '/__limits/rate/a' });
      expect(allowed.statusCode).toBe(200);

      const blocked = await app.inject({ method: 'POST', url: '/__limits/rate/a' });
      expect(blocked.statusCode).toBe(429);
      const parsed = ApiErrorSchema.parse(blocked.json());
      expect(parsed.error.code).toBe('RATE_LIMITED');
      expect(parsed.error.retryable).toBe(true);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(blocked.body).not.toContain('FST_ERR');
    } finally {
      await app.close();
    }
  });

  it('keeps GET and POST buckets separate and buckets independent per route', async () => {
    const app = limitsApp({ rateLimit: { GET: 2, POST: 1, windowMs: 60_000 } });
    try {
      expect((await app.inject({ method: 'POST', url: '/__limits/rate/a' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/__limits/rate/a' })).statusCode).toBe(429);

      expect((await app.inject({ method: 'GET', url: '/__limits/rate/a' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/__limits/rate/a' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/__limits/rate/a' })).statusCode).toBe(429);

      expect((await app.inject({ method: 'GET', url: '/__limits/rate/b' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/__limits/rate/b' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('buckets per IP', async () => {
    const app = limitsApp({ rateLimit: { GET: 2, POST: 1, windowMs: 60_000 } });
    try {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/__limits/rate/a',
            remoteAddress: '198.51.100.1',
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/__limits/rate/a',
            remoteAddress: '198.51.100.1',
          })
        ).statusCode,
      ).toBe(429);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/__limits/rate/a',
            remoteAddress: '198.51.100.2',
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('restarts the bucket after the injected window', async () => {
    const app = limitsApp({ rateLimit: { GET: 2, POST: 1, windowMs: 100 } });
    try {
      expect((await app.inject({ method: 'POST', url: '/__limits/rate/a' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/__limits/rate/a' })).statusCode).toBe(429);

      await delay(150);

      expect((await app.inject({ method: 'POST', url: '/__limits/rate/a' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('leaves trustProxy unset so forwarded headers cannot choose the rate-limit IP', async () => {
    const app = limitsApp();
    try {
      const config = app.initialConfig as unknown as Record<string, unknown>;
      expect(config['trustProxy'] ?? false).toBe(false);

      const response = await app.inject({
        method: 'GET',
        url: '/__limits/ip',
        headers: { 'x-forwarded-for': '203.0.113.9' },
      });
      const body = response.json() as { ip: string };
      expect(body.ip).not.toBe('203.0.113.9');
    } finally {
      await app.close();
    }
  });
});

describe('handler timeout', () => {
  it('interrupts a slow handler with a 408 REQUEST_TIMEOUT envelope', async () => {
    const app = limitsApp({ handlerTimeoutMs: 100 }, 300);
    try {
      const response = await app.inject({ method: 'POST', url: '/__limits/slow' });

      expect(response.statusCode).toBe(408);
      const parsed = ApiErrorSchema.parse(response.json());
      expect(parsed.error.code).toBe('REQUEST_TIMEOUT');
      expect(parsed.error.requestId.length).toBeGreaterThan(0);
      expect(response.body).not.toContain('FST_ERR');
    } finally {
      await app.close();
    }
  });

  it('leaves a request that completes inside the injected timeout unaffected', async () => {
    const app = limitsApp({ handlerTimeoutMs: 200 }, 300);
    try {
      const response = await app.inject({ method: 'POST', url: '/__limits/fast' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });
});

describe('SSE limits', () => {
  it('does not cut a live SSE stream when the injected handler timeout is shorter than the stream lifetime', async () => {
    const app = sseApp({ handlerTimeoutMs: 300, sseMaxMs: 5_000 });
    try {
      const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
      const sessionId = await sessionWith(['queued']);
      const readyTimer = setTimeout(() => {
        void recordBuildEvent(db, sessionId, 'ready');
      }, 700);

      try {
        const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
        expect(response.status).toBe(200);
        const frames = await withTimeout(readFrames(response.body), 3_000);
        expect(frames.map((frame) => frame.event)).toEqual(['queued', 'ready']);
      } finally {
        clearTimeout(readyTimer);
      }
    } finally {
      await app.close();
    }
  });

  it('keeps a live SSE stream connected past an idle connection timeout shorter than the event gap', async () => {
    const app = sseApp({
      connectionTimeoutMs: 50,
      handlerTimeoutMs: 5_000,
      sseMaxMs: 1_000,
    });
    try {
      const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
      const sessionId = await sessionWith(['queued']);
      const readyTimer = setTimeout(() => {
        void recordBuildEvent(db, sessionId, 'ready');
      }, 150);

      try {
        const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
        expect(response.status).toBe(200);
        const frames = await withTimeout(readFrames(response.body), 2_000);
        expect(frames.map((frame) => frame.event)).toEqual(['queued', 'ready']);
        expect((app.server as unknown as Record<string, unknown>)['timeout']).toBe(50);
      } finally {
        clearTimeout(readyTimer);
      }
    } finally {
      await app.close();
    }
  });

  it('still closes an over-long SSE stream at sseMaxMs when the connection timeout is shorter', async () => {
    const app = sseApp({
      connectionTimeoutMs: 50,
      handlerTimeoutMs: 5_000,
      sseMaxMs: 400,
    });
    try {
      const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
      const sessionId = await sessionWith(['queued']);
      const controller = new AbortController();
      const startedAtMs = Date.now();
      const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`, {
        signal: controller.signal,
      });

      try {
        const frames = await withTimeout(readFrames(response.body), 2_000);
        const elapsedMs = Date.now() - startedAtMs;
        expect(frames.map((frame) => frame.event)).toEqual(['queued']);
        expect(elapsedMs).toBeGreaterThanOrEqual(300);
        expect(elapsedMs).toBeLessThan(1_500);
      } catch (error) {
        controller.abort();
        await delay(50);
        throw error;
      }
    } finally {
      await app.close();
    }
  });

  it('closes an over-long SSE stream at the injected sseMaxMs deadline while healthy streams finish', async () => {
    const app = sseApp({ handlerTimeoutMs: 5_000, sseMaxMs: 200 });
    try {
      const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

      const healthyId = await sessionWith(['queued', 'ready']);
      const healthyResponse = await fetch(`${baseUrl}/api/v1/sessions/${healthyId}/build/events`);
      const healthyFrames = await withTimeout(readFrames(healthyResponse.body), 1_500);
      expect(healthyFrames.map((frame) => frame.event)).toEqual(['queued', 'ready']);

      const pendingId = await sessionWith(['queued']);
      const controller = new AbortController();
      const startedAtMs = Date.now();
      const response = await fetch(`${baseUrl}/api/v1/sessions/${pendingId}/build/events`, {
        signal: controller.signal,
      });

      try {
        const frames = await withTimeout(readFrames(response.body), 1_500);
        const elapsedMs = Date.now() - startedAtMs;
        expect(frames.map((frame) => frame.event)).toEqual(['queued']);
        expect(elapsedMs).toBeGreaterThanOrEqual(150);
        expect(elapsedMs).toBeLessThan(1_500);
      } catch (error) {
        controller.abort();
        await delay(50);
        throw error;
      }
    } finally {
      await app.close();
    }
  });
});

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ApiErrorSchema, SessionViewSchema, type AudienceProfile } from '@sce/contracts';

import { buildApp } from './app.js';
import * as schema from './db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from './db/test-database.js';
import { createLogger } from './logging.js';
import type { BuildDeps } from './modules/builder/builder.js';
import { DEV_LLM_FIXTURES } from './platform/llm/dev-fixtures.js';
import { MockLlmProvider } from './platform/llm/mock.js';
import { MockTtsProvider } from './platform/tts/mock.js';
import { GENEROUS_TEST_LIMITS } from './test-helpers/limits.js';

const SERVER_SRC = fileURLToPath(new URL('.', import.meta.url));
const AUDIENCE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
};
const FIXED_NOW = new Date('2026-12-19T12:00:00.000Z');
const FIXED_TIME = FIXED_NOW.toISOString();
const SENTINEL = ['SENTINEL', 'LOG', 'POLICY', '9c2f'].join('_');
const UNKNOWN_SESSION_ID = '00000000-0000-4000-8000-000000000000';
const REQUEST_LOG_KEYS = [
  'durationMs',
  'level',
  'method',
  'msg',
  'requestId',
  'route',
  'status',
  'time',
] as const;

let db: NodePgDatabase<typeof schema>;
let buildDeps: BuildDeps;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  buildDeps = {
    db,
    llm: new MockLlmProvider(DEV_LLM_FIXTURES),
    tts: new MockTtsProvider('withWordTimings'),
    provider: 'mock',
    model: 'mock-llm-v1',
    promptVersion: 'build-v1',
    voiceId: 'teacher.maya',
    now: () => FIXED_NOW,
  };
});

afterAll(async () => {
  await closeTestDatabase();
});

function capturedApp(): { app: FastifyInstance; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({
    sink: (line) => {
      lines.push(line);
    },
    now: () => FIXED_NOW,
  });
  const app = buildApp({
    isReady: async () => true,
    db,
    buildDeps,
    limits: GENEROUS_TEST_LIMITS,
    logger,
  });
  return { app, lines };
}

function parseLogLines(lines: readonly string[]): Record<string, unknown>[] {
  return lines.map((line) => {
    expect(line.endsWith('\n')).toBe(true);
    expect(line.indexOf('\n')).toBe(line.length - 1);
    return JSON.parse(line.slice(0, -1)) as Record<string, unknown>;
  });
}

function expectClosedRequestLine(line: string | undefined): Record<string, unknown> {
  if (line === undefined) throw new Error('no request log line was captured');
  const record = parseLogLines([line])[0];
  if (record === undefined) throw new Error('no request log record was parsed');
  expect(Object.keys(record).sort()).toEqual([...REQUEST_LOG_KEYS]);
  return record;
}

async function waitForReadyLesson(sessionId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const [lesson] = await db
      .select({ id: schema.lessons.id })
      .from(schema.lessons)
      .where(and(eq(schema.lessons.sessionId, sessionId), eq(schema.lessons.status, 'ready')))
      .limit(1);
    if (lesson !== undefined) return;
    if (Date.now() > deadline) throw new Error('the mock build did not reach ready');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('createLogger', () => {
  it('writes one newline-terminated JSON object per call with the injected clock', () => {
    const chunks: string[] = [];
    const logger = createLogger({
      sink: (line) => {
        chunks.push(line);
      },
      now: () => FIXED_NOW,
    });

    logger.info({
      msg: 'request completed',
      requestId: 'req-1',
      method: 'GET',
      route: '/health/live',
      status: 200,
      durationMs: 12,
    });
    logger.warn({ msg: 'startup warning' });
    logger.error({ msg: 'startup failure' });

    expect(chunks).toHaveLength(3);
    expect(parseLogLines(chunks)).toEqual([
      {
        level: 'info',
        msg: 'request completed',
        time: FIXED_TIME,
        requestId: 'req-1',
        method: 'GET',
        route: '/health/live',
        status: 200,
        durationMs: 12,
      },
      { level: 'warn', msg: 'startup warning', time: FIXED_TIME },
      { level: 'error', msg: 'startup failure', time: FIXED_TIME },
    ]);
  });

  it('defaults to process.stdout and the wall clock', () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const logger = createLogger();
      logger.info({ msg: 'default sink probe' });

      expect(writeSpy).toHaveBeenCalledTimes(1);
      const chunk = writeSpy.mock.calls[0]?.[0];
      if (typeof chunk !== 'string') throw new Error('the default sink did not receive a string');
      expect(chunk.endsWith('\n')).toBe(true);
      const record = JSON.parse(chunk.slice(0, -1)) as Record<string, unknown>;
      expect(record['level']).toBe('info');
      expect(record['msg']).toBe('default sink probe');
      expect(record['time']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    } finally {
      writeSpy.mockRestore();
    }
  });

  it('reads no environment variable', () => {
    const source = readFileSync(new URL('./logging.ts', import.meta.url), 'utf8');
    expect(source.length).toBeGreaterThan(0);
    expect(source).not.toContain(PROCESS_ENV);
    expect(source).not.toContain(IMPORT_META_ENV);
  });
});

describe('request log line', () => {
  it('writes exactly one request line with the closed eight-key field set', async () => {
    const { app, lines } = capturedApp();
    try {
      const response = await app.inject({ method: 'GET', url: '/health/live' });

      expect(response.statusCode).toBe(200);
      expect(lines).toHaveLength(1);
      const record = expectClosedRequestLine(lines[0]);
      expect(record).toMatchObject({
        level: 'info',
        method: 'GET',
        route: '/health/live',
        status: 200,
        time: FIXED_TIME,
      });
      expect(typeof record['requestId']).toBe('string');
      expect((record['requestId'] as string).length).toBeGreaterThan(0);
      expect(typeof record['durationMs']).toBe('number');
      expect(record['durationMs']).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(record['durationMs'])).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('writes all eight keys for an unknown route without logging its URL', async () => {
    const { app, lines } = capturedApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: `/not-a-route?debug=${SENTINEL}`,
      });

      expect(response.statusCode).toBe(404);
      expect(lines).toHaveLength(1);
      const record = expectClosedRequestLine(lines[0]);
      expect(record['status']).toBe(404);
      expect(record['route']).toBe('');
      expect(JSON.stringify(record)).not.toContain('not-a-route');
      expect(JSON.stringify(record)).not.toContain(SENTINEL);
    } finally {
      await app.close();
    }
  });

  it('uses the same request id in the 404 error envelope and its request log line', async () => {
    const { app, lines } = capturedApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/sessions/${UNKNOWN_SESSION_ID}`,
      });

      expect(response.statusCode).toBe(404);
      const envelope = ApiErrorSchema.parse(response.json());
      expect(lines).toHaveLength(1);
      const record = expectClosedRequestLine(lines[0]);
      expect(record['requestId']).toBe(envelope.error.requestId);
      expect(record['route']).toBe('/api/v1/sessions/:id');
      expect(record['method']).toBe('GET');
      expect(record['status']).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('never logs the sentinel carried by session topic or audience', async () => {
    const { app, lines } = capturedApp();
    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: {
          topic: `Explain ${SENTINEL}`,
          audience: AUDIENCE,
          ageGateAccepted: true,
        },
      });
      expect(created.statusCode).toBe(201);

      const invalidAudience = await app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: {
          topic: 'Why does Earth have seasons?',
          audience: { ...AUDIENCE, pace: SENTINEL },
          ageGateAccepted: true,
        },
      });
      expect(invalidAudience.statusCode).toBe(400);

      expect(lines).toHaveLength(2);
      for (const line of lines) {
        expect(line).not.toContain(SENTINEL);
        expectClosedRequestLine(line);
      }
    } finally {
      await app.close();
    }
  });

  it('never logs the sentinel echoed by a 400 refusal body', async () => {
    const { app, lines } = capturedApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: {
          topic: 'Why does Earth have seasons?',
          audience: AUDIENCE,
          ageGateAccepted: true,
          [`probe_${SENTINEL}`]: SENTINEL,
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.body).toContain(SENTINEL);
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain(SENTINEL);
      const record = expectClosedRequestLine(lines[0]);
      expect(record['status']).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('never logs a query string carrying the sentinel', async () => {
    const { app, lines } = capturedApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/sessions/${UNKNOWN_SESSION_ID}?debug=${SENTINEL}`,
      });

      expect(response.statusCode).toBe(404);
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain(SENTINEL);
      const record = expectClosedRequestLine(lines[0]);
      expect(record['route']).toBe('/api/v1/sessions/:id');
    } finally {
      await app.close();
    }
  });

  it('never logs Authorization or Cookie header values', async () => {
    const { app, lines } = capturedApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/health/live',
        headers: {
          authorization: `Bearer ${SENTINEL}`,
          cookie: `sce_session=${SENTINEL}`,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain(SENTINEL);
      const record = expectClosedRequestLine(lines[0]);
      for (const key of Object.keys(record)) {
        expect(key.toLowerCase()).not.toContain('header');
        expect(key.toLowerCase()).not.toBe('authorization');
        expect(key.toLowerCase()).not.toBe('cookie');
      }
    } finally {
      await app.close();
    }
  });

  it('never logs the learner question sentinel after a build', async () => {
    const { app, lines } = capturedApp();
    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: {
          topic: 'Why does Earth have seasons?',
          audience: AUDIENCE,
          ageGateAccepted: true,
        },
      });
      expect(created.statusCode).toBe(201);
      const session = SessionViewSchema.parse(created.json());

      const started = await app.inject({
        method: 'POST',
        url: `/api/v1/sessions/${session.id}/build`,
      });
      expect(started.statusCode).toBe(202);
      await waitForReadyLesson(session.id);

      lines.length = 0;
      const answer = await app.inject({
        method: 'POST',
        url: `/api/v1/sessions/${session.id}/questions`,
        payload: { text: SENTINEL, atMs: 0 },
      });

      expect(answer.statusCode).toBe(200);
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toContain(SENTINEL);
      const record = expectClosedRequestLine(lines[0]);
      expect(record['route']).toBe('/api/v1/sessions/:id/questions');
    } finally {
      await app.close();
    }
  }, 15_000);
});

interface ScannedFile {
  readonly path: string;
  readonly source: string;
}

function collectNonTestSources(directory: string): ScannedFile[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectNonTestSources(fullPath);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    return [{ path: relative(SERVER_SRC, fullPath), source: readFileSync(fullPath, 'utf8') }];
  });
}

const SERVER_SOURCES = collectNonTestSources(SERVER_SRC);

const CONSOLE_CALL = /\bconsole\.[A-Za-z_$][A-Za-z0-9_$]*/g;

function consoleHits(source: string): string[] {
  return source.match(CONSOLE_CALL) ?? [];
}

const API_KEY_LITERAL = /\b[A-Z][A-Z0-9_]*_API_KEY\b/g;

function apiKeyLiteralHits(source: string): string[] {
  return source.match(API_KEY_LITERAL) ?? [];
}

const PROCESS_ENV = ['process', 'env'].join('.');
const IMPORT_META_ENV = ['import.meta', 'env'].join('.');

function providerKeyReadHits(source: string): string[] {
  return source.split('\n').flatMap((line, index) => {
    if (!line.includes(PROCESS_ENV) && !line.includes(IMPORT_META_ENV)) return [];
    return apiKeyLiteralHits(line).map((hit) => `line ${index + 1}: ${hit}`);
  });
}

const SK_KEY_LITERAL = /\bsk-[A-Za-z0-9_-]{8,}\b/g;

function skKeyLiteralHits(source: string): string[] {
  return source.match(SK_KEY_LITERAL) ?? [];
}

function hitsAcross(sources: readonly ScannedFile[], scanner: (source: string) => string[]) {
  return sources.flatMap((file) => scanner(file.source).map((hit) => `${file.path}: ${hit}`));
}

describe('server log and secret source scans', () => {
  it('positive control catches a planted console call and no console call exists in non-test source', () => {
    const consoleCall = ['console', 'log'].join('.');
    expect(consoleHits(`export function probe() { ${consoleCall}('planted'); }`)).toContain(
      consoleCall,
    );
    expect(consoleHits('export const clean = 1;')).toEqual([]);
    expect(SERVER_SOURCES.length).toBeGreaterThan(0);
    expect(SERVER_SOURCES.map((file) => file.path)).toContain('app.ts');
    expect(hitsAcross(SERVER_SOURCES, consoleHits)).toEqual([]);
  });

  it('positive control catches planted provider key literals and reads and none exist in non-test source', () => {
    const apiKeyName = ['OPENAI', 'API_KEY'].join('_');
    expect(apiKeyLiteralHits(`const note = '${apiKeyName}';`)).toContain(apiKeyName);

    const plantedRead = `const key = ${PROCESS_ENV}.${apiKeyName};`;
    expect(providerKeyReadHits(plantedRead)).toEqual([`line 1: ${apiKeyName}`]);

    const plantedSk = ['sk', 'live', '0123456789abcdef'].join('-');
    expect(skKeyLiteralHits(`const key = '${plantedSk}';`)).toContain(plantedSk);

    expect(apiKeyLiteralHits('const base = NEXT_PUBLIC_API_BASE_URL;')).toEqual([]);
    expect(hitsAcross(SERVER_SOURCES, apiKeyLiteralHits)).toEqual([]);
    expect(hitsAcross(SERVER_SOURCES, providerKeyReadHits)).toEqual([]);
    expect(hitsAcross(SERVER_SOURCES, skKeyLiteralHits)).toEqual([]);
  });
});

import { existsSync, readFileSync } from 'node:fs';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiErrorSchema,
  BuildEventViewSchema,
  SessionViewSchema,
  type BuildEventView,
} from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';
import { MockLlmProvider, type LlmFixtureRegistry } from '../../platform/llm/mock.js';
import { MockTtsProvider } from '../../platform/tts/mock.js';
import { createSession } from '../session/session.js';
import type { BuildDeps } from '../builder/builder.js';

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;
const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'build-v1';
const VOICE_ID = 'teacher.maya';
const NOW = '2026-12-05T12:00:00.000Z';

// A packet the real schema accepts; runResearch re-pins its topic and instant.
const PACKET = {
  schemaVersion: 1,
  id: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: 'Why does Earth have seasons?' },
  researchedAt: '2024-01-01T00:00:00.000Z',
  claims: [
    {
      id: 'c1',
      text: 'Earth’s axis is tilted about 23.4 degrees.',
      numericValue: 23.4,
      unit: 'deg',
      websiteRefs: ['https://example.org/tilt'],
      confidence: 'verified',
    },
    {
      id: 'c2',
      text: 'The tilt points the same way throughout the orbit.',
      websiteRefs: ['https://example.org/tilt'],
      confidence: 'verified',
    },
  ],
  sources: [
    {
      id: 's1',
      url: 'https://example.org/tilt',
      title: 'Axial tilt',
      publisher: 'Example Observatory',
      retrievedAt: '2024-01-01T00:00:00.000Z',
      excerpt: 'Earth’s axis is tilted about 23.4 degrees from the orbital plane.',
    },
  ],
  misconceptions: [],
  unresolved: [],
};

const PLAN = {
  schemaVersion: 1,
  id: 'plan-fixture-1',
  evidencePacketId: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: 'Why does Earth have seasons?' },
  audience: AUDIENCE,
  title: 'Why the seasons happen',
  objective: 'Explain that axial tilt, not distance, causes the seasons.',
  estimatedMinutes: 6,
  arc: {
    setup: ['Notice summer is hotter'],
    confrontation: ['Test the distance idea'],
    resolution: ['Tilt explains it'],
  },
  scenes: [
    {
      index: 0,
      idea: 'Earth leans',
      narrationText: 'Earth leans about twenty-three degrees.',
      evidenceClaimIds: ['c1'],
      participation: 'watch',
      durationTargetSec: 60,
    },
    {
      index: 1,
      idea: 'The lean never changes',
      narrationText: 'That lean stays fixed as Earth orbits.',
      evidenceClaimIds: ['c2'],
      participation: 'watch',
      durationTargetSec: 60,
    },
  ],
};

const SCENE = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  anchors: ['earth', 'earth.patch', 'teacher.hand.right', 'sun'],
  objects: [],
  lights: [{ id: 'sun', kind: 'sun' }],
  manipulables: [],
};

const SHEET = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  utterances: [],
  cues: [
    {
      id: 'c-camera',
      track: 'camera',
      primitive: 'camera.lockOff',
      params: { framing: 'wideSideProfile' },
      at: { offsetMs: 0 },
      motivation: 'hold the frame while the tilt is explained',
    },
  ],
};

function registry(): LlmFixtureRegistry {
  return {
    research: { fixture: PACKET, schemaName: 'EvidencePacketSchema' },
    plan: { fixture: PLAN, schemaName: 'LessonPlanSchema' },
    compose: { fixture: SCENE, schemaName: 'SceneSpecSchema' },
    direct: { fixture: SHEET, schemaName: 'CueSheetSchema' },
  };
}

let app: FastifyInstance;
let db: NodePgDatabase<typeof schema>;
let pool: Awaited<ReturnType<typeof prepareTestDatabase>>['pool'];
let baseUrl: string;
let buildDeps: BuildDeps;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  pool = prepared.pool;
  buildDeps = {
    db,
    llm: new MockLlmProvider(registry()),
    tts: new MockTtsProvider('withWordTimings'),
    provider: 'mock',
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now: () => new Date(NOW),
  };
  app = buildApp({ isReady: async () => true, db, buildDeps, limits: GENEROUS_TEST_LIMITS });
  baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
});

afterAll(async () => {
  await app?.close();
  await closeTestDatabase();
});

interface SseFrame {
  readonly id: number;
  readonly event: string;
  readonly data: BuildEventView;
}

/** Parses frames off a live response; `stop` lets a test abort mid-stream. */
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
    // The test reuses the shipped schema, so a frame that drifts from the
    // contract fails here rather than in a browser.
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

async function eventsFor(sessionId: string) {
  return db
    .select()
    .from(schema.buildEvents)
    .where(eq(schema.buildEvents.sessionId, sessionId))
    .orderBy(schema.buildEvents.seq);
}

const SEVEN = [
  'queued',
  'researching',
  'planning',
  'composing',
  'directing',
  'validating',
  'ready',
] as const;

describe('POST /api/v1/sessions/:id/build', () => {
  it('answers 202 while the build is still blocked, and 409 for a second trigger', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });

    // Hold the session row the first `recordBuildEvent` locks, so the build cannot
    // write even its `queued` event. The 202 therefore arrives mid-build by
    // observation, not by a sleep.
    const client = await pool.connect();
    let released = false;
    try {
      await client.query('begin');
      await client.query('select id from sessions where id = $1 for update', [session.id]);

      const post = await fetch(`${baseUrl}/api/v1/sessions/${session.id}/build`, {
        method: 'POST',
      });
      expect(post.status).toBe(202);
      const view = SessionViewSchema.parse(await post.json());
      expect(view.id).toBe(session.id);

      // The observable mid-build state: the build is in flight, nothing persisted.
      expect(await eventsFor(session.id)).toHaveLength(0);

      const second = await fetch(`${baseUrl}/api/v1/sessions/${session.id}/build`, {
        method: 'POST',
      });
      expect(second.status).toBe(409);
      expect(ApiErrorSchema.parse(await second.json()).error.code).toBe('BUILD_ALREADY_RUNNING');

      await client.query('commit');
      released = true;
    } finally {
      if (!released) await client.query('commit');
      client.release();
    }

    const response = await fetch(`${baseUrl}/api/v1/sessions/${session.id}/build/events`);
    const frames = await withTimeout(readFrames(response.body), 10_000);
    // The trigger actually ran the build: the captured stream reaches `ready`.
    expect(frames.map((frame) => frame.event)).toEqual(SEVEN);
  });

  it('rejects a non-uuid id with 400 VALIDATION_FAILED before touching the database', async () => {
    const response = await fetch(`${baseUrl}/api/v1/sessions/not-a-uuid/build`, { method: 'POST' });
    expect(response.status).toBe(400);
    expect(ApiErrorSchema.parse(await response.json()).error.code).toBe('VALIDATION_FAILED');
  });

  it('returns 404 SESSION_NOT_FOUND for a well-formed uuid with no row', async () => {
    const response = await fetch(
      `${baseUrl}/api/v1/sessions/00000000-0000-4000-8000-000000000000/build`,
      { method: 'POST' },
    );
    expect(response.status).toBe(404);
    expect(ApiErrorSchema.parse(await response.json()).error.code).toBe('SESSION_NOT_FOUND');
  });
});

describe('GET /api/v1/sessions/:id/build/events', () => {
  it('captures the seven success states in order from one stream', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });

    const post = await fetch(`${baseUrl}/api/v1/sessions/${session.id}/build`, { method: 'POST' });
    expect(post.status).toBe(202);

    const response = await fetch(`${baseUrl}/api/v1/sessions/${session.id}/build/events`);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const frames = await withTimeout(readFrames(response.body), 10_000);

    expect(frames.map((frame) => frame.event)).toEqual(SEVEN);
    expect(frames.map((frame) => frame.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // The `data` line and the frame agree, and every row carries the new column.
    for (const frame of frames) {
      expect(frame.data.seq).toBe(frame.id);
      expect(frame.data.state).toBe(frame.event);
      expect(Number.isNaN(Date.parse(frame.data.createdAt))).toBe(false);
    }
  });

  it('streams a failed build and closes on the failed terminal event', async () => {
    const failingDeps: BuildDeps = {
      ...buildDeps,
      // Empty registry: the real pipeline fails honestly at research.
      llm: new MockLlmProvider({}),
    };
    const failingApp = buildApp({
      isReady: async () => true,
      db,
      buildDeps: failingDeps,
      limits: GENEROUS_TEST_LIMITS,
    });
    const failingUrl = await failingApp.listen({ port: 0, host: '127.0.0.1' });
    try {
      const session = await createSession(db, {
        topic: 'Why does Earth have seasons?',
        audience: AUDIENCE,
      });
      const post = await fetch(`${failingUrl}/api/v1/sessions/${session.id}/build`, {
        method: 'POST',
      });
      expect(post.status).toBe(202);

      const response = await fetch(`${failingUrl}/api/v1/sessions/${session.id}/build/events`);
      const frames = await withTimeout(readFrames(response.body), 10_000);

      expect(frames.map((frame) => frame.event)).toEqual(['queued', 'researching', 'failed']);
      const terminal = frames.at(-1);
      expect(terminal?.data.state).toBe('failed');
      expect(terminal?.data.payload['code']).toBe('RESEARCH_FAILED');
    } finally {
      await failingApp.close();
    }
  });

  it('rejects a non-uuid id with 400 VALIDATION_FAILED', async () => {
    const response = await fetch(`${baseUrl}/api/v1/sessions/not-a-uuid/build/events`);
    expect(response.status).toBe(400);
    expect(ApiErrorSchema.parse(await response.json()).error.code).toBe('VALIDATION_FAILED');
  });

  it('returns 404 SESSION_NOT_FOUND for a well-formed uuid with no row', async () => {
    const response = await fetch(
      `${baseUrl}/api/v1/sessions/00000000-0000-4000-8000-000000000000/build/events`,
    );
    expect(response.status).toBe(404);
    expect(ApiErrorSchema.parse(await response.json()).error.code).toBe('SESSION_NOT_FOUND');
  });

  it('imports the runner, the builder and the event reader, but no pipeline stage', () => {
    const url = new URL('./build.routes.ts', import.meta.url);
    expect(existsSync(url)).toBe(true);
    const source = readFileSync(url, 'utf8');
    for (const stage of [
      'research/research',
      'planner/plan',
      'composer/compose',
      'director/direct',
      'validator/validate',
    ]) {
      expect(source).not.toContain(stage);
    }
    expect(source).toContain('jobs/runner');
    expect(source).toContain('builder/builder');
    expect(source).toContain('./event-stream');
  });
});

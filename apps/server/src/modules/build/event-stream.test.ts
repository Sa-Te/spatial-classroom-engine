import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUILD_EVENT_STATES, BuildEventViewSchema, type BuildEventView } from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';
import { MockLlmProvider } from '../../platform/llm/mock.js';
import { MockTtsProvider } from '../../platform/tts/mock.js';
import { recordBuildEvent, type BuildDeps } from '../builder/builder.js';
import { createSession } from '../session/session.js';

type EventState = (typeof BUILD_EVENT_STATES)[number];

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;

let app: FastifyInstance;
let db: NodePgDatabase<typeof schema>;
let baseUrl: string;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  const buildDeps: BuildDeps = {
    db,
    llm: new MockLlmProvider({}),
    tts: new MockTtsProvider('withWordTimings'),
    provider: 'mock',
    model: 'mock-llm-v1',
    promptVersion: 'build-v1',
    voiceId: 'teacher.maya',
  };
  // The build routes need `buildDeps`; this file only exercises the GET stream,
  // so an empty registry is enough to register both and seed events directly.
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

describe('GET /api/v1/sessions/:id/build/events replay', () => {
  it('replays every stored event from seq 1 in ascending order', async () => {
    const sessionId = await sessionWith(['queued', 'researching', 'ready']);

    const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const frames = await withTimeout(readFrames(response.body), 5_000);

    expect(frames.map((frame) => frame.id)).toEqual([1, 2, 3]);
    expect(frames.map((frame) => frame.event)).toEqual(['queued', 'researching', 'ready']);
    for (const frame of frames) {
      expect(frame.data).toMatchObject({ seq: frame.id, state: frame.event });
    }
  });

  it('honours Last-Event-ID by delivering only seq greater than N', async () => {
    const sessionId = await sessionWith(['queued', 'researching', 'planning', 'ready']);

    const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`, {
      headers: { 'Last-Event-ID': '2' },
    });
    const frames = await withTimeout(readFrames(response.body), 5_000);

    expect(frames.map((frame) => frame.id)).toEqual([3, 4]);
  });

  it('honours ?afterSeq when the header is absent and lets the header win', async () => {
    const sessionId = await sessionWith(['queued', 'researching', 'planning', 'ready']);

    const byQuery = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events?afterSeq=1`);
    expect((await withTimeout(readFrames(byQuery.body), 5_000)).map((frame) => frame.id)).toEqual([
      2, 3, 4,
    ]);

    const both = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events?afterSeq=1`, {
      headers: { 'Last-Event-ID': '3' },
    });
    expect((await withTimeout(readFrames(both.body), 5_000)).map((frame) => frame.id)).toEqual([4]);
  });
});

describe('GET /api/v1/sessions/:id/build/events termination', () => {
  it('closes the connection after delivering the ready terminal event', async () => {
    const sessionId = await sessionWith(['queued', 'researching', 'ready']);

    const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
    // The read loop only resolves when the server ends the response; the timeout
    // makes "closed rather than hanging" an assertion, not a hope.
    const frames = await withTimeout(readFrames(response.body), 5_000);

    expect(frames).toHaveLength(3);
    expect(frames.at(-1)?.event).toBe('ready');
  });

  it('closes the connection after delivering the failed terminal event', async () => {
    const sessionId = await sessionWith(['queued', 'researching', 'failed']);

    const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
    const frames = await withTimeout(readFrames(response.body), 5_000);

    expect(frames.map((frame) => frame.event)).toEqual(['queued', 'researching', 'failed']);
    expect(frames.at(-1)?.event).toBe('failed');
  });

  it('does not repeat an event across a reconnect', async () => {
    const sessionId = await sessionWith(['queued', 'researching']);

    const first = new AbortController();
    const firstResponse = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`, {
      signal: first.signal,
    });
    const firstFrames = await readFrames(firstResponse.body, (frames) => frames.length >= 2);
    first.abort();
    expect(firstFrames.map((frame) => frame.id)).toEqual([1, 2]);

    // New events land while the client is away; the reconnect must start at 3.
    await recordBuildEvent(db, sessionId, 'planning');
    await recordBuildEvent(db, sessionId, 'ready');

    const secondResponse = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`, {
      headers: { 'Last-Event-ID': '2' },
    });
    const secondFrames = await withTimeout(readFrames(secondResponse.body), 5_000);

    expect(secondFrames.map((frame) => frame.id)).toEqual([3, 4]);
    const all = [...firstFrames, ...secondFrames].map((frame) => frame.id);
    expect(new Set(all).size).toBe(all.length);
  });
});

import { and, eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  ApiErrorSchema,
  BuildEventViewSchema,
  LessonViewSchema,
  SessionViewSchema,
  type BuildEventView,
  type LessonView,
  type ZodType,
} from '@sce/contracts';

import { buildApp } from './app.js';
import * as schema from './db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from './db/test-database.js';
import { selectLlmProvider } from './index.js';
import { GENEROUS_TEST_LIMITS } from './test-helpers/limits.js';
import { MockLlmProvider, type LlmFixtureRegistry } from './platform/llm/mock.js';
import type { LlmCallResult, LlmRequest, LlmUsage } from './platform/llm/provider.js';
import { MockTtsProvider } from './platform/tts/mock.js';
import type { BuildDeps } from './modules/builder/builder.js';

/**
 * P2's exit evidence (docs/TASKS.md T27): one test drives the shipped HTTP
 * surface against Postgres with the T18 mock providers and no provider key,
 * from `POST /api/v1/sessions` through the SSE stream to the lesson read, and
 * reads every persisted table directly. A real listener is required because SSE
 * cannot be exercised through `app.inject`.
 */

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;
const TOPIC = 'Why does Earth have seasons?';
const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'build-v1';
const VOICE_ID = 'teacher.maya';
const NOW = '2026-12-05T12:00:00.000Z';
/** §15's seven success states, in order; the failed-build stream ends `failed`. */
const SUCCESS_STATES = [
  'queued',
  'researching',
  'planning',
  'composing',
  'directing',
  'validating',
  'ready',
] as const;

/** A packet the real schema accepts; runResearch re-pins its topic and instant. */
const PACKET = {
  schemaVersion: 1,
  id: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: TOPIC },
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

/** Two briefs, so the served scene count is derived from the plan, not a constant. */
const PLAN = {
  schemaVersion: 1,
  id: 'plan-fixture-1',
  evidencePacketId: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: TOPIC },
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

/** Two word-anchored teacher cues (lookAt before point) plus one offset camera cue. */
const SHEET = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  utterances: [],
  cues: [
    {
      id: 'c-look',
      track: 'teacher',
      primitive: 'teacher.lookAt',
      params: { target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 0 },
    },
    {
      id: 'c-point',
      track: 'teacher',
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 1 },
    },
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

/** One fixture per kind (T18): every compose call returns the same scene. */
function registry(): LlmFixtureRegistry {
  return {
    research: { fixture: PACKET, schemaName: 'EvidencePacketSchema' },
    plan: { fixture: PLAN, schemaName: 'LessonPlanSchema' },
    compose: { fixture: SCENE, schemaName: 'SceneSpecSchema' },
    direct: { fixture: SHEET, schemaName: 'CueSheetSchema' },
  };
}

/** Two differently priced compose calls: per-scene rows must not carry their sum. */
const PRICED_COMPOSE_USAGE: readonly LlmUsage[] = [
  { inputTokens: 1000, outputTokens: 500, estimatedCost: '0.000900' },
  { inputTokens: 2000, outputTokens: 1000, estimatedCost: '0.001800' },
];
const ZERO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, estimatedCost: '0.000000' };

/** Delegates to the mock and gives each compose call its own priced usage. */
class PricedComposeLlm extends MockLlmProvider {
  private composeCalls = 0;

  override async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    const result = await super.complete(request, schema, signal);
    if (request.kind !== 'compose') return result;
    const usage = PRICED_COMPOSE_USAGE[this.composeCalls] ?? ZERO_USAGE;
    this.composeCalls += 1;
    return { value: result.value, usage };
  }
}

let db: NodePgDatabase<typeof schema>;

beforeAll(async () => {
  db = (await prepareTestDatabase()).db;
});

afterAll(async () => {
  await closeTestDatabase();
});

interface SseFrame {
  readonly id: number;
  readonly event: string;
  readonly data: BuildEventView;
}

async function readFrames(body: ReadableStream<Uint8Array> | null): Promise<SseFrame[]> {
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
      if (block.trim() !== '') frames.push(parseFrame(block));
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
    // The stream must never carry a frame the contract rejects.
    data: BuildEventViewSchema.parse(JSON.parse(dataLine.slice('data: '.length))),
  };
}

/** Fails rather than hangs if the server never closes the stream. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`the stream did not close within ${ms}ms`)), ms);
    }),
  ]);
}

function depsFor(llm: MockLlmProvider, tts: MockTtsProvider): BuildDeps {
  return {
    db,
    llm,
    tts,
    provider: 'mock',
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now: () => new Date(NOW),
  };
}

async function startApp(buildDeps: BuildDeps): Promise<{ app: FastifyInstance; baseUrl: string }> {
  const app = buildApp({ isReady: async () => true, db, buildDeps, limits: GENEROUS_TEST_LIMITS });
  const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, baseUrl };
}

async function postSession(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/v1/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ topic: TOPIC, audience: AUDIENCE, ageGateAccepted: true }),
  });
  expect(response.status).toBe(201);
  const session = SessionViewSchema.parse(await response.json());
  expect(session.state).toBe('queued');
  return session.id;
}

describe('P2 pipeline end-to-end over HTTP', () => {
  it('runs session → build → SSE → lesson with the mock providers and persists every table', async () => {
    // The pipeline runs on the T18 mocks the composition root supplies.
    const llm = new MockLlmProvider(registry());
    const tts = new MockTtsProvider('withWordTimings');
    const buildDeps = depsFor(llm, tts);
    expect(buildDeps.llm).toBeInstanceOf(MockLlmProvider);
    expect(buildDeps.tts).toBeInstanceOf(MockTtsProvider);

    const { app, baseUrl } = await startApp(buildDeps);
    try {
      const sessionId = await postSession(baseUrl);

      const started = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build`, {
        method: 'POST',
      });
      expect(started.status).toBe(202);

      const stream = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
      expect(stream.headers.get('content-type')).toContain('text/event-stream');
      const frames = await withTimeout(readFrames(stream.body), 30_000);

      // Exactly the seven success states, in order, each parsed by the contract.
      expect(frames.map((frame) => frame.event)).toEqual([...SUCCESS_STATES]);
      expect(frames.map((frame) => frame.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(frames.at(-1)?.data.state).toBe('ready');

      const lessonResponse = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/lesson`);
      expect(lessonResponse.status).toBe(200);
      const lesson = LessonViewSchema.parse(await lessonResponse.json());

      expect(lesson.version).toBe(1);
      expect(lesson.readyAt).toBe(NOW);
      // Derived from the plan's brief count, never a constant; at least two.
      expect(lesson.scenes).toHaveLength(PLAN.scenes.length);
      expect(lesson.scenes.length).toBeGreaterThanOrEqual(2);
      for (const [index, scene] of lesson.scenes.entries()) {
        expect(scene.index).toBe(index);
        expect(scene.idea).toBe(PLAN.scenes[index]?.idea);
        // One fixture per kind: both scenes carry the same spec id. Assert the
        // per-scene row and the shared id, never distinct scene ids.
        expect(scene.sceneSpec.sceneId).toBe(SCENE.sceneId);
        expect(scene.utterances).toHaveLength(1);
      }

      await assertPersisted(sessionId, lesson);

      // The mock was called once per stage: research, plan, compose per brief,
      // direct per scene, each with its expected schema name.
      const briefCount = PLAN.scenes.length;
      expect(llm.calls.map((call) => call.kind)).toEqual([
        'research',
        'plan',
        ...Array<string>(briefCount).fill('compose'),
        ...Array<string>(briefCount).fill('direct'),
      ]);
      expect(llm.calls.map((call) => call.schemaName)).toEqual([
        'EvidencePacketSchema',
        'LessonPlanSchema',
        ...Array<string>(briefCount).fill('SceneSpecSchema'),
        ...Array<string>(briefCount).fill('CueSheetSchema'),
      ]);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('delivers failed and closes when research has no fixture (empty registry)', async () => {
    const llm = new MockLlmProvider({});
    const { app, baseUrl } = await startApp(depsFor(llm, new MockTtsProvider('withWordTimings')));
    try {
      const sessionId = await postSession(baseUrl);

      const started = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build`, {
        method: 'POST',
      });
      expect(started.status).toBe(202);

      const stream = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
      const frames = await withTimeout(readFrames(stream.body), 30_000);

      // The stream ends on the terminal failure and the connection closes.
      expect(frames.map((frame) => frame.event)).toEqual(['queued', 'researching', 'failed']);
      expect(frames.at(-1)?.data.state).toBe('failed');
      // The failure is the research stage's, not a later stage's.
      expect(frames.at(-1)?.data.payload).toMatchObject({ code: 'RESEARCH_FAILED' });

      // A failed build leaves no ready lesson.
      const lessonResponse = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/lesson`);
      expect(lessonResponse.status).toBe(404);
      expect(ApiErrorSchema.parse(await lessonResponse.json()).error.code).toBe('LESSON_NOT_READY');
    } finally {
      await app.close();
    }
  }, 30_000);
});

/** Reads all eight persisted tables directly, scoped to the one session. */
async function assertPersisted(sessionId: string, lesson: LessonView): Promise<void> {
  const sessions = await db.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId));
  expect(sessions).toHaveLength(1);

  const topics = await db
    .select()
    .from(schema.topics)
    .where(eq(schema.topics.sessionId, sessionId));
  expect(topics).toHaveLength(1);
  const topic = topics[0];
  if (topic === undefined) throw new Error('no topic row for the session');
  expect(topic.rawText).toBe(TOPIC);

  const packets = await db
    .select()
    .from(schema.evidencePackets)
    .where(eq(schema.evidencePackets.topicId, topic.id));
  expect(packets).toHaveLength(1);

  const lessons = await db
    .select()
    .from(schema.lessons)
    .where(eq(schema.lessons.sessionId, sessionId));
  expect(lessons).toHaveLength(1);
  const lessonRow = lessons[0];
  if (lessonRow === undefined) throw new Error('no lesson row for the session');
  expect(lessonRow.status).toBe('ready');
  expect(lessonRow.readyAt).not.toBeNull();
  expect(lessonRow.id).toBe(lesson.id);

  const scenes = await db
    .select()
    .from(schema.scenes)
    .where(eq(schema.scenes.lessonId, lessonRow.id))
    .orderBy(schema.scenes.index);
  const sceneCount = lesson.scenes.length;
  expect(scenes).toHaveLength(sceneCount);
  expect(scenes.map((scene) => scene.index)).toEqual(scenes.map((_scene, index) => index));
  expect(scenes.map((scene) => scene.idea)).toEqual(PLAN.scenes.map((brief) => brief.idea));
  expect(scenes.every((scene) => scene.cueSheet !== null)).toBe(true);

  const sceneIds = scenes.map((scene) => scene.id);
  const utterances =
    sceneIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.utterances)
          .where(inArray(schema.utterances.sceneId, sceneIds));
  expect(utterances).toHaveLength(sceneCount);

  // 1 packet + 1 lesson + 1 scene_spec + 1 cue_sheet per scene, derived from the
  // persisted scene count. Every row bills the mock's zero.
  const costs = await db
    .select()
    .from(schema.costEntries)
    .where(eq(schema.costEntries.sessionId, sessionId));
  expect(costs).toHaveLength(2 + 2 * sceneCount);
  expect(costs.every((entry) => entry.estimatedCost === '0.000000')).toBe(true);

  const events = await db
    .select()
    .from(schema.buildEvents)
    .where(eq(schema.buildEvents.sessionId, sessionId))
    .orderBy(schema.buildEvents.seq);
  expect(events.map((event) => event.state)).toEqual([...SUCCESS_STATES]);
  expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
}

describe('builder per-scene cost attribution', () => {
  it('writes each scene_spec ledger row with its own compose call cost, not the stage total', async () => {
    const llm = new PricedComposeLlm(registry());
    const { app, baseUrl } = await startApp(depsFor(llm, new MockTtsProvider('withWordTimings')));
    try {
      const sessionId = await postSession(baseUrl);
      const started = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build`, {
        method: 'POST',
      });
      expect(started.status).toBe(202);
      const stream = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/build/events`);
      const frames = await withTimeout(readFrames(stream.body), 30_000);
      expect(frames.at(-1)?.data.state).toBe('ready');

      const rows = await db
        .select({
          index: schema.scenes.index,
          estimatedCost: schema.costEntries.estimatedCost,
        })
        .from(schema.costEntries)
        .innerJoin(schema.scenes, eq(schema.scenes.id, schema.costEntries.artefactId))
        .where(
          and(
            eq(schema.costEntries.sessionId, sessionId),
            eq(schema.costEntries.artefactKind, 'scene_spec'),
          ),
        )
        .orderBy(schema.scenes.index);

      expect(rows).toEqual([
        { index: 0, estimatedCost: PRICED_COMPOSE_USAGE[0]?.estimatedCost },
        { index: 1, estimatedCost: PRICED_COMPOSE_USAGE[1]?.estimatedCost },
      ]);
      // The stage total across both briefs must not appear on either row.
      expect(rows.every((row) => row.estimatedCost !== '0.002700')).toBe(true);
    } finally {
      await app.close();
    }
  }, 30_000);
});

function selectionError(env: Readonly<Record<string, string | undefined>>): Error {
  try {
    selectLlmProvider(env);
  } catch (error: unknown) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error('expected provider selection to fail fast');
}

describe('composition-root provider selection', () => {
  it('with LLM_PROVIDER unset, wires MockLlmProvider even when LLM_API_KEY is present', () => {
    const selected = selectLlmProvider({ LLM_API_KEY: 'dummy-not-a-real-key' });

    expect(selected.llm).toBeInstanceOf(MockLlmProvider);
    expect(selected.provider).toBe('mock');
    expect(selected.model).toBe(MODEL);
  });

  it('with LLM_PROVIDER=mock, wires MockLlmProvider even when LLM_API_KEY is present', () => {
    const selected = selectLlmProvider({
      LLM_PROVIDER: 'mock',
      LLM_API_KEY: 'dummy-not-a-real-key',
      LLM_MODEL: 'deepseek-flash',
    });

    expect(selected.llm).toBeInstanceOf(MockLlmProvider);
    expect(selected.provider).toBe('mock');
    expect(selected.model).toBe(MODEL);
  });

  it('with LLM_PROVIDER=deepseek, builds the adapter from the key and model without a network call', () => {
    const networkSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('global fetch was called during selection');
    });
    try {
      const selected = selectLlmProvider({
        LLM_PROVIDER: 'deepseek',
        LLM_API_KEY: 'dummy-not-a-real-key',
        LLM_MODEL: 'deepseek-flash',
      });

      expect(selected.llm).not.toBeInstanceOf(MockLlmProvider);
      expect(selected.provider).toBe('deepseek');
      expect(selected.model).toBe('deepseek-flash');
      expect(networkSpy).not.toHaveBeenCalled();
    } finally {
      networkSpy.mockRestore();
    }
  });

  it('normalises a case variant of deepseek without falling back to mock', () => {
    const selected = selectLlmProvider({
      LLM_PROVIDER: ' DeepSeek ',
      LLM_API_KEY: 'dummy-not-a-real-key',
      LLM_MODEL: 'deepseek-flash',
    });

    expect(selected.llm).not.toBeInstanceOf(MockLlmProvider);
    expect(selected.provider).toBe('deepseek');
    expect(selected.model).toBe('deepseek-flash');
  });

  it('fails fast naming LLM_API_KEY when LLM_PROVIDER=deepseek and the key is missing', () => {
    for (const value of [undefined, '']) {
      const env: Record<string, string | undefined> =
        value === undefined
          ? { LLM_PROVIDER: 'deepseek', LLM_MODEL: 'deepseek-flash' }
          : { LLM_PROVIDER: 'deepseek', LLM_API_KEY: value, LLM_MODEL: 'deepseek-flash' };
      const error = selectionError(env);

      expect(error.message).toContain('LLM_API_KEY');
    }
  });

  it('fails fast naming LLM_MODEL when the model is missing, never leaking the key value', () => {
    const error = selectionError({
      LLM_PROVIDER: 'deepseek',
      LLM_API_KEY: 'dummy-not-a-real-key',
    });

    expect(error.message).toContain('LLM_MODEL');
    expect(error.message).not.toContain('dummy-not-a-real-key');
  });

  it('fails fast naming LLM_PROVIDER for an unknown value, never falling back to mock', () => {
    const error = selectionError({
      LLM_PROVIDER: 'unknown-provider',
      LLM_API_KEY: 'dummy-not-a-real-key',
      LLM_MODEL: 'deepseek-flash',
    });

    expect(error.message).toContain('LLM_PROVIDER');
    expect(error.message).not.toContain('dummy-not-a-real-key');
  });
});

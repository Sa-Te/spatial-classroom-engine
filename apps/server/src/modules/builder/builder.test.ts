import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { MockLlmProvider, type LlmFixtureRegistry } from '../../platform/llm/mock.js';
import { MockTtsProvider } from '../../platform/tts/mock.js';
import * as composerModule from '../composer/compose.js';
import * as directorModule from '../director/direct.js';
import * as plannerModule from '../planner/plan.js';
import * as researchModule from '../research/research.js';
import { createSession } from '../session/session.js';
import * as validatorModule from '../validator/validate.js';
import { runBuildJob } from '../jobs/runner.js';
import { recordBuildEvent, runBuild, type BuildDeps, type BuildResult } from './builder.js';

// Every stage is spied on without being replaced: the mock delegates to the real
// pass, so "the next stage never ran" is distinguishable from "it ran and found
// nothing". This is T24's pattern, extended to the whole pipeline.
vi.mock('../research/research.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../research/research.js')>();
  return { ...actual, runResearch: vi.fn(actual.runResearch) };
});
vi.mock('../planner/plan.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../planner/plan.js')>();
  return { ...actual, runPlanner: vi.fn(actual.runPlanner) };
});
vi.mock('../composer/compose.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../composer/compose.js')>();
  return { ...actual, runComposer: vi.fn(actual.runComposer) };
});
vi.mock('../director/direct.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../director/direct.js')>();
  return { ...actual, runDirector: vi.fn(actual.runDirector) };
});
vi.mock('../validator/validate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../validator/validate.js')>();
  return { ...actual, validateScene: vi.fn(actual.validateScene) };
});

let db: NodePgDatabase<typeof schema>;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
});

afterAll(async () => {
  await closeTestDatabase();
});

beforeEach(() => {
  vi.clearAllMocks();
});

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

/** A packet the real schema accepts; its topic and instant are re-pinned by runResearch. */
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

/** Two briefs, so the plan-derived scene count is two and not a constant. */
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

/** One camera cue: resolvable, ordered, and valid against the scene above. */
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

/** A point with no preceding lookAt: resolvable, but it breaks the deixis rule. */
const SHEET_POINT_ONLY = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  utterances: [],
  cues: [
    {
      id: 'c-point',
      track: 'teacher',
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 0 },
    },
  ],
};

function registry(overrides: Partial<LlmFixtureRegistry> = {}): LlmFixtureRegistry {
  return {
    research: { fixture: PACKET, schemaName: 'EvidencePacketSchema' },
    plan: { fixture: PLAN, schemaName: 'LessonPlanSchema' },
    compose: { fixture: SCENE, schemaName: 'SceneSpecSchema' },
    direct: { fixture: SHEET, schemaName: 'CueSheetSchema' },
    ...overrides,
  };
}

function depsFor(fixtures: LlmFixtureRegistry): BuildDeps {
  return {
    db,
    llm: new MockLlmProvider(fixtures),
    tts: new MockTtsProvider('withWordTimings'),
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now: () => new Date(NOW),
  };
}

interface Built {
  readonly sessionId: string;
  readonly result: BuildResult;
}

async function build(fixtures: LlmFixtureRegistry = registry()): Promise<Built> {
  const session = await createSession(db, {
    topic: 'Why does Earth have seasons?',
    audience: AUDIENCE,
  });
  const result = await runBuild(session.id, depsFor(fixtures));
  return { sessionId: session.id, result };
}

function failureOf(result: BuildResult): Extract<BuildResult, { ok: false }> {
  if (result.ok) {
    throw new Error('the build succeeded where the test expected a refusal');
  }
  return result;
}

async function eventsFor(sessionId: string) {
  return db
    .select()
    .from(schema.buildEvents)
    .where(eq(schema.buildEvents.sessionId, sessionId))
    .orderBy(schema.buildEvents.seq);
}

async function lessonsFor(sessionId: string) {
  return db.select().from(schema.lessons).where(eq(schema.lessons.sessionId, sessionId));
}

async function failedEventOf(sessionId: string, code: string) {
  const events = await eventsFor(sessionId);
  const failed = events.filter((event) => event.state === 'failed');
  expect(failed).toHaveLength(1);
  expect(events.at(-1)?.state).toBe('failed');
  expect(failed[0]?.payload).toMatchObject({ code });
  // A provider code in the payload would let an infrastructure fault look like a
  // build fact, so the closed vocabulary is checked on the serialised payload.
  expect(JSON.stringify(failed[0]?.payload)).not.toContain('PROVIDER_');
  return failed[0]?.payload as Record<string, unknown>;
}

describe('runBuild', () => {
  it('drives the seven stages, persists every artefact, and derives the scene count from the plan', async () => {
    const { sessionId, result } = await build();

    expect(result.ok).toBe(true);
    const success = result as Extract<BuildResult, { ok: true }>;
    expect(success.sceneIds).toHaveLength(PLAN.scenes.length);

    // Seven transitions, in §15 order, with seq assigned 1..7.
    const events = await eventsFor(sessionId);
    expect(events.map((event) => event.state)).toEqual([
      'queued',
      'researching',
      'planning',
      'composing',
      'directing',
      'validating',
      'ready',
    ]);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    // The research row exists and the lesson points at it by the row id runResearch returned.
    const [packet] = await db
      .select({ id: schema.evidencePackets.id })
      .from(schema.evidencePackets)
      .innerJoin(schema.topics, eq(schema.topics.id, schema.evidencePackets.topicId))
      .where(eq(schema.topics.sessionId, sessionId));
    expect(packet).toBeDefined();

    const lessons = await lessonsFor(sessionId);
    expect(lessons).toHaveLength(1);
    const lesson = lessons[0];
    expect(lesson?.evidencePacketId).toBe(packet?.id);
    expect(lesson?.plan).toEqual(PLAN);
    expect(lesson?.status).toBe('ready');
    expect(lesson?.version).toBe(1);
    expect(lesson?.readyAt?.toISOString()).toBe(NOW);
    // 1250 ms + 1750 ms: the director's measured utterances, summed.
    expect(lesson?.durationMs).toBe(3000);

    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, success.lessonId))
      .orderBy(schema.scenes.index);
    expect(scenes.map((scene) => scene.index)).toEqual([0, 1]);
    expect(scenes.map((scene) => scene.idea)).toEqual(PLAN.scenes.map((brief) => brief.idea));
    for (const [index, scene] of scenes.entries()) {
      expect(scene.sceneSpec).toEqual(SCENE);
      // Composing wrote the spec; directing filled the sheet and pinned the one
      // measured utterance, so the sheet is the fixture with its own narration.
      expect(scene.cueSheet).toMatchObject({ sceneId: SCENE.sceneId, cues: SHEET.cues });
      expect(scene.cueSheet).toMatchObject({
        utterances: [
          {
            id: `${SCENE.sceneId}:u1`,
            text: PLAN.scenes[index]?.narrationText,
            voiceId: VOICE_ID,
          },
        ],
      });
    }

    const utterances = await db
      .select()
      .from(schema.utterances)
      .where(eq(schema.utterances.sceneId, scenes[0]?.id ?? ''));
    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.startMs).toBe(0);
    expect(utterances[0]?.durationMs).toBe(1250);
    expect(utterances[0]?.text).toBe(PLAN.scenes[0]?.narrationText);
    expect(utterances[0]?.voiceId).toBe(VOICE_ID);
    expect(utterances[0]?.wordTimings).toHaveLength(5);

    // The real modules ran, in order: one research, one plan, one compose and one
    // direct per brief, one validate per scene.
    expect(researchModule.runResearch).toHaveBeenCalledTimes(1);
    expect(plannerModule.runPlanner).toHaveBeenCalledTimes(1);
    expect(composerModule.runComposer).toHaveBeenCalledTimes(1);
    expect(directorModule.runDirector).toHaveBeenCalledTimes(2);
    expect(validatorModule.validateScene).toHaveBeenCalledTimes(2);
  });

  it('maps a research refusal to RESEARCH_FAILED and never plans', async () => {
    const { sessionId, result } = await build(
      registry({ research: { fixture: { schemaVersion: 1 }, schemaName: 'EvidencePacketSchema' } }),
    );

    expect(failureOf(result).code).toBe('RESEARCH_FAILED');
    await failedEventOf(sessionId, 'RESEARCH_FAILED');
    expect(plannerModule.runPlanner).not.toHaveBeenCalled();
    expect(composerModule.runComposer).not.toHaveBeenCalled();
  });

  it('maps a plan refusal to PLAN_FAILED and never composes', async () => {
    const { sessionId, result } = await build(
      registry({ plan: { fixture: { schemaVersion: 1 }, schemaName: 'LessonPlanSchema' } }),
    );

    expect(failureOf(result).code).toBe('PLAN_FAILED');
    await failedEventOf(sessionId, 'PLAN_FAILED');
    expect(composerModule.runComposer).not.toHaveBeenCalled();
    expect(directorModule.runDirector).not.toHaveBeenCalled();
  });

  it('maps a compose refusal to COMPOSE_FAILED and never directs', async () => {
    const { sessionId, result } = await build(
      registry({ compose: { fixture: { schemaVersion: 1 }, schemaName: 'SceneSpecSchema' } }),
    );

    expect(failureOf(result).code).toBe('COMPOSE_FAILED');
    await failedEventOf(sessionId, 'COMPOSE_FAILED');
    expect(directorModule.runDirector).not.toHaveBeenCalled();
    expect(validatorModule.validateScene).not.toHaveBeenCalled();
  });

  it('maps a director refusal to DIRECT_FAILED and never validates', async () => {
    const { sessionId, result } = await build(
      registry({ direct: { fixture: { schemaVersion: 1 }, schemaName: 'CueSheetSchema' } }),
    );

    expect(failureOf(result).code).toBe('DIRECT_FAILED');
    await failedEventOf(sessionId, 'DIRECT_FAILED');
    expect(validatorModule.validateScene).not.toHaveBeenCalled();
  });

  it('maps a validation refusal to VALIDATION_FAILED with the scene, cue and rule', async () => {
    const { sessionId, result } = await build(
      registry({ direct: { fixture: SHEET_POINT_ONLY, schemaName: 'CueSheetSchema' } }),
    );

    expect(failureOf(result).code).toBe('VALIDATION_FAILED');
    const payload = await failedEventOf(sessionId, 'VALIDATION_FAILED');

    const lessons = await lessonsFor(sessionId);
    const scenes = await db
      .select({ id: schema.scenes.id })
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lessons[0]?.id ?? ''));
    expect(payload['sceneId']).toBe(scenes[0]?.id);
    expect(payload['cueId']).toBe('c-point');
    expect(payload['rule']).toBe('look at the target before pointing at it');
  });

  it('writes fixed copy, not a thrown message, into the failed event', async () => {
    const sentinel = 'SENTINEL_RAW_ADAPTER_TEXT';
    vi.mocked(plannerModule.runPlanner).mockRejectedValueOnce(new Error(sentinel));

    const { sessionId, result } = await build();

    expect(failureOf(result).code).toBe('PLAN_FAILED');
    const payload = await failedEventOf(sessionId, 'PLAN_FAILED');
    expect(payload['message']).toBe('the PLAN_FAILED stage failed');
    expect(JSON.stringify(payload)).not.toContain(sentinel);
  });

  it('leaves ready_at null when a later stage fails, so no half-built lesson is readable', async () => {
    const { sessionId, result } = await build(
      registry({ compose: { fixture: { schemaVersion: 1 }, schemaName: 'SceneSpecSchema' } }),
    );

    expect(result.ok).toBe(false);
    const lessons = await lessonsFor(sessionId);
    expect(lessons).toHaveLength(1);
    expect(lessons[0]?.readyAt).toBeNull();
    expect(lessons[0]?.status).toBe('building');
    const events = await eventsFor(sessionId);
    expect(events.some((event) => event.state === 'ready')).toBe(false);
  });

  it('refuses a second concurrent build for one session and leaves one event chain', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const deps = depsFor(registry());

    // Two real builds, launched in the same tick, against one session.
    const first = runBuildJob(session.id, () => runBuild(session.id, deps));
    const second = runBuildJob(session.id, () => runBuild(session.id, deps));

    await expect(second).rejects.toMatchObject({ code: 'BUILD_ALREADY_RUNNING' });
    await expect(first).resolves.toMatchObject({ ok: true });

    // One chain of seven, not two interleaved chains of fourteen.
    const events = await eventsFor(session.id);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(events.filter((event) => event.state === 'queued')).toHaveLength(1);
    // The refused build wrote nothing.
    expect(await lessonsFor(session.id)).toHaveLength(1);
  });

  it('assigns seq race-safely when two writers append for one session at once', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });

    // Both transactions lock the session row before reading max(seq); without the
    // lock one writer reads a stale maximum and the unique index rejects it.
    const assigned = await Promise.all([
      recordBuildEvent(db, session.id, 'queued', { message: 'Queued' }),
      recordBuildEvent(db, session.id, 'researching', { message: 'Researching sources…' }),
    ]);

    expect([...assigned].sort((left, right) => left - right)).toEqual([1, 2]);
    const events = await eventsFor(session.id);
    expect(events.map((event) => event.seq).sort((left, right) => left - right)).toEqual([1, 2]);
  });

  it('applies migration 0002: utterance timings are NOT NULL and lessons.ready_at exists', async () => {
    const { pool } = await prepareTestDatabase();
    const { rows } = await pool.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
    }>(
      `select table_name, column_name, is_nullable
         from information_schema.columns
        where table_schema = 'public'
          and table_name in ('utterances', 'lessons', 'scenes')`,
    );
    const columns = new Map(rows.map((row) => [`${row.table_name}.${row.column_name}`, row]));

    expect(columns.get('utterances.start_ms')?.is_nullable).toBe('NO');
    expect(columns.get('utterances.duration_ms')?.is_nullable).toBe('NO');
    // Still nullable on purpose: null means the engine returned no boundaries.
    expect(columns.get('utterances.word_timings')?.is_nullable).toBe('YES');
    expect(columns.get('lessons.ready_at')?.is_nullable).toBe('YES');
    // Nullable so composing's scene_spec can be stored before directing's sheet.
    expect(columns.get('scenes.cue_sheet')?.is_nullable).toBe('YES');
  });

  it('flags route, app, server and fastify specifiers by path segment, not suffix', () => {
    expect(isForbiddenSpecifier('../../routes/build.js')).toBe(true);
    expect(isForbiddenSpecifier('../../app/routes/build.js')).toBe(true);
    expect(isForbiddenSpecifier('fastify')).toBe(true);
    expect(isForbiddenSpecifier('../research/research.js')).toBe(false);
  });

  it('imports no route module and no app instance', () => {
    const source = readFileSync(new URL('./builder.ts', import.meta.url), 'utf8');
    const specifiers = specifiersIn(source);

    // Positive control: the scan reads the real file and sees the stage modules.
    for (const stage of [
      '../research/research.js',
      '../planner/plan.js',
      '../composer/compose.js',
      '../director/direct.js',
      '../validator/validate.js',
    ]) {
      expect(specifiers).toContain(stage);
    }

    expect(specifiers.filter(isForbiddenSpecifier)).toEqual([]);
  });
});

/** A route/app/server path segment anywhere, or the Fastify package. */
function isForbiddenSpecifier(specifier: string): boolean {
  return /(^|\/)(app|server)(\.js)?$|(^|\/)routes?(\/|\.js$)|fastify/i.test(specifier);
}

function specifiersIn(source: string): string[] {
  const importPattern = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;
  return [...source.matchAll(importPattern)].map((match) => match[1] ?? '');
}

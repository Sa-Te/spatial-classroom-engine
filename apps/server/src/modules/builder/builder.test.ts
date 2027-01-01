import { readFileSync } from 'node:fs';
import type { ZodType } from '@sce/contracts';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { MockLlmProvider, type LlmFixtureRegistry } from '../../platform/llm/mock.js';
import type { LlmCallResult, LlmRequest, LlmUsage } from '../../platform/llm/provider.js';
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
let pool: Awaited<ReturnType<typeof prepareTestDatabase>>['pool'];

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  pool = prepared.pool;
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
/** P2's mocks bill nothing; the builder supplies the wire string, the ledger stores it. */
const ZERO_COST = '0.000000';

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

/** Schema-valid, but anchored past the last word the repaired call measured. */
const SHEET_WORD_OUT_OF_RANGE = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  utterances: [],
  cues: [
    {
      id: 'c-bad-word',
      track: 'teacher',
      primitive: 'teacher.lookAt',
      params: { target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 99 },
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
    provider: 'mock',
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

async function ledgerFor(sessionId: string) {
  return db.select().from(schema.costEntries).where(eq(schema.costEntries.sessionId, sessionId));
}

/** Priced rows are seeded by SQL: every mock provider bills ZERO_COST. */
async function seedSpentCost(sessionId: string, estimatedCost: string): Promise<void> {
  await pool.query(
    `insert into cost_entries
       (session_id, provider, model, prompt_version, artefact_kind, artefact_id, units, estimated_cost)
     values ($1, 'seed', $2, $3, 'tutor_answer', $4, 1, $5)`,
    [sessionId, MODEL, PROMPT_VERSION, '99999999-9999-4999-8999-999999999999', estimatedCost],
  );
}

function depsWith(llm: MockLlmProvider): BuildDeps {
  return {
    db,
    llm,
    tts: new MockTtsProvider('withWordTimings'),
    provider: 'mock',
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now: () => new Date(NOW),
  };
}

/**
 * Delegates to the real mock and tops up the session past the ceiling right
 * after the first compose call, so the stage-entry check has already passed and
 * only a per-brief guard can stop the second brief reaching the provider.
 */
class CeilingCrossingAfterFirstComposeLlm extends MockLlmProvider {
  private crossed = false;

  constructor(
    fixtures: LlmFixtureRegistry,
    private readonly onCross: () => Promise<void>,
  ) {
    super(fixtures);
  }

  override async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    const answer = await super.complete(request, schema, signal);
    if (request.kind === 'compose' && !this.crossed) {
      this.crossed = true;
      await this.onCross();
    }
    return answer;
  }
}

/** Delegates to the mock and prices the research call, so provenance must carry it. */
class PricedResearchLlm extends MockLlmProvider {
  constructor(
    fixtures: LlmFixtureRegistry,
    private readonly usage: LlmUsage,
  ) {
    super(fixtures);
  }

  override async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    const result = await super.complete(request, schema, signal);
    return request.kind === 'research' ? { value: result.value, usage: this.usage } : result;
  }
}

interface ScriptedDirectAnswer {
  readonly fixture: unknown;
  readonly estimatedCost: string;
}

/**
 * Answers each `direct` call from a script, one entry per call, and prices
 * every call it makes so both the summed repair cost and the session total are
 * checkable against the ledger. Other kinds delegate to the real mock with a
 * per-kind price, so the session's ledger sum can only match if every call is
 * billed exactly once.
 */
class ScriptedDirectLlm extends MockLlmProvider {
  readonly reported: LlmUsage[] = [];
  directCallCount = 0;
  private readonly priceByKind: Record<string, string> = {
    research: '0.000100',
    plan: '0.000200',
    compose: '0.000300',
  };

  constructor(
    fixtures: LlmFixtureRegistry,
    private readonly script: readonly ScriptedDirectAnswer[],
    private readonly afterDirectCall?: (ordinal: number) => Promise<void>,
  ) {
    super(fixtures);
  }

  override async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    if (request.kind !== 'direct') {
      const answer = await super.complete(request, schema, signal);
      const usage: LlmUsage = {
        inputTokens: 10,
        outputTokens: 5,
        estimatedCost: this.priceByKind[request.kind] ?? '0.000000',
      };
      this.reported.push(usage);
      return { value: answer.value, usage };
    }
    const scripted = this.script[this.directCallCount];
    if (scripted === undefined) {
      throw new Error(`direct call ${this.directCallCount + 1} has no scripted answer`);
    }
    this.directCallCount += 1;
    const usage: LlmUsage = {
      inputTokens: 10,
      outputTokens: 5,
      estimatedCost: scripted.estimatedCost,
    };
    this.reported.push(usage);
    await this.afterDirectCall?.(this.directCallCount);
    return { value: schema.parse(scripted.fixture), usage };
  }
}

/** Cost strings compared in integer micro-dollars, never as floats. */
function micros(estimatedCost: string): number {
  const [whole = '0', fraction = ''] = estimatedCost.split('.');
  return Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0'));
}

type ArtefactKindCounts = Record<'evidence_packet' | 'lesson' | 'scene_spec' | 'cue_sheet', number>;

/**
 * Counts ledger rows by kind, throwing on any kind the ledger must never write
 * (an `utterance` row would be a TTS ledger row, which §13.1 excludes).
 */
function countKinds(rows: readonly { readonly artefactKind: string }[]): ArtefactKindCounts {
  const counts: ArtefactKindCounts = {
    evidence_packet: 0,
    lesson: 0,
    scene_spec: 0,
    cue_sheet: 0,
  };
  for (const row of rows) {
    switch (row.artefactKind) {
      case 'evidence_packet':
      case 'lesson':
      case 'scene_spec':
      case 'cue_sheet':
        counts[row.artefactKind] += 1;
        break;
      default:
        throw new Error(`unexpected cost_entries kind '${row.artefactKind}'`);
    }
  }
  return counts;
}

/** What the pipeline actually persisted for a session, read from the artefact tables. */
async function persistedArtefactCounts(sessionId: string): Promise<ArtefactKindCounts> {
  const packets = await db
    .select({ id: schema.evidencePackets.id })
    .from(schema.evidencePackets)
    .innerJoin(schema.topics, eq(schema.topics.id, schema.evidencePackets.topicId))
    .where(eq(schema.topics.sessionId, sessionId));

  const lessons = await lessonsFor(sessionId);
  const [lesson] = lessons;
  const scenes =
    lesson === undefined
      ? []
      : await db.select().from(schema.scenes).where(eq(schema.scenes.lessonId, lesson.id));

  return {
    evidence_packet: packets.length,
    lesson: lessons.length,
    scene_spec: scenes.length,
    cue_sheet: scenes.filter((scene) => scene.cueSheet !== null).length,
  };
}

/**
 * The failure-path proof: the ledger describes what was persisted and nothing
 * else. Both sides are read from the database, so a hard-coded count cannot
 * drift away from the pipeline's real behaviour.
 */
async function assertLedgerMatchesPersisted(sessionId: string): Promise<ArtefactKindCounts> {
  const persisted = await persistedArtefactCounts(sessionId);
  const rows = await ledgerFor(sessionId);

  expect(rows).toHaveLength(
    persisted.evidence_packet + persisted.lesson + persisted.scene_spec + persisted.cue_sheet,
  );
  expect(countKinds(rows)).toEqual(persisted);

  for (const row of rows) {
    expect(row.sessionId).toBe(sessionId);
    expect(row.provider).toBe('mock');
    expect(row.model).toBe(MODEL);
    expect(row.promptVersion).toBe(PROMPT_VERSION);
    expect(row.estimatedCost).toBe(ZERO_COST);
    expect(row.units).toBeGreaterThan(0);
  }
  return persisted;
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

  it("writes the provider usage's estimatedCost into provenance and the ledger instead of a zero constant", async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    // Only the research call is priced: the rest of the ledger stays at the
    // mock's zeros, so the one priced row proves the builder reads provenance.
    const llm = new PricedResearchLlm(registry(), {
      inputTokens: 1000,
      outputTokens: 200,
      estimatedCost: '0.000540',
    });

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(true);
    const rows = await ledgerFor(session.id);
    const researchRow = rows.find((row) => row.artefactKind === 'evidence_packet');
    expect(researchRow?.estimatedCost).toBe('0.000540');
    const others = rows.filter((row) => row.artefactKind !== 'evidence_packet');
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((row) => row.estimatedCost === ZERO_COST)).toBe(true);
  });

  it('writes the BuildDeps provider label on every ledger row, including each scene_spec row', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const deps: BuildDeps = { ...depsFor(registry()), provider: 'deepseek' };

    const result = await runBuild(session.id, deps);

    expect(result.ok).toBe(true);
    const rows = await ledgerFor(session.id);
    expect(rows.map((row) => row.artefactKind).sort()).toEqual([
      'cue_sheet',
      'cue_sheet',
      'evidence_packet',
      'lesson',
      'scene_spec',
      'scene_spec',
    ]);
    expect(rows.every((row) => row.provider === 'deepseek')).toBe(true);
  });

  it('writes one ledger row per persisted artefact — six for two scenes — and every id joins', async () => {
    const { sessionId, result } = await build();
    if (!result.ok) throw new Error('expected the build to succeed');

    const rows = await ledgerFor(sessionId);
    // 1 packet + 1 lesson + 2 scene_spec + 2 cue_sheet: one row per artefact
    // instance, and all four kinds are present.
    expect(rows).toHaveLength(6);
    expect(countKinds(rows)).toEqual({
      evidence_packet: 1,
      lesson: 1,
      scene_spec: 2,
      cue_sheet: 2,
    });
    // The same fact, read from the artefact tables rather than asserted twice.
    expect(countKinds(rows)).toEqual(await persistedArtefactCounts(sessionId));

    // Per-scene rows carry units 1 — the call that produced that scene — so a
    // stage's rows sum to its provenance.units (research 1, plan 1, compose 2, direct 2).
    const unitsByKind = (kind: string): number =>
      rows.filter((row) => row.artefactKind === kind).reduce((sum, row) => sum + row.units, 0);
    expect(unitsByKind('evidence_packet')).toBe(1);
    expect(unitsByKind('lesson')).toBe(1);
    expect(unitsByKind('scene_spec')).toBe(2);
    expect(unitsByKind('cue_sheet')).toBe(2);
    expect(rows.filter((row) => row.artefactKind === 'scene_spec').map((row) => row.units)).toEqual(
      [1, 1],
    );
    expect(rows.filter((row) => row.artefactKind === 'cue_sheet').map((row) => row.units)).toEqual([
      1, 1,
    ]);

    for (const row of rows) {
      expect(row.sessionId).toBe(sessionId);
      expect(row.provider).toBe('mock');
      expect(row.model).toBe(MODEL);
      expect(row.promptVersion).toBe(PROMPT_VERSION);
      // The caller-supplied zero cost, stored rather than trusted from the mock.
      expect(row.estimatedCost).toBe(ZERO_COST);
    }

    // No TTS row: two utterances were generated, but an utterance carries no
    // model or prompt version and OPEN-1 leaves no vendor to name (§13.1).
    const utterances = await db
      .select({ id: schema.utterances.id })
      .from(schema.utterances)
      .innerJoin(schema.scenes, eq(schema.scenes.id, schema.utterances.sceneId))
      .where(eq(schema.scenes.lessonId, result.lessonId));
    expect(utterances).toHaveLength(2);
    expect(rows.map((row) => row.artefactKind)).not.toContain('utterance');

    // The join proof: a ledger row pointing at nothing is worse than no row.
    for (const row of rows) {
      switch (row.artefactKind) {
        case 'evidence_packet': {
          const [hit] = await db
            .select({ id: schema.evidencePackets.id })
            .from(schema.evidencePackets)
            .where(eq(schema.evidencePackets.id, row.artefactId));
          expect(hit, `evidence_packet ${row.artefactId}`).toBeDefined();
          break;
        }
        case 'lesson': {
          const [hit] = await db
            .select({ id: schema.lessons.id })
            .from(schema.lessons)
            .where(eq(schema.lessons.id, row.artefactId));
          expect(hit, `lesson ${row.artefactId}`).toBeDefined();
          break;
        }
        case 'scene_spec':
        case 'cue_sheet': {
          const [hit] = await db
            .select({ id: schema.scenes.id, cueSheet: schema.scenes.cueSheet })
            .from(schema.scenes)
            .where(eq(schema.scenes.id, row.artefactId));
          expect(hit, `${row.artefactKind} ${row.artefactId}`).toBeDefined();
          // A cue_sheet row must point at a scene that really carries the sheet.
          if (row.artefactKind === 'cue_sheet') {
            expect(hit?.cueSheet).not.toBeNull();
          }
          break;
        }
        default:
          throw new Error(`unexpected cost_entries kind '${row.artefactKind}'`);
      }
    }
  });

  it('maps a research refusal to RESEARCH_FAILED and never plans', async () => {
    const { sessionId, result } = await build(
      registry({ research: { fixture: { schemaVersion: 1 }, schemaName: 'EvidencePacketSchema' } }),
    );

    expect(failureOf(result).code).toBe('RESEARCH_FAILED');
    await failedEventOf(sessionId, 'RESEARCH_FAILED');
    expect(plannerModule.runPlanner).not.toHaveBeenCalled();
    expect(composerModule.runComposer).not.toHaveBeenCalled();
    // Research threw before its packet row existed, so there is nothing to bill.
    expect((await assertLedgerMatchesPersisted(sessionId)).evidence_packet).toBe(0);
  });

  it('maps a plan refusal to PLAN_FAILED and never composes', async () => {
    const { sessionId, result } = await build(
      registry({ plan: { fixture: { schemaVersion: 1 }, schemaName: 'LessonPlanSchema' } }),
    );

    expect(failureOf(result).code).toBe('PLAN_FAILED');
    await failedEventOf(sessionId, 'PLAN_FAILED');
    expect(composerModule.runComposer).not.toHaveBeenCalled();
    expect(directorModule.runDirector).not.toHaveBeenCalled();
    // The packet was persisted, the lesson was not: one ledger row, not two.
    const persisted = await assertLedgerMatchesPersisted(sessionId);
    expect(persisted).toEqual({ evidence_packet: 1, lesson: 0, scene_spec: 0, cue_sheet: 0 });
  });

  it('maps a compose refusal to COMPOSE_FAILED and never directs', async () => {
    const { sessionId, result } = await build(
      registry({ compose: { fixture: { schemaVersion: 1 }, schemaName: 'SceneSpecSchema' } }),
    );

    expect(failureOf(result).code).toBe('COMPOSE_FAILED');
    await failedEventOf(sessionId, 'COMPOSE_FAILED');
    expect(directorModule.runDirector).not.toHaveBeenCalled();
    expect(validatorModule.validateScene).not.toHaveBeenCalled();
    // Packet and lesson exist; composing failed before any scene row was written.
    const persisted = await assertLedgerMatchesPersisted(sessionId);
    expect(persisted).toEqual({ evidence_packet: 1, lesson: 1, scene_spec: 0, cue_sheet: 0 });
  });

  it('maps a director refusal to DIRECT_FAILED and never validates', async () => {
    const { sessionId, result } = await build(
      registry({ direct: { fixture: { schemaVersion: 1 }, schemaName: 'CueSheetSchema' } }),
    );

    expect(failureOf(result).code).toBe('DIRECT_FAILED');
    await failedEventOf(sessionId, 'DIRECT_FAILED');
    expect(validatorModule.validateScene).not.toHaveBeenCalled();
    // Both scene specs were persisted before the first direct call failed, so
    // four rows: packet, lesson, and one scene_spec per scene, no cue_sheet.
    const persisted = await assertLedgerMatchesPersisted(sessionId);
    expect(persisted).toEqual({ evidence_packet: 1, lesson: 1, scene_spec: 2, cue_sheet: 0 });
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
    // Every artefact was persisted before validation ran, so all six rows exist.
    const persisted = await assertLedgerMatchesPersisted(sessionId);
    expect(persisted).toEqual({ evidence_packet: 1, lesson: 1, scene_spec: 2, cue_sheet: 2 });
  });

  it('repairs only the refused scene once, persists the accepted sheet and bills both director calls on its one ledger row', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const llm = new ScriptedDirectLlm(registry(), [
      { fixture: SHEET_POINT_ONLY, estimatedCost: '0.000010' }, // scene 0, refused
      { fixture: SHEET, estimatedCost: '0.000020' }, // scene 1, accepted first time
      { fixture: SHEET, estimatedCost: '0.000030' }, // the one repair for scene 0
    ]);

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(true);

    // Only the refused scene was regenerated: it ran twice, the other scene once.
    const directInputs = vi.mocked(directorModule.runDirector).mock.calls.map((call) => call[0]);
    expect(directInputs).toHaveLength(3);
    expect(directInputs.map((input) => input.narrationText)).toEqual([
      PLAN.scenes[0]?.narrationText,
      PLAN.scenes[1]?.narrationText,
      PLAN.scenes[0]?.narrationText,
    ]);
    expect(directInputs[0]?.repair).toBeUndefined();
    expect(directInputs[1]?.repair).toBeUndefined();

    // The repair context is the refused sheet itself and the validator's problem
    // verbatim — cueId, rule and message.
    const repair = directInputs[2]?.repair;
    expect(repair?.refusedCueSheet.cues).toEqual(SHEET_POINT_ONLY.cues);
    expect(repair?.refusedCueSheet.utterances[0]?.text).toBe(PLAN.scenes[0]?.narrationText);
    expect(repair?.problems).toHaveLength(1);
    expect(repair?.problems[0]?.cueId).toBe('c-point');
    expect(repair?.problems[0]?.rule).toBe('look at the target before pointing at it');
    expect(repair?.problems[0]?.message).toContain("cue c-point points at 'earth.patch' at 0ms");

    const lessons = await lessonsFor(session.id);
    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lessons[0]?.id ?? ''))
      .orderBy(schema.scenes.index);

    // Validation ran twice on the refused scene and once on the other.
    expect(validatorModule.validateScene).toHaveBeenCalledTimes(3);
    expect(
      vi.mocked(validatorModule.validateScene).mock.calls.map((call) => call[0].sceneId),
    ).toEqual([scenes[0]?.id, scenes[0]?.id, scenes[1]?.id]);

    // The persisted row carries the accepted repaired sheet, never the refused one.
    expect(scenes[0]?.cueSheet).toMatchObject({ cues: SHEET.cues });
    expect(scenes[0]?.cueSheet).toMatchObject({
      utterances: [
        {
          id: `${SCENE.sceneId}:u1`,
          text: PLAN.scenes[0]?.narrationText,
          voiceId: VOICE_ID,
        },
      ],
    });
    expect(scenes[1]?.cueSheet).toMatchObject({ cues: SHEET.cues });

    // The repair updated the scene's one utterance row instead of inserting a second.
    for (const scene of scenes) {
      const utterances = await db
        .select({ id: schema.utterances.id })
        .from(schema.utterances)
        .where(eq(schema.utterances.sceneId, scene.id));
      expect(utterances).toHaveLength(1);
    }

    // Accounting: still one cue_sheet row per scene; the repaired scene's row
    // reports the two calls that produced its accepted sheet and their summed cost.
    const rows = await ledgerFor(session.id);
    expect(countKinds(rows)).toEqual({
      evidence_packet: 1,
      lesson: 1,
      scene_spec: 2,
      cue_sheet: 2,
    });
    const cueRows = rows.filter((row) => row.artefactKind === 'cue_sheet');
    const repairedRow = cueRows.find((row) => row.artefactId === scenes[0]?.id);
    expect(repairedRow?.units).toBe(2);
    expect(repairedRow?.estimatedCost).toBe('0.000040');
    const otherRow = cueRows.find((row) => row.artefactId === scenes[1]?.id);
    expect(otherRow?.units).toBe(1);
    expect(otherRow?.estimatedCost).toBe('0.000020');

    // Every provider call is billed exactly once: the session ledger sums to
    // every usage the fake reported, including both director calls of the repair.
    expect(rows.reduce((sum, row) => sum + micros(row.estimatedCost), 0)).toBe(
      llm.reported.reduce((sum, usage) => sum + micros(usage.estimatedCost), 0),
    );
  });

  it('caps one repair per scene: a second refusal ends VALIDATION_FAILED after two director calls for that scene and still records both calls', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const llm = new ScriptedDirectLlm(registry(), [
      { fixture: SHEET_POINT_ONLY, estimatedCost: '0.000011' }, // scene 0, refused
      { fixture: SHEET, estimatedCost: '0.000022' }, // scene 1, never validated
      { fixture: SHEET_POINT_ONLY, estimatedCost: '0.000033' }, // the one repair, refused again
    ]);

    const result = await runBuild(session.id, depsWith(llm));

    expect(failureOf(result).code).toBe('VALIDATION_FAILED');
    const payload = await failedEventOf(session.id, 'VALIDATION_FAILED');
    expect(payload['cueId']).toBe('c-point');
    expect(payload['rule']).toBe('look at the target before pointing at it');
    expect(payload['message']).toBe(
      "cue c-point points at 'earth.patch' at 0ms with no teacher.lookAt on 'earth.patch' at or before that instant",
    );

    // Exactly two director calls for the refused scene and no third; the other
    // scene was directed once and its sheet never validated.
    const directInputs = vi.mocked(directorModule.runDirector).mock.calls.map((call) => call[0]);
    expect(directInputs).toHaveLength(3);
    expect(
      directInputs.filter((input) => input.narrationText === PLAN.scenes[0]?.narrationText),
    ).toHaveLength(2);
    expect(directInputs.filter((input) => input.repair !== undefined)).toHaveLength(1);
    expect(llm.directCallCount).toBe(3);
    expect(validatorModule.validateScene).toHaveBeenCalledTimes(2);

    const lessons = await lessonsFor(session.id);
    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lessons[0]?.id ?? ''))
      .orderBy(schema.scenes.index);

    // Both calls made for the scene are recorded on its one cue_sheet row even
    // though the repair was refused, and the session total still equals all usage.
    const rows = await ledgerFor(session.id);
    const cueRows = rows.filter((row) => row.artefactKind === 'cue_sheet');
    expect(cueRows).toHaveLength(2);
    const repairedRow = cueRows.find((row) => row.artefactId === scenes[0]?.id);
    expect(repairedRow?.units).toBe(2);
    expect(repairedRow?.estimatedCost).toBe('0.000044');
    expect(cueRows.find((row) => row.artefactId === scenes[1]?.id)?.estimatedCost).toBe('0.000022');
    expect(rows.reduce((sum, row) => sum + micros(row.estimatedCost), 0)).toBe(
      llm.reported.reduce((sum, usage) => sum + micros(usage.estimatedCost), 0),
    );

    // No half-built lesson became ready.
    expect(lessons).toHaveLength(1);
    expect(lessons[0]?.readyAt).toBeNull();
    expect(lessons[0]?.status).toBe('building');

    // The exhausted path leaves the scene row with the first refused sheet (it
    // was written at directing) and the other scene's sheet untouched; a refused
    // sheet is never served as accepted because ready_at stays null.
    expect(scenes[0]?.cueSheet).toMatchObject({ cues: SHEET_POINT_ONLY.cues });
    expect(scenes[1]?.cueSheet).toMatchObject({ cues: SHEET.cues });
  });

  it('bills the repair call on the scene row even when the repaired director refuses after measuring usage', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const llm = new ScriptedDirectLlm(registry(), [
      { fixture: SHEET_POINT_ONLY, estimatedCost: '0.000011' }, // scene 0, refused
      { fixture: SHEET, estimatedCost: '0.000022' }, // scene 1, directed once
      { fixture: SHEET_WORD_OUT_OF_RANGE, estimatedCost: '0.000033' }, // repair, refused post-call
    ]);

    const result = await runBuild(session.id, depsWith(llm));

    expect(failureOf(result).code).toBe('VALIDATION_FAILED');
    const payload = await failedEventOf(session.id, 'VALIDATION_FAILED');
    expect(payload['message']).toContain('c-bad-word');
    expect(payload['message']).toContain('99');
    // The repair call returned a refusal, not a sheet: the build stops there.
    expect(llm.directCallCount).toBe(3);
    expect(directorModule.runDirector).toHaveBeenCalledTimes(3);

    const lessons = await lessonsFor(session.id);
    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lessons[0]?.id ?? ''))
      .orderBy(schema.scenes.index);
    const rows = await ledgerFor(session.id);
    const cueRows = rows.filter((row) => row.artefactKind === 'cue_sheet');
    expect(cueRows).toHaveLength(2);
    // The post-call refusal's measured usage is on the scene's one cue_sheet
    // row: two director calls, both costs summed.
    const repairedRow = cueRows.find((row) => row.artefactId === scenes[0]?.id);
    expect(repairedRow?.units).toBe(2);
    expect(repairedRow?.estimatedCost).toBe('0.000044');
    expect(rows.reduce((sum, row) => sum + micros(row.estimatedCost), 0)).toBe(
      llm.reported.reduce((sum, usage) => sum + micros(usage.estimatedCost), 0),
    );
    expect(lessons[0]?.readyAt).toBeNull();
  });

  it('refuses with COST_CEILING_REACHED before the repair director call when directing crosses the ceiling', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const llm = new ScriptedDirectLlm(
      registry(),
      [
        { fixture: SHEET_POINT_ONLY, estimatedCost: '0.000010' }, // scene 0, refused
        { fixture: SHEET, estimatedCost: '0.000020' }, // scene 1; crossing happens here
      ],
      async (ordinal) => {
        if (ordinal === 2) await seedSpentCost(session.id, '0.750000');
      },
    );

    const result = await runBuild(session.id, depsWith(llm));

    expect(failureOf(result).code).toBe('COST_CEILING_REACHED');
    const payload = await failedEventOf(session.id, 'COST_CEILING_REACHED');
    expect(payload['message']).toContain('0.750930');

    // The repair provider call never happened: the shared guard stopped it.
    expect(llm.directCallCount).toBe(2);
    expect(directorModule.runDirector).toHaveBeenCalledTimes(2);
    const directInputs = vi.mocked(directorModule.runDirector).mock.calls.map((call) => call[0]);
    expect(directInputs.every((input) => input.repair === undefined)).toBe(true);
    expect(validatorModule.validateScene).toHaveBeenCalledTimes(1);

    // The refused scene's cue_sheet row was never amended: only the first call billed.
    const lessons = await lessonsFor(session.id);
    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lessons[0]?.id ?? ''))
      .orderBy(schema.scenes.index);
    const cueRows = (await ledgerFor(session.id)).filter((row) => row.artefactKind === 'cue_sheet');
    const refusedRow = cueRows.find((row) => row.artefactId === scenes[0]?.id);
    expect(refusedRow?.units).toBe(1);
    expect(refusedRow?.estimatedCost).toBe('0.000010');
    expect(lessons[0]?.readyAt).toBeNull();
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

  it('refuses at or above the ceiling before research, records one failed event and calls no provider', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    await seedSpentCost(session.id, '0.750000');
    const llm = new MockLlmProvider(registry());

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(false);
    expect(failureOf(result).code).toBe('COST_CEILING_REACHED');
    const payload = await failedEventOf(session.id, 'COST_CEILING_REACHED');
    expect(payload['message']).toContain('0.750000');
    const events = await eventsFor(session.id);
    expect(events.map((event) => event.state)).toEqual(['queued', 'researching', 'failed']);
    expect(events.filter((event) => event.state === 'failed')).toHaveLength(1);

    // No provider call, no later stage: the spies delegate to the real passes.
    expect(llm.callCount).toBe(0);
    expect(researchModule.runResearch).not.toHaveBeenCalled();
    expect(plannerModule.runPlanner).not.toHaveBeenCalled();
    expect(composerModule.runComposer).not.toHaveBeenCalled();
    expect(directorModule.runDirector).not.toHaveBeenCalled();
    expect(validatorModule.validateScene).not.toHaveBeenCalled();

    // Nothing was persisted for the refused stage, and no lesson became ready.
    expect(await persistedArtefactCounts(session.id)).toEqual({
      evidence_packet: 0,
      lesson: 0,
      scene_spec: 0,
      cue_sheet: 0,
    });
    expect(await lessonsFor(session.id)).toEqual([]);
    const ledger = await ledgerFor(session.id);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.estimatedCost).toBe('0.750000');
  });

  it('refuses before the compose provider call mid-build, leaving ready_at null and no scene rows', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    await seedSpentCost(session.id, '0.749999');
    // The research and planning checks pass; top up past the ceiling from inside
    // the real planner call so the compose check is the one that refuses.
    const actualPlanner =
      await vi.importActual<typeof import('../planner/plan.js')>('../planner/plan.js');
    vi.mocked(plannerModule.runPlanner).mockImplementationOnce(async (...args) => {
      const planned = await actualPlanner.runPlanner(...args);
      await seedSpentCost(session.id, '0.000001');
      return planned;
    });
    const llm = new MockLlmProvider(registry());

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(false);
    expect(failureOf(result).code).toBe('COST_CEILING_REACHED');
    await failedEventOf(session.id, 'COST_CEILING_REACHED');
    expect(researchModule.runResearch).toHaveBeenCalledTimes(1);
    expect(plannerModule.runPlanner).toHaveBeenCalledTimes(1);
    expect(llm.callCount).toBe(2);
    expect(composerModule.runComposer).not.toHaveBeenCalled();
    expect(directorModule.runDirector).not.toHaveBeenCalled();

    // The lesson row exists because planning ran, but it was never ready.
    const lessons = await lessonsFor(session.id);
    expect(lessons).toHaveLength(1);
    expect(lessons[0]?.readyAt).toBeNull();
    expect(lessons[0]?.status).toBe('building');
    // No scene_spec artefact or ledger row exists for the refused compose stage.
    expect(await persistedArtefactCounts(session.id)).toEqual({
      evidence_packet: 1,
      lesson: 1,
      scene_spec: 0,
      cue_sheet: 0,
    });
    const ledger = await ledgerFor(session.id);
    expect(ledger.filter((row) => row.artefactKind === 'scene_spec')).toEqual([]);
    expect(ledger.filter((row) => row.artefactKind === 'cue_sheet')).toEqual([]);
  });

  it('refuses before the planner when research pushes spend over the ceiling', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    await seedSpentCost(session.id, '0.749999');
    // The research check passed; top up past the ceiling during the real
    // research call so the plan-stage check is the one that refuses.
    const actualResearch =
      await vi.importActual<typeof import('../research/research.js')>('../research/research.js');
    vi.mocked(researchModule.runResearch).mockImplementationOnce(async (...args) => {
      const researched = await actualResearch.runResearch(...args);
      await seedSpentCost(session.id, '0.000001');
      return researched;
    });
    const llm = new MockLlmProvider(registry());

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(false);
    expect(failureOf(result).code).toBe('COST_CEILING_REACHED');
    const payload = await failedEventOf(session.id, 'COST_CEILING_REACHED');
    expect(payload['message']).toContain('0.750000');

    expect(researchModule.runResearch).toHaveBeenCalledTimes(1);
    expect(plannerModule.runPlanner).not.toHaveBeenCalled();
    expect(composerModule.runComposer).not.toHaveBeenCalled();
    expect(directorModule.runDirector).not.toHaveBeenCalled();
    expect(validatorModule.validateScene).not.toHaveBeenCalled();
    expect(llm.calls.map((call) => call.kind)).toEqual(['research']);

    const events = await eventsFor(session.id);
    expect(events.map((event) => event.state)).toEqual([
      'queued',
      'researching',
      'planning',
      'failed',
    ]);
    expect(events.filter((event) => event.state === 'failed')).toHaveLength(1);

    // The planner never ran, so there is no lesson row at all and no ready_at.
    expect(await lessonsFor(session.id)).toEqual([]);
    expect(await persistedArtefactCounts(session.id)).toEqual({
      evidence_packet: 1,
      lesson: 0,
      scene_spec: 0,
      cue_sheet: 0,
    });
    const ledger = await ledgerFor(session.id);
    expect(ledger.filter((row) => row.artefactKind === 'evidence_packet')).toHaveLength(1);
    expect(ledger.filter((row) => row.artefactKind === 'lesson')).toEqual([]);
    expect(ledger.filter((row) => row.artefactKind === 'scene_spec')).toEqual([]);
    expect(ledger.filter((row) => row.artefactKind === 'cue_sheet')).toEqual([]);
  });

  it('checks the ceiling before every compose brief and never calls the provider for the second', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    await seedSpentCost(session.id, '0.749999');
    const llm = new CeilingCrossingAfterFirstComposeLlm(registry(), async () => {
      await seedSpentCost(session.id, '0.000001');
    });

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(false);
    expect(failureOf(result).code).toBe('COST_CEILING_REACHED');
    const payload = await failedEventOf(session.id, 'COST_CEILING_REACHED');
    expect(payload['message']).toContain('0.750000');

    // One runComposer call, one compose provider call: the second brief was
    // refused before it could reach the provider.
    expect(composerModule.runComposer).toHaveBeenCalledTimes(1);
    expect(llm.calls.map((call) => call.kind)).toEqual(['research', 'plan', 'compose']);
    expect(llm.calls.filter((call) => call.kind === 'compose')).toHaveLength(1);
    expect(directorModule.runDirector).not.toHaveBeenCalled();
    expect(validatorModule.validateScene).not.toHaveBeenCalled();

    const events = await eventsFor(session.id);
    expect(events.map((event) => event.state)).toEqual([
      'queued',
      'researching',
      'planning',
      'composing',
      'failed',
    ]);
    expect(events.filter((event) => event.state === 'failed')).toHaveLength(1);

    const lessons = await lessonsFor(session.id);
    expect(lessons).toHaveLength(1);
    expect(lessons[0]?.readyAt).toBeNull();
    expect(lessons[0]?.status).toBe('building');
    // No scene spec or cue sheet row was persisted or billed for the refused brief.
    expect(await persistedArtefactCounts(session.id)).toEqual({
      evidence_packet: 1,
      lesson: 1,
      scene_spec: 0,
      cue_sheet: 0,
    });
    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lessons[0]?.id ?? ''));
    expect(scenes).toEqual([]);
    const ledger = await ledgerFor(session.id);
    expect(ledger.filter((row) => row.artefactKind === 'scene_spec')).toEqual([]);
    expect(ledger.filter((row) => row.artefactKind === 'cue_sheet')).toEqual([]);
  });

  it('refuses before the director when composing pushes spend over the ceiling', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    await seedSpentCost(session.id, '0.749999');
    // Compose's per-brief checks pass; top up after the real composer returns
    // so the direct-stage check is the one that refuses before runDirector.
    const actualComposer =
      await vi.importActual<typeof import('../composer/compose.js')>('../composer/compose.js');
    vi.mocked(composerModule.runComposer).mockImplementationOnce(async (...args) => {
      const composed = await actualComposer.runComposer(...args);
      await seedSpentCost(session.id, '0.000001');
      return composed;
    });
    const llm = new MockLlmProvider(registry());

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(false);
    expect(failureOf(result).code).toBe('COST_CEILING_REACHED');
    const payload = await failedEventOf(session.id, 'COST_CEILING_REACHED');
    expect(payload['message']).toContain('0.750000');

    expect(composerModule.runComposer).toHaveBeenCalledTimes(1);
    expect(directorModule.runDirector).not.toHaveBeenCalled();
    expect(validatorModule.validateScene).not.toHaveBeenCalled();
    expect(llm.calls.map((call) => call.kind)).toEqual(['research', 'plan', 'compose', 'compose']);

    const events = await eventsFor(session.id);
    expect(events.map((event) => event.state)).toEqual([
      'queued',
      'researching',
      'planning',
      'composing',
      'directing',
      'failed',
    ]);
    expect(events.filter((event) => event.state === 'failed')).toHaveLength(1);

    const lessons = await lessonsFor(session.id);
    expect(lessons).toHaveLength(1);
    expect(lessons[0]?.readyAt).toBeNull();
    expect(lessons[0]?.status).toBe('building');
    // Both scene specs were persisted and billed by compose; no cue sheet exists.
    expect(await persistedArtefactCounts(session.id)).toEqual({
      evidence_packet: 1,
      lesson: 1,
      scene_spec: 2,
      cue_sheet: 0,
    });
    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lessons[0]?.id ?? ''));
    expect(scenes).toHaveLength(2);
    expect(scenes.every((scene) => scene.cueSheet === null)).toBe(true);
    const ledger = await ledgerFor(session.id);
    expect(ledger.filter((row) => row.artefactKind === 'scene_spec')).toHaveLength(2);
    expect(ledger.filter((row) => row.artefactKind === 'cue_sheet')).toEqual([]);
  });

  it('completes all seven stages when seeded spend is 0.749999, just below the ceiling', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    await seedSpentCost(session.id, '0.749999');
    const llm = new MockLlmProvider(registry());

    const result = await runBuild(session.id, depsWith(llm));

    expect(result.ok).toBe(true);
    const events = await eventsFor(session.id);
    expect(events.map((event) => event.state)).toEqual([
      'queued',
      'researching',
      'planning',
      'composing',
      'directing',
      'validating',
      'ready',
    ]);
    expect(researchModule.runResearch).toHaveBeenCalledTimes(1);
    expect(plannerModule.runPlanner).toHaveBeenCalledTimes(1);
    expect(composerModule.runComposer).toHaveBeenCalledTimes(1);
    expect(directorModule.runDirector).toHaveBeenCalledTimes(2);
    expect(validatorModule.validateScene).toHaveBeenCalledTimes(2);
    // The mock provider's calls are all ZERO_COST; the seeded row is the only
    // priced row, so the ledger is 1 seeded + 6 artefact rows.
    expect(await ledgerFor(session.id)).toHaveLength(7);
    const lessons = await lessonsFor(session.id);
    expect(lessons[0]?.status).toBe('ready');
    expect(lessons[0]?.readyAt?.toISOString()).toBe(NOW);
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

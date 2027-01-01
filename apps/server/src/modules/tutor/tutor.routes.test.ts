import { existsSync, readFileSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiErrorSchema,
  EvidencePacketSchema,
  LessonPlanSchema,
  TutorAnswerSchema,
  type EvidencePacket,
  type LessonPlan,
  type ZodType,
} from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';
import { MockLlmProvider, type LlmFixtureRegistry } from '../../platform/llm/mock.js';
import type { LlmCallResult, LlmRequest, LlmUsage } from '../../platform/llm/provider.js';
import { MockTtsProvider } from '../../platform/tts/mock.js';
import type { BuildDeps } from '../builder/builder.js';
import { createSession } from '../session/session.js';

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;
const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'tutor-v1';
const VOICE_ID = 'teacher.maya';
const NOW = '2026-12-16T12:00:00.000Z';
const UNKNOWN_SESSION_ID = '00000000-0000-4000-8000-000000000000';
/** Model-supplied id: must be discarded in favour of the inserted row's uuid. */
const MODEL_ANSWER_ID = '11111111-1111-4111-8111-111111111111';
const SENTINEL = 'SENTINEL_QUESTION_TEXT_MUST_NOT_BE_PERSISTED_7f3a';

const PACKET: EvidencePacket = EvidencePacketSchema.parse({
  schemaVersion: 1,
  id: 'packet-fixture-1',
  topic: { id: 'topic-fixture-1', rawText: 'Why does Earth have seasons?' },
  researchedAt: '2026-12-01T00:00:00.000Z',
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
      retrievedAt: '2026-12-01T00:00:00.000Z',
      excerpt: 'Earth’s axis is tilted about 23.4 degrees from the orbital plane.',
    },
  ],
  misconceptions: [],
  unresolved: [],
});

/**
 * durationTargetSec is 60 s per brief while the resolved scenes are 1 s and 5 s:
 * a route that read this target would accept atMs 60 000 and refuse 6 001.
 */
const PLAN_BASE = {
  schemaVersion: 1,
  id: 'plan-fixture-1',
  evidencePacketId: 'packet-fixture-1',
  topic: PACKET.topic,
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

const SCENE_0 = {
  idea: 'Earth leans',
  sceneSpec: {
    schemaVersion: 1,
    sceneId: 'seasons/s0',
    anchors: ['sun', 'earth'],
    objects: [],
    lights: [{ id: 'sun', kind: 'sun' }],
    manipulables: [],
  },
  cueSheet: {
    schemaVersion: 1,
    sceneId: 'seasons/s0',
    utterances: [
      { id: 'seasons/s0:u1', text: 'Earth leans about twenty-three degrees.', voiceId: VOICE_ID },
    ],
    cues: [
      {
        id: 'c0-hold',
        track: 'camera',
        primitive: 'camera.lockOff',
        params: { framing: 'wideSideProfile' },
        at: { offsetMs: 0 },
        motivation: 'hold the frame while the tilt is explained',
      },
    ],
  },
  utteranceKey: 'seasons/s0:u1',
  utteranceText: 'Earth leans about twenty-three degrees.',
  durationMs: 1000,
};

const SCENE_1 = {
  idea: 'The lean never changes',
  sceneSpec: {
    schemaVersion: 1,
    sceneId: 'seasons/s1',
    anchors: ['sun', 'earth'],
    objects: [],
    lights: [{ id: 'sun', kind: 'sun' }],
    manipulables: [],
  },
  cueSheet: {
    schemaVersion: 1,
    sceneId: 'seasons/s1',
    utterances: [
      { id: 'seasons/s1:u1', text: 'That lean stays fixed as Earth orbits.', voiceId: VOICE_ID },
    ],
    cues: [
      {
        id: 'c1-hold',
        track: 'camera',
        primitive: 'camera.lockOff',
        params: { framing: 'wideSideProfile' },
        at: { offsetMs: 0 },
        motivation: 'hold the frame while the orbit is explained',
      },
    ],
  },
  utteranceKey: 'seasons/s1:u1',
  utteranceText: 'That lean stays fixed as Earth orbits.',
  durationMs: 5000,
};

const ANSWER_FIXTURE = {
  id: MODEL_ANSWER_ID,
  answer: 'Earth’s tilt changes the angle of sunlight; distance from the Sun is not the cause.',
  groundedClaimIds: ['c1', 'c2'],
  resume: { atMs: 4000 },
};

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

/** Delegates to the mock and reports the given usage, so the ledger row is priced. */
class PricedMockLlm extends MockLlmProvider {
  constructor(
    registry: LlmFixtureRegistry,
    private readonly usage: LlmUsage,
  ) {
    super(registry);
  }

  override async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    const result = await super.complete(request, schema, signal);
    return { value: result.value, usage: this.usage };
  }
}

/** One app carrying one mock tutor fixture through the existing build deps seam. */
function appFor(
  tutorFixture: unknown,
  usage?: LlmUsage,
  provider: string = 'mock',
): { app: FastifyInstance; llm: MockLlmProvider } {
  const registry: LlmFixtureRegistry = {
    tutor: { fixture: tutorFixture, schemaName: 'TutorAnswerSchema' },
  };
  const llm =
    usage === undefined ? new MockLlmProvider(registry) : new PricedMockLlm(registry, usage);
  const buildDeps: BuildDeps = {
    db,
    llm,
    tts: new MockTtsProvider('withWordTimings'),
    provider,
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now: () => new Date(NOW),
  };
  return {
    app: buildApp({ isReady: async () => true, db, buildDeps, limits: GENEROUS_TEST_LIMITS }),
    llm,
  };
}

/**
 * Seeds the real P2/P4 rows a ready lesson needs: session (age-gate consent),
 * topic, frozen packet, ready lesson with the two-scene plan, two scenes with
 * their sheets, and each scene's measured utterance. Scene 0 resolves to
 * 1000 ms and scene 1 to 5000 ms, so the lesson's sequenced duration is the
 * sum (6000), not the per-scene max (5000).
 */
async function seedReadyLesson(): Promise<{ sessionId: string; lessonId: string }> {
  const session = await createSession(db, {
    topic: 'Why does Earth have seasons?',
    audience: AUDIENCE,
  });
  const [topic] = await db
    .select()
    .from(schema.topics)
    .where(eq(schema.topics.sessionId, session.id));
  if (topic === undefined) throw new Error('createSession wrote no topic row');

  const [packet] = await db
    .insert(schema.evidencePackets)
    .values({
      topicId: topic.id,
      schemaVersion: PACKET.schemaVersion,
      researchedAt: new Date(NOW),
      payload: PACKET,
    })
    .returning();
  if (packet === undefined) throw new Error('insert into evidence_packets returned no row');

  const plan: LessonPlan = LessonPlanSchema.parse({ ...PLAN_BASE, evidencePacketId: packet.id });
  const [lesson] = await db
    .insert(schema.lessons)
    .values({
      sessionId: session.id,
      evidencePacketId: packet.id,
      plan,
      status: 'ready',
      durationMs: 0,
      readyAt: new Date(NOW),
      version: 1,
    })
    .returning();
  if (lesson === undefined) throw new Error('insert into lessons returned no row');

  for (const [index, sceneFixture] of [SCENE_0, SCENE_1].entries()) {
    const [scene] = await db
      .insert(schema.scenes)
      .values({
        lessonId: lesson.id,
        index,
        idea: sceneFixture.idea,
        cueSheet: sceneFixture.cueSheet,
        sceneSpec: sceneFixture.sceneSpec,
      })
      .returning();
    if (scene === undefined) throw new Error('insert into scenes returned no row');
    await db.insert(schema.utterances).values({
      sceneId: scene.id,
      text: sceneFixture.utteranceText,
      voiceId: VOICE_ID,
      utteranceKey: sceneFixture.utteranceKey,
      startMs: 0,
      durationMs: sceneFixture.durationMs,
      wordTimings: null,
    });
  }

  return { sessionId: session.id, lessonId: lesson.id };
}

/**
 * A ready lesson whose scene 0 cue sheet names an utterance that has no
 * measurement, so `buildLessonPlaylist` throws `LessonPlaylistError` with
 * TIMINGS_MISSING. The cue is schema-valid, so the stored row still parses as
 * a LessonView and reaches the playlist step.
 */
async function seedUnresolvableLesson(): Promise<{ sessionId: string; lessonId: string }> {
  const seeded = await seedReadyLesson();
  const [scene] = await db
    .select({ id: schema.scenes.id })
    .from(schema.scenes)
    .where(eq(schema.scenes.lessonId, seeded.lessonId))
    .orderBy(schema.scenes.index)
    .limit(1);
  if (scene === undefined) throw new Error('seedReadyLesson wrote no scene row');
  await db
    .update(schema.scenes)
    .set({
      cueSheet: {
        ...SCENE_0.cueSheet,
        cues: [
          {
            id: 'c0-ghost',
            track: 'camera',
            primitive: 'camera.lockOff',
            params: { framing: 'wideSideProfile' },
            at: { utteranceId: 'seasons/s0:missing', wordIndex: 0 },
            motivation: 'hold the frame while the tilt is explained',
          },
        ],
      },
    })
    .where(eq(schema.scenes.id, scene.id));
  return seeded;
}

/** Priced rows are seeded by SQL: every mock provider writes ZERO_COST '0.000000'. */
async function seedSpentCost(sessionId: string, estimatedCost: string): Promise<void> {
  await pool.query(
    `insert into cost_entries
       (session_id, provider, model, prompt_version, artefact_kind, artefact_id, units, estimated_cost)
     values ($1, 'seed', $2, $3, 'lesson', $4, 1, $5)`,
    [sessionId, MODEL, PROMPT_VERSION, '99999999-9999-4999-8999-999999999999', estimatedCost],
  );
}

async function postQuestion(
  app: FastifyInstance,
  sessionId: string,
  payload: object | string,
): Promise<{ statusCode: number; json: () => unknown }> {
  return app.inject({
    method: 'POST',
    url: `/api/v1/sessions/${sessionId}/questions`,
    ...(typeof payload === 'string'
      ? { payload, headers: { 'content-type': 'application/json' } }
      : { payload }),
  });
}

interface TableCounts {
  tutor_answers: number;
  cost_entries: number;
  notes: number;
  moderation_events: number;
  build_events: number;
}

async function tableCounts(): Promise<TableCounts> {
  const { rows } = await pool.query<TableCounts>(
    `select
       (select count(*) from tutor_answers)::int as tutor_answers,
       (select count(*) from cost_entries)::int as cost_entries,
       (select count(*) from notes)::int as notes,
       (select count(*) from moderation_events)::int as moderation_events,
       (select count(*) from build_events)::int as build_events`,
  );
  const row = rows[0];
  if (row === undefined) throw new Error('the count query returned no row');
  return row;
}

function single<T>(rows: readonly T[], label: string): T {
  const [row] = rows;
  if (row === undefined) throw new Error(`expected one ${label} row, found none`);
  return row;
}

/** Every refusal asserts its status, code, envelope and unchanged table counts. */
async function expectRefusal(options: {
  app: FastifyInstance;
  sessionId: string;
  payload: object | string;
  status: number;
  code: string;
  messageIncludes?: readonly string[];
}): Promise<void> {
  const before = await tableCounts();
  const response = await postQuestion(options.app, options.sessionId, options.payload);
  expect(response.statusCode).toBe(options.status);
  const envelope = ApiErrorSchema.parse(response.json());
  expect(envelope.error.code).toBe(options.code);
  expect(envelope.error.retryable).toBe(false);
  expect(envelope.error.requestId.length).toBeGreaterThan(0);
  for (const fragment of options.messageIncludes ?? []) {
    expect(envelope.error.message).toContain(fragment);
  }
  expect(await tableCounts()).toEqual(before);
}

describe('POST /api/v1/sessions/:id/questions', () => {
  it("writes the provider usage's estimatedCost into the ledger row instead of a zero constant", async () => {
    const { sessionId } = await seedReadyLesson();
    const { app } = appFor(ANSWER_FIXTURE, {
      inputTokens: 90,
      outputTokens: 25,
      estimatedCost: '0.000780',
    });
    try {
      const response = await postQuestion(app, sessionId, { text: SENTINEL, atMs: 4000 });
      expect(response.statusCode).toBe(200);

      const costRows = await db
        .select()
        .from(schema.costEntries)
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(costRows).toHaveLength(1);
      expect(single(costRows, 'cost_entries').estimatedCost).toBe('0.000780');
    } finally {
      await app.close();
    }
  });

  it('writes the provider label from its deps into the ledger row, never a hardcoded mock', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app } = appFor(ANSWER_FIXTURE, undefined, 'deepseek');
    try {
      const response = await postQuestion(app, sessionId, { text: SENTINEL, atMs: 4000 });
      expect(response.statusCode).toBe(200);

      const costRows = await db
        .select()
        .from(schema.costEntries)
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(single(costRows, 'cost_entries').provider).toBe('deepseek');
    } finally {
      await app.close();
    }
  });

  it('answers 200, inserts one tutor_answers row and one joined cost_entries row', async () => {
    const { sessionId, lessonId } = await seedReadyLesson();
    const { app, llm } = appFor(ANSWER_FIXTURE);
    try {
      const before = await tableCounts();
      const response = await postQuestion(app, sessionId, { text: SENTINEL, atMs: 4000 });
      expect(response.statusCode).toBe(200);
      const body = TutorAnswerSchema.parse(response.json());

      // The model's id is discarded; the inserted row's uuid is the identity.
      expect(body.id).not.toBe(MODEL_ANSWER_ID);
      expect(body.answer).toBe(ANSWER_FIXTURE.answer);
      expect(body.groundedClaimIds).toEqual(ANSWER_FIXTURE.groundedClaimIds);
      expect(body.resume.atMs).toBe(ANSWER_FIXTURE.resume.atMs);
      expect(JSON.stringify(body)).not.toContain(SENTINEL);
      expect(llm.callCount).toBe(1);

      const after = await tableCounts();
      expect(Number(after.tutor_answers)).toBe(Number(before.tutor_answers) + 1);
      expect(Number(after.cost_entries)).toBe(Number(before.cost_entries) + 1);
      expect(after.notes).toBe(before.notes);
      expect(after.moderation_events).toBe(before.moderation_events);
      expect(after.build_events).toBe(before.build_events);

      const answerRows = await db
        .select()
        .from(schema.tutorAnswers)
        .where(eq(schema.tutorAnswers.sessionId, sessionId));
      expect(answerRows).toHaveLength(1);
      const answerRow = single(answerRows, 'tutor_answers');
      expect(Object.keys(answerRow).sort()).toEqual(
        [
          'answer',
          'createdAt',
          'groundedClaimIds',
          'id',
          'lessonId',
          'resumeAtMs',
          'sessionId',
        ].sort(),
      );
      expect(answerRow.id).toBe(body.id);
      expect(answerRow.sessionId).toBe(sessionId);
      expect(answerRow.lessonId).toBe(lessonId);
      expect(answerRow.answer).toBe(ANSWER_FIXTURE.answer);
      expect(answerRow.resumeAtMs).toBe(ANSWER_FIXTURE.resume.atMs);
      expect(answerRow.groundedClaimIds).toEqual(ANSWER_FIXTURE.groundedClaimIds);
      expect(answerRow.createdAt).toBeInstanceOf(Date);

      const costRows = await db
        .select()
        .from(schema.costEntries)
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(costRows).toHaveLength(1);
      const costRow = single(costRows, 'cost_entries');
      expect(costRow.provider).toBe('mock');
      expect(costRow.model).toBe(MODEL);
      expect(costRow.promptVersion).toBe(PROMPT_VERSION);
      expect(costRow.units).toBe(1);
      expect(costRow.estimatedCost).toBe('0.000000');
      expect(costRow.artefactKind).toBe('tutor_answer');
      expect(costRow.artefactId).toBe(answerRow.id);

      const joined = await db
        .select({
          answerId: schema.tutorAnswers.id,
          ledgerId: schema.costEntries.id,
        })
        .from(schema.costEntries)
        .innerJoin(schema.tutorAnswers, eq(schema.costEntries.artefactId, schema.tutorAnswers.id))
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(joined).toHaveLength(1);
      expect(joined[0]?.answerId).toBe(answerRow.id);
      expect(joined[0]?.ledgerId).toBe(costRow.id);

      // No question text is stored anywhere in the persisted rows.
      expect(JSON.stringify(answerRows)).not.toContain(SENTINEL);
    } finally {
      await app.close();
    }
  });

  it('refuses 402 COST_CEILING_REACHED at the ceiling, with no provider call and unchanged ledger counts', async () => {
    const { sessionId } = await seedReadyLesson();
    await seedSpentCost(sessionId, '0.750000');
    const { app, llm } = appFor(ANSWER_FIXTURE);
    try {
      const before = await tableCounts();
      const callsBefore = llm.callCount;
      const response = await postQuestion(app, sessionId, { text: 'Why?', atMs: 4000 });

      expect(response.statusCode).toBe(402);
      const envelope = ApiErrorSchema.parse(response.json());
      expect(envelope.error.code).toBe('COST_CEILING_REACHED');
      expect(envelope.error.retryable).toBe(false);
      expect(envelope.error.requestId.length).toBeGreaterThan(0);
      expect(envelope.error.message).toContain('0.750000');
      expect(llm.callCount).toBe(callsBefore);

      const after = await tableCounts();
      expect(after).toEqual(before);
      expect(Number(after.tutor_answers)).toBe(Number(before.tutor_answers));
      expect(Number(after.notes)).toBe(Number(before.notes));
      expect(Number(after.cost_entries)).toBe(Number(before.cost_entries));
      expect(Number(after.build_events)).toBe(Number(before.build_events));

      const answerRows = await db
        .select({ id: schema.tutorAnswers.id })
        .from(schema.tutorAnswers)
        .where(eq(schema.tutorAnswers.sessionId, sessionId));
      expect(answerRows).toEqual([]);
      const costRows = await db
        .select({ id: schema.costEntries.id })
        .from(schema.costEntries)
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(costRows).toHaveLength(1); // only the seeded priced row
    } finally {
      await app.close();
    }
  });

  it('still answers 200 and writes one ledger row at 0.749999, just below the ceiling', async () => {
    const { sessionId } = await seedReadyLesson();
    await seedSpentCost(sessionId, '0.749999');
    const { app, llm } = appFor(ANSWER_FIXTURE);
    try {
      const before = await tableCounts();
      const response = await postQuestion(app, sessionId, { text: 'Why?', atMs: 4000 });

      expect(response.statusCode).toBe(200);
      expect(TutorAnswerSchema.safeParse(response.json()).success).toBe(true);
      expect(llm.callCount).toBe(1);
      const after = await tableCounts();
      expect(Number(after.tutor_answers)).toBe(Number(before.tutor_answers) + 1);
      expect(Number(after.cost_entries)).toBe(Number(before.cost_entries) + 1);
      expect(after.notes).toBe(before.notes);
      expect(after.build_events).toBe(before.build_events);
    } finally {
      await app.close();
    }
  });

  it('accepts atMs equal to the sequenced lesson duration and refuses the next millisecond', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app, llm } = appFor({ ...ANSWER_FIXTURE, resume: { atMs: 6000 } });
    try {
      const accepted = await postQuestion(app, sessionId, {
        text: 'When is the lean fixed?',
        atMs: 6000,
      });
      expect(accepted.statusCode).toBe(200);
      const body = TutorAnswerSchema.parse(accepted.json());
      expect(body.resume.atMs).toBe(6000);
      expect(llm.callCount).toBe(1);

      // The bound refused the call before the provider saw it; the message names
      // atMs and the bound. 6000 is the scene sum and 60 000 the plan target.
      await expectRefusal({
        app,
        sessionId,
        payload: { text: 'When is the lean fixed?', atMs: 6001 },
        status: 400,
        code: 'VALIDATION_FAILED',
        messageIncludes: ['atMs', '6001', '[0, 6000]'],
      });
      expect(llm.callCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('discriminating: accepts atMs 5500, above the old per-scene max 5000 and below the sequenced sum 6000', async () => {
    const { sessionId } = await seedReadyLesson();
    // Scene durations are 1000 ms + 5000 ms: the old max bound was 5000 and the
    // sequenced sum is 6000. 5500, 5000 and 6000 must all be accepted, and an
    // answer resume equal to each accepted instant must parse and round-trip.
    for (const atMs of [5500, 5000, 6000]) {
      const { app } = appFor({ ...ANSWER_FIXTURE, resume: { atMs } });
      try {
        const accepted = await postQuestion(app, sessionId, {
          text: 'When is the lean fixed?',
          atMs,
        });
        expect(accepted.statusCode, `atMs ${atMs}`).toBe(200);
        const body = TutorAnswerSchema.parse(accepted.json());
        expect(body.resume.atMs, `resume at atMs ${atMs}`).toBe(atMs);
      } finally {
        await app.close();
      }
    }
  });

  it('rejects a non-uuid path and every body failure with 400 VALIDATION_FAILED and zero rows', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app, llm } = appFor(ANSWER_FIXTURE);
    try {
      await expectRefusal({
        app,
        sessionId: 'not-a-uuid',
        payload: { text: 'Why?', atMs: 0 },
        status: 400,
        code: 'VALIDATION_FAILED',
      });

      const bodyCases: Array<{
        payload: object | string;
        messageIncludes?: readonly string[];
      }> = [
        { payload: { atMs: 0 }, messageIncludes: ['text'] },
        { payload: { text: '', atMs: 0 }, messageIncludes: ['text'] },
        { payload: { text: 'Why?', atMs: -1 }, messageIncludes: ['atMs'] },
        { payload: { text: 'Why?', atMs: 1.5 }, messageIncludes: ['atMs'] },
        { payload: { text: 'Why?', atMs: 0, extra: true } },
        { payload: '[]' },
        { payload: '"just a string"' },
      ];
      for (const bodyCase of bodyCases) {
        await expectRefusal({
          app,
          sessionId,
          payload: bodyCase.payload,
          status: 400,
          code: 'VALIDATION_FAILED',
          messageIncludes: bodyCase.messageIncludes,
        });
      }
      // Body validation precedes the session lookup: no 404 for an unknown id.
      await expectRefusal({
        app,
        sessionId: UNKNOWN_SESSION_ID,
        payload: { text: '', atMs: 0 },
        status: 400,
        code: 'VALIDATION_FAILED',
      });
      expect(llm.callCount).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('answers 404 SESSION_NOT_FOUND for an unknown session uuid with zero rows', async () => {
    const { app } = appFor(ANSWER_FIXTURE);
    try {
      await expectRefusal({
        app,
        sessionId: UNKNOWN_SESSION_ID,
        payload: { text: 'Why?', atMs: 0 },
        status: 404,
        code: 'SESSION_NOT_FOUND',
        messageIncludes: [UNKNOWN_SESSION_ID],
      });
    } finally {
      await app.close();
    }
  });

  it('answers 404 LESSON_NOT_READY for a session with no ready lesson and zero rows', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const { app } = appFor(ANSWER_FIXTURE);
    try {
      await expectRefusal({
        app,
        sessionId: session.id,
        payload: { text: 'Why?', atMs: 0 },
        status: 404,
        code: 'LESSON_NOT_READY',
        messageIncludes: [session.id],
      });
    } finally {
      await app.close();
    }
  });

  it('maps TUTOR_ANSWER_INVALID to 502 when the fixture fails TutorAnswerSchema', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app, llm } = appFor({ ...ANSWER_FIXTURE, resume: { atMs: 'later' } });
    try {
      await expectRefusal({
        app,
        sessionId,
        payload: { text: 'Why?', atMs: 0 },
        status: 502,
        code: 'TUTOR_ANSWER_INVALID',
      });
      expect(llm.callCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('maps TUTOR_CITATION_UNRESOLVED to 422 when the answer cites a claim outside the packet', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app } = appFor({ ...ANSWER_FIXTURE, groundedClaimIds: ['c1', 'c999'] });
    try {
      await expectRefusal({
        app,
        sessionId,
        payload: { text: 'Why?', atMs: 0 },
        status: 422,
        code: 'TUTOR_CITATION_UNRESOLVED',
        messageIncludes: ['c999'],
      });
    } finally {
      await app.close();
    }
  });

  it('accepts a resume atMs equal to the sequenced lesson duration (6000)', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app } = appFor({ ...ANSWER_FIXTURE, resume: { atMs: 6000 } });
    try {
      const accepted = await postQuestion(app, sessionId, { text: 'Why?', atMs: 0 });
      expect(accepted.statusCode).toBe(200);
      expect(TutorAnswerSchema.parse(accepted.json()).resume.atMs).toBe(6000);
    } finally {
      await app.close();
    }
  });

  it('maps TUTOR_RESUME_OUT_OF_RANGE to 422 when the resume exceeds the resolved duration', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app } = appFor({ ...ANSWER_FIXTURE, resume: { atMs: 6001 } });
    try {
      await expectRefusal({
        app,
        sessionId,
        payload: { text: 'Why?', atMs: 0 },
        status: 422,
        code: 'TUTOR_RESUME_OUT_OF_RANGE',
        messageIncludes: ['6001', '[0, 6000]'],
      });
    } finally {
      await app.close();
    }
  });

  it('answers 400 VALIDATION_FAILED naming lesson, scene and code when a stored scene does not resolve, with zero rows', async () => {
    const { sessionId, lessonId } = await seedUnresolvableLesson();
    const { app, llm } = appFor(ANSWER_FIXTURE);
    try {
      await expectRefusal({
        app,
        sessionId,
        payload: { text: 'Why?', atMs: 0 },
        status: 400,
        code: 'VALIDATION_FAILED',
        messageIncludes: [lessonId, 'seasons/s0', 'TIMINGS_MISSING'],
      });
      expect(llm.callCount).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('stores no question column: tutor_answers columns are exactly the seven P4 columns', async () => {
    const { rows } = await pool.query<{ column_name: string }>(
      `select column_name
         from information_schema.columns
        where table_schema = 'public' and table_name = 'tutor_answers'
        order by ordinal_position`,
    );
    expect(rows.map((row) => row.column_name)).toEqual([
      'id',
      'session_id',
      'lesson_id',
      'answer',
      'resume_at_ms',
      'grounded_claim_ids',
      'created_at',
    ]);
  });

  it('rolls back the tutor_answers row when the ledger insert fails in the same transaction', async () => {
    const { sessionId } = await seedReadyLesson();
    const { app } = appFor(ANSWER_FIXTURE);
    const before = await tableCounts();
    await pool.query(
      `create or replace function public.t47_fail_cost() returns trigger language plpgsql as
       $$ begin raise exception 'forced cost failure'; end $$`,
    );
    await pool.query(
      'create trigger t47_fail_cost before insert on cost_entries ' +
        'for each row execute function public.t47_fail_cost()',
    );
    try {
      const response = await postQuestion(app, sessionId, { text: 'Why?', atMs: 0 });
      // A forced database failure is a 500, not one of the enumerated refusals.
      expect(response.statusCode).toBe(500);
      // The transaction rolled back both writes: no orphan tutor_answers row.
      expect(await tableCounts()).toEqual(before);
      const answerRows = await db
        .select()
        .from(schema.tutorAnswers)
        .where(eq(schema.tutorAnswers.sessionId, sessionId));
      expect(answerRows).toHaveLength(0);
    } finally {
      await pool.query('drop trigger if exists t47_fail_cost on cost_entries');
      await pool.query('drop function if exists public.t47_fail_cost()');
      await app.close();
    }
  });
});

// Guarded so a missing file is an assertion failure in the scan tests, not a
// module-level crash that prevents the route tests from reporting their red.
const SERVICE_SOURCE = readSource('./tutor.service.ts');
const ROUTES_SOURCE = readSource('./tutor.routes.ts');

function readSource(relativePath: string): string {
  const url = new URL(relativePath, import.meta.url);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
}
const IMPORT_SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;

function specifiersIn(source: string): string[] {
  return [...source.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? '');
}

describe('tutor route and service source scan', () => {
  it('reads both real files, so the scan cannot pass vacuously', () => {
    expect(SERVICE_SOURCE).toContain('export async function answerTutorQuestion');
    expect(SERVICE_SOURCE).toContain('runTutor(');
    expect(ROUTES_SOURCE).toContain("'/api/v1/sessions/:id/questions'");
    expect(ROUTES_SOURCE).toContain('TutorQuestionSchema');
  });

  it('imports no notes, moderation or builder module in service or routes', () => {
    for (const [name, source] of [
      ['tutor.service.ts', SERVICE_SOURCE],
      ['tutor.routes.ts', ROUTES_SOURCE],
    ] as const) {
      const specifiers = specifiersIn(source);
      expect(specifiers.length, name).toBeGreaterThan(0);
      const forbidden = specifiers.filter((specifier) =>
        /(notes|moderation|builder)/i.test(specifier),
      );
      expect(forbidden, name).toEqual([]);
    }
    expect(specifiersIn(SERVICE_SOURCE)).toContain('./tutor.js');
    expect(specifiersIn(SERVICE_SOURCE)).toContain('../lesson/lesson.js');
    expect(specifiersIn(SERVICE_SOURCE)).toContain('../cost/ledger.js');
    expect(specifiersIn(ROUTES_SOURCE)).toContain('./tutor.service.js');
    expect(specifiersIn(ROUTES_SOURCE)).toContain('@sce/contracts');
  });

  it('takes the lesson bound from buildLessonPlaylist with no hand-written summation or second resolve loop', () => {
    expect(SERVICE_SOURCE).toContain('buildLessonPlaylist(lesson).durationMs');
    expect(SERVICE_SOURCE).not.toContain('Math.max(');
    expect(SERVICE_SOURCE).not.toMatch(/\bresolve\s*\(/);
    expect(SERVICE_SOURCE).not.toContain('UtteranceMeasurement');
    expect(specifiersIn(SERVICE_SOURCE)).toContain('@sce/timeline');
  });

  it('contains no console, logger or request.log in either file', () => {
    for (const [name, source] of [
      ['tutor.service.ts', SERVICE_SOURCE],
      ['tutor.routes.ts', ROUTES_SOURCE],
    ] as const) {
      expect(source.length, name).toBeGreaterThan(0);
      expect(source, name).not.toMatch(/console\./);
      expect(source, name).not.toContain('logger');
      expect(source, name).not.toContain('request.log');
    }
  });

  it('never puts question text into the insert or the response and writes only via runTutor', () => {
    expect(SERVICE_SOURCE).not.toMatch(/question\s*\.\s*text/);
    expect(ROUTES_SOURCE).not.toMatch(/question\s*\.\s*text/);
    expect(SERVICE_SOURCE).not.toMatch(/\.complete\s*\(/);
    expect(SERVICE_SOURCE).not.toContain('untrusted_learner_question');
    expect(ROUTES_SOURCE).not.toContain('untrusted_learner_question');

    const insertStart = SERVICE_SOURCE.indexOf('insert(schema.tutorAnswers)');
    expect(insertStart).toBeGreaterThan(-1);
    const returningStart = SERVICE_SOURCE.indexOf('.returning(', insertStart);
    expect(returningStart).toBeGreaterThan(insertStart);
    const insertBlock = SERVICE_SOURCE.slice(insertStart, returningStart);
    expect(insertBlock).not.toContain('question');
    expect(insertBlock).not.toContain('.text');
  });

  it('reads no prior tutor_answers row and writes nothing but the answer and its ledger row', () => {
    for (const source of [SERVICE_SOURCE, ROUTES_SOURCE]) {
      expect(source).not.toMatch(/from\s*\(\s*schema\.tutorAnswers\s*\)/);
      expect(source).not.toMatch(/\.(update|delete)\s*\(/);
      expect(source).not.toContain('orderBy(');
    }
    // Exactly one insert in the service: the tutor_answers row. The ledger row
    // is written through recordCost, so there is no second insert path.
    expect((SERVICE_SOURCE.match(/\.insert\s*\(/g) ?? []).length).toBe(1);
    expect((ROUTES_SOURCE.match(/\.insert\s*\(/g) ?? []).length).toBe(0);
    // schema.tutorAnswers appears exactly twice: the insert and its returning id.
    expect((SERVICE_SOURCE.match(/schema\.tutorAnswers/g) ?? []).length).toBe(2);
  });

  it('puts both writes in one transaction and duplicates no grounding, citation or resume gate', () => {
    const transactionStart = SERVICE_SOURCE.indexOf('db.transaction(');
    const insertStart = SERVICE_SOURCE.indexOf('insert(schema.tutorAnswers)');
    const ledgerStart = SERVICE_SOURCE.indexOf('recordCost(tx');
    expect(transactionStart).toBeGreaterThan(-1);
    expect(insertStart).toBeGreaterThan(transactionStart);
    expect(ledgerStart).toBeGreaterThan(insertStart);

    // No packet-claim membership check or answer-resume bound outside runTutor.
    expect(SERVICE_SOURCE).not.toContain('packet.claims');
    expect(SERVICE_SOURCE).not.toContain('claimId');
    expect(SERVICE_SOURCE).not.toMatch(/groundedClaimIds\.(some|every|filter|length)/);
    expect(SERVICE_SOURCE).not.toMatch(/answer\.resume\.atMs\s*[<>]/);
    expect(ROUTES_SOURCE).not.toContain('groundedClaimIds');
    expect(ROUTES_SOURCE).not.toContain('resume');
    expect(ROUTES_SOURCE).not.toContain('packet');
  });
});

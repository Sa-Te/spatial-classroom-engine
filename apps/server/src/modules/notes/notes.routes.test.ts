import { existsSync, readFileSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiErrorSchema,
  EvidencePacketSchema,
  LessonPlanSchema,
  NoteArtifactSchema,
  NoteViewSchema,
  type EvidencePacket,
  type LessonPlan,
  type NoteView,
  type ZodType,
} from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';
import { MockLlmProvider } from '../../platform/llm/mock.js';
import type {
  LlmCallResult,
  LlmProvider,
  LlmRequest,
  LlmUsage,
} from '../../platform/llm/provider.js';
import { MockTtsProvider } from '../../platform/tts/mock.js';
import type { BuildDeps } from '../builder/builder.js';
import { createSession } from '../session/session.js';
import { renderNoteMarkdown } from './note-markdown.js';

// Mock-only honesty: with the mock provider this proves citation enforcement,
// persistence, the ledger pairing and renderer behaviour, not prose quality.

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;
const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'notes-v1';
const VOICE_ID = 'teacher.maya';
const NOW = '2026-12-16T12:00:00.000Z';
const UNKNOWN_SESSION_ID = '00000000-0000-4000-8000-000000000000';
const UNKNOWN_NOTE_ID = '00000000-0000-4000-8000-000000000001';
const FALLBACK_LESSON_ID = '11111111-1111-4111-8111-111111111111';
const FALLBACK_PACKET_ID = '22222222-2222-4222-8222-222222222222';

const CLAIM_ONE_TEXT = "Earth's axis is tilted about 23.4 degrees.";
const CLAIM_TWO_TEXT = 'The tilt points the same way throughout the orbit.';
const SOURCE_ONE = {
  id: 's1',
  url: 'https://example.org/tilt',
  title: 'Axial tilt',
  publisher: 'Example Observatory',
  retrievedAt: '2026-12-01T00:00:00.000Z',
  excerpt: "Earth's axis is tilted about 23.4 degrees from the orbital plane.",
};

const PACKET: EvidencePacket = EvidencePacketSchema.parse({
  schemaVersion: 1,
  id: 'packet-fixture-1',
  topic: { id: 'topic-fixture-1', rawText: 'Why does Earth have seasons?' },
  researchedAt: '2026-12-01T00:00:00.000Z',
  claims: [
    {
      id: 'c1',
      text: CLAIM_ONE_TEXT,
      numericValue: 23.4,
      unit: 'deg',
      websiteRefs: [SOURCE_ONE.url],
      confidence: 'verified',
    },
    {
      id: 'c2',
      text: CLAIM_TWO_TEXT,
      websiteRefs: [SOURCE_ONE.url],
      confidence: 'verified',
    },
  ],
  sources: [SOURCE_ONE],
  misconceptions: [],
  unresolved: [],
});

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
  ],
};

interface NoteFixtureOverrides {
  lessonId?: string;
  evidencePacketId?: string;
  generatedAt?: string;
  sections?: unknown;
  claims?: unknown;
  sources?: unknown;
}

function noteFixture(overrides: NoteFixtureOverrides = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    lessonId: overrides.lessonId ?? FALLBACK_LESSON_ID,
    lessonVersion: 1,
    evidencePacketId: overrides.evidencePacketId ?? FALLBACK_PACKET_ID,
    generatedAt: overrides.generatedAt ?? NOW,
    title: 'Why Earth has seasons',
    topic: 'Why does Earth have seasons?',
    sections: overrides.sections ?? [
      { heading: 'Tilt shapes sunlight', claimIds: ['c1'] },
      { heading: 'Distance is not the cause', claimIds: ['c2'] },
    ],
    claims: overrides.claims ?? [
      { claimId: 'c1', text: CLAIM_ONE_TEXT },
      { claimId: 'c2', text: CLAIM_TWO_TEXT },
    ],
    sources: overrides.sources ?? [SOURCE_ONE],
  };
}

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

/** A port wrapper that records requests so the injected clock is observable. */
class RecordingLlm implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  constructor(
    private readonly inner: MockLlmProvider,
    private readonly usage?: LlmUsage,
  ) {}
  async complete<T>(
    request: LlmRequest,
    schemaArg: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    this.requests.push(request);
    const result = await this.inner.complete(request, schemaArg, signal);
    return this.usage === undefined ? result : { value: result.value, usage: this.usage };
  }
}

/** One app carrying one mock notes fixture through the existing build deps seam. */
function appFor(
  fixture: unknown,
  now: () => Date = () => new Date(NOW),
  usage?: LlmUsage,
  provider: string = 'mock',
): { app: FastifyInstance; llm: MockLlmProvider; recorded: RecordingLlm } {
  const inner = new MockLlmProvider({
    notes: { fixture, schemaName: 'NoteArtifactSchema' },
  });
  const recorded = new RecordingLlm(inner, usage);
  const buildDeps: BuildDeps = {
    db,
    llm: recorded,
    tts: new MockTtsProvider('withWordTimings'),
    provider,
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now,
  };
  return {
    app: buildApp({ isReady: async () => true, db, buildDeps, limits: GENEROUS_TEST_LIMITS }),
    llm: inner,
    recorded,
  };
}

/** Seeds session, topic, frozen packet and one ready lesson (no scenes needed by notes). */
async function seedReadyLesson(): Promise<{
  sessionId: string;
  lessonId: string;
  packetId: string;
}> {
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

  return { sessionId: session.id, lessonId: lesson.id, packetId: packet.id };
}

/** Priced rows are seeded by SQL: every mock provider writes ZERO_COST '0.000000'. */
async function seedSpentCost(sessionId: string, estimatedCost: string): Promise<void> {
  await pool.query(
    `insert into cost_entries
       (session_id, provider, model, prompt_version, artefact_kind, artefact_id, units, estimated_cost)
     values ($1, 'seed', $2, $3, 'lesson', $4, 1, $5)`,
    [sessionId, MODEL, PROMPT_VERSION, FALLBACK_LESSON_ID, estimatedCost],
  );
}

async function postNote(
  app: FastifyInstance,
  sessionId: string,
  payload?: object | string,
): Promise<{ statusCode: number; json: () => unknown }> {
  return app.inject({
    method: 'POST',
    url: `/api/v1/sessions/${sessionId}/notes`,
    ...(payload === undefined
      ? {}
      : typeof payload === 'string'
        ? { payload, headers: { 'content-type': 'application/json' } }
        : { payload }),
  });
}

async function getNote(
  app: FastifyInstance,
  id: string,
): Promise<{ statusCode: number; json: () => unknown }> {
  return app.inject({ method: 'GET', url: `/api/v1/notes/${id}` });
}

interface TableCounts {
  notes: number;
  cost_entries: number;
  tutor_answers: number;
  moderation_events: number;
  build_events: number;
}

async function tableCounts(): Promise<TableCounts> {
  const { rows } = await pool.query<TableCounts>(
    `select
       (select count(*) from notes)::int as notes,
       (select count(*) from cost_entries)::int as cost_entries,
       (select count(*) from tutor_answers)::int as tutor_answers,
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
async function expectRefusal(
  request: () => Promise<{ statusCode: number; json: () => unknown }>,
  status: number,
  code: string,
  messageIncludes: readonly string[] = [],
): Promise<{ error: { code: string } }> {
  const before = await tableCounts();
  const response = await request();
  expect(response.statusCode).toBe(status);
  const envelope = ApiErrorSchema.parse(response.json());
  expect(envelope.error.code).toBe(code);
  expect(envelope.error.retryable).toBe(false);
  expect(envelope.error.requestId.length).toBeGreaterThan(0);
  for (const fragment of messageIncludes) {
    expect(envelope.error.message).toContain(fragment);
  }
  expect(await tableCounts()).toEqual(before);
  return envelope;
}

async function generateNote(app: FastifyInstance, sessionId: string): Promise<NoteView> {
  const response = await postNote(app, sessionId);
  expect(response.statusCode).toBe(201);
  return NoteViewSchema.parse(response.json());
}

describe('NoteViewSchema contract', () => {
  it('reuses NoteArtifactSchema by identity and parses a sample NoteView', () => {
    // Identity, not a copy: a restated payload shape would be a different object.
    expect(NoteViewSchema.shape.payload).toBe(NoteArtifactSchema);

    const sample = NoteViewSchema.parse({
      id: '33333333-3333-4333-8333-333333333333',
      lessonId: FALLBACK_LESSON_ID,
      payload: noteFixture(),
      renderedMarkdown: '# Why Earth has seasons\n',
      renderedFormat: 'markdown',
      createdAt: NOW,
    });

    expect(sample.payload.title).toBe('Why Earth has seasons');
    expect(sample.renderedFormat).toBe('markdown');
    expect(NoteViewSchema.safeParse({ ...sample, renderedFormat: 'html' }).success).toBe(false);
    expect(NoteViewSchema.safeParse({ ...sample, extra: true }).success).toBe(false);
  });
});

describe('POST /api/v1/sessions/:id/notes', () => {
  it('answers 201 with a parsed NoteView and writes one notes row and one joined cost_entries row', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const fixture = noteFixture({ lessonId, evidencePacketId: packetId, generatedAt: NOW });
    const artefact = NoteArtifactSchema.parse(fixture);
    const expectedMarkdown = renderNoteMarkdown(artefact);
    const { app, llm, recorded } = appFor(fixture);
    try {
      const before = await tableCounts();
      const response = await postNote(app, sessionId);
      expect(response.statusCode).toBe(201);
      const body = NoteViewSchema.parse(response.json());

      expect(body.id).not.toBe(artefact.lessonId);
      expect(body.lessonId).toBe(lessonId);
      expect(body.payload).toEqual(artefact);
      expect(body.payload.generatedAt).toBe(NOW);
      expect(body.renderedMarkdown).toBe(expectedMarkdown);
      expect(body.renderedFormat).toBe('markdown');
      expect(llm.callCount).toBe(1);
      // The route's injected NOW reached T48's request as generatedAt.
      expect(recorded.requests).toHaveLength(1);
      expect(recorded.requests[0]?.kind).toBe('notes');
      expect(recorded.requests[0]?.user).toContain(`Generated at: ${NOW}`);

      const after = await tableCounts();
      expect(Number(after.notes)).toBe(Number(before.notes) + 1);
      expect(Number(after.cost_entries)).toBe(Number(before.cost_entries) + 1);
      expect(after.tutor_answers).toBe(before.tutor_answers);
      expect(after.moderation_events).toBe(before.moderation_events);
      expect(after.build_events).toBe(before.build_events);

      const noteRows = await db
        .select()
        .from(schema.notes)
        .where(eq(schema.notes.lessonId, lessonId));
      expect(noteRows).toHaveLength(1);
      const noteRow = single(noteRows, 'notes');
      expect(Object.keys(noteRow).sort()).toEqual(
        ['createdAt', 'id', 'lessonId', 'payload', 'renderedFormat', 'renderedMarkdown'].sort(),
      );
      expect(noteRow.id).toBe(body.id);
      expect(noteRow.payload).toEqual(artefact);
      expect(noteRow.renderedMarkdown).toBe(expectedMarkdown);
      expect(noteRow.renderedFormat).toBe('markdown');
      expect(noteRow.createdAt).toBeInstanceOf(Date);
      // createdAt comes from the stored row, not a second clock read.
      expect(body.createdAt).toBe(noteRow.createdAt.toISOString());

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
      expect(costRow.artefactKind).toBe('note');
      expect(costRow.artefactId).toBe(noteRow.id);

      const joined = await db
        .select({ noteId: schema.notes.id, ledgerId: schema.costEntries.id })
        .from(schema.costEntries)
        .innerJoin(schema.notes, eq(schema.costEntries.artefactId, schema.notes.id))
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(joined).toHaveLength(1);
      expect(joined[0]?.noteId).toBe(noteRow.id);
      expect(joined[0]?.ledgerId).toBe(costRow.id);
    } finally {
      await app.close();
    }
  });

  it("writes the provider usage's estimatedCost into the ledger row instead of a zero constant", async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const fixture = noteFixture({ lessonId, evidencePacketId: packetId, generatedAt: NOW });
    const { app } = appFor(fixture, () => new Date(NOW), {
      inputTokens: 120,
      outputTokens: 30,
      estimatedCost: '0.001234',
    });
    try {
      const response = await postNote(app, sessionId);
      expect(response.statusCode).toBe(201);

      const costRows = await db
        .select()
        .from(schema.costEntries)
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(costRows).toHaveLength(1);
      expect(single(costRows, 'cost_entries').estimatedCost).toBe('0.001234');
    } finally {
      await app.close();
    }
  });

  it('writes the provider label from its deps into the ledger row, never a hardcoded mock', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const fixture = noteFixture({ lessonId, evidencePacketId: packetId, generatedAt: NOW });
    const { app } = appFor(fixture, undefined, undefined, 'deepseek');
    try {
      const response = await postNote(app, sessionId);
      expect(response.statusCode).toBe(201);

      const costRows = await db
        .select()
        .from(schema.costEntries)
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(single(costRows, 'cost_entries').provider).toBe('deepseek');
    } finally {
      await app.close();
    }
  });

  it('refuses 402 COST_CEILING_REACHED at the ceiling, with no provider call and unchanged ledger counts', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    await seedSpentCost(sessionId, '0.750000');
    const { app, llm, recorded } = appFor(noteFixture({ lessonId, evidencePacketId: packetId }));
    try {
      const before = await tableCounts();
      const callsBefore = llm.callCount;
      const requestsBefore = recorded.requests.length;
      const response = await postNote(app, sessionId);

      expect(response.statusCode).toBe(402);
      const envelope = ApiErrorSchema.parse(response.json());
      expect(envelope.error.code).toBe('COST_CEILING_REACHED');
      expect(envelope.error.retryable).toBe(false);
      expect(envelope.error.requestId.length).toBeGreaterThan(0);
      expect(envelope.error.message).toContain('0.750000');
      expect(llm.callCount).toBe(callsBefore);
      expect(recorded.requests).toHaveLength(requestsBefore);

      const after = await tableCounts();
      expect(after).toEqual(before);
      expect(Number(after.notes)).toBe(Number(before.notes));
      expect(Number(after.cost_entries)).toBe(Number(before.cost_entries));
      expect(Number(after.tutor_answers)).toBe(Number(before.tutor_answers));
      expect(Number(after.build_events)).toBe(Number(before.build_events));

      const noteRows = await db
        .select({ id: schema.notes.id })
        .from(schema.notes)
        .where(eq(schema.notes.lessonId, lessonId));
      expect(noteRows).toEqual([]);
      const costRows = await db
        .select({ id: schema.costEntries.id })
        .from(schema.costEntries)
        .where(eq(schema.costEntries.sessionId, sessionId));
      expect(costRows).toHaveLength(1); // only the seeded priced row
    } finally {
      await app.close();
    }
  });

  it('still answers 201 and writes one ledger row at 0.749999, just below the ceiling', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    await seedSpentCost(sessionId, '0.749999');
    const { app, llm } = appFor(noteFixture({ lessonId, evidencePacketId: packetId }));
    try {
      const before = await tableCounts();
      const response = await postNote(app, sessionId);

      expect(response.statusCode).toBe(201);
      expect(NoteViewSchema.safeParse(response.json()).success).toBe(true);
      expect(llm.callCount).toBe(1);
      const after = await tableCounts();
      expect(Number(after.notes)).toBe(Number(before.notes) + 1);
      expect(Number(after.cost_entries)).toBe(Number(before.cost_entries) + 1);
      expect(after.tutor_answers).toBe(before.tutor_answers);
      expect(after.build_events).toBe(before.build_events);
    } finally {
      await app.close();
    }
  });

  it('accepts an absent body and an empty object body', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const { app } = appFor(noteFixture({ lessonId, evidencePacketId: packetId }));
    try {
      const absent = await postNote(app, sessionId);
      expect(absent.statusCode).toBe(201);
      expect(NoteViewSchema.safeParse(absent.json()).success).toBe(true);
      const emptyObject = await postNote(app, sessionId, {});
      expect(emptyObject.statusCode).toBe(201);
      expect(NoteViewSchema.safeParse(emptyObject.json()).success).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('stores the notes table columns as §13 names them', async () => {
    const { rows } = await pool.query<{ column_name: string }>(
      `select column_name
         from information_schema.columns
        where table_schema = 'public' and table_name = 'notes'
        order by ordinal_position`,
    );
    expect(rows.map((row) => row.column_name)).toEqual([
      'id',
      'lesson_id',
      'payload',
      'rendered_markdown',
      'rendered_format',
      'created_at',
    ]);
  });

  it('rejects a non-uuid path and non-empty or non-object bodies with 400 VALIDATION_FAILED and zero rows', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const { app, llm } = appFor(noteFixture({ lessonId, evidencePacketId: packetId }));
    try {
      await expectRefusal(() => postNote(app, 'not-a-uuid'), 400, 'VALIDATION_FAILED');
      await expectRefusal(
        () => postNote(app, sessionId, { extra: true }),
        400,
        'VALIDATION_FAILED',
        ['extra'],
      );
      await expectRefusal(() => postNote(app, sessionId, '[]'), 400, 'VALIDATION_FAILED');
      await expectRefusal(
        () => postNote(app, sessionId, '"just a string"'),
        400,
        'VALIDATION_FAILED',
      );
      // Body validation precedes the session lookup: unknown id still 400.
      await expectRefusal(
        () => postNote(app, UNKNOWN_SESSION_ID, { extra: true }),
        400,
        'VALIDATION_FAILED',
      );
      expect(llm.callCount).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('refuses a JSON null body with 400 VALIDATION_FAILED and zero rows', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const { app, llm } = appFor(noteFixture({ lessonId, evidencePacketId: packetId }));
    try {
      await expectRefusal(() => postNote(app, sessionId, 'null'), 400, 'VALIDATION_FAILED');
      expect(llm.callCount).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('answers 404 SESSION_NOT_FOUND for an unknown session uuid with zero rows', async () => {
    const { app, llm } = appFor(noteFixture());
    try {
      await expectRefusal(() => postNote(app, UNKNOWN_SESSION_ID), 404, 'SESSION_NOT_FOUND', [
        UNKNOWN_SESSION_ID,
      ]);
      expect(llm.callCount).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('answers 404 LESSON_NOT_READY for a session with no ready lesson and zero rows', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const { app, llm } = appFor(noteFixture());
    try {
      await expectRefusal(() => postNote(app, session.id), 404, 'LESSON_NOT_READY', [session.id]);
      expect(llm.callCount).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('maps NOTE_INVALID to 502 when the fixture fails NoteArtifactSchema and writes zero rows', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const { app, llm } = appFor(
      noteFixture({ lessonId, evidencePacketId: packetId, sections: [] }),
    );
    try {
      await expectRefusal(() => postNote(app, sessionId), 502, 'NOTE_INVALID');
      expect(llm.callCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('maps NOTE_CITATION_UNRESOLVED to 422 when the fixture cites c999 and writes zero rows', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const { app } = appFor(
      noteFixture({
        lessonId,
        evidencePacketId: packetId,
        sections: [{ heading: 'Ungrounded', claimIds: ['c1', 'c999'] }],
      }),
    );
    try {
      await expectRefusal(() => postNote(app, sessionId), 422, 'NOTE_CITATION_UNRESOLVED', [
        'c999',
      ]);
    } finally {
      await app.close();
    }
  });

  it('rolls back the notes row when the ledger insert fails in the same transaction', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const { app } = appFor(noteFixture({ lessonId, evidencePacketId: packetId }));
    const before = await tableCounts();
    await pool.query(
      `create or replace function public.t49_fail_cost() returns trigger language plpgsql as
       $$ begin raise exception 'forced cost failure'; end $$`,
    );
    await pool.query(
      'create trigger t49_fail_cost before insert on cost_entries ' +
        'for each row execute function public.t49_fail_cost()',
    );
    try {
      const response = await postNote(app, sessionId);
      // A forced database failure is a 500, not one of the enumerated refusals
      // (same T47 rollback-test pattern; the low is recorded, not hidden).
      expect(response.statusCode).toBe(500);
      expect(await tableCounts()).toEqual(before);
      const noteRows = await db
        .select()
        .from(schema.notes)
        .where(eq(schema.notes.lessonId, lessonId));
      expect(noteRows).toHaveLength(0);
    } finally {
      await pool.query('drop trigger if exists t49_fail_cost on cost_entries');
      await pool.query('drop function if exists public.t49_fail_cost()');
      await app.close();
    }
  });
});

describe('GET /api/v1/notes/:id', () => {
  it('returns 200 with the stored NoteView including renderedMarkdown, without writing or regenerating', async () => {
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const fixture = noteFixture({ lessonId, evidencePacketId: packetId });
    const expectedMarkdown = renderNoteMarkdown(NoteArtifactSchema.parse(fixture));
    const { app, llm } = appFor(fixture);
    try {
      const created = await generateNote(app, sessionId);
      const before = await tableCounts();
      const callCountBefore = llm.callCount;

      const response = await getNote(app, created.id);
      expect(response.statusCode).toBe(200);
      const body = NoteViewSchema.parse(response.json());
      expect(body).toEqual(created);
      expect(body.renderedMarkdown).toBe(expectedMarkdown);
      expect(llm.callCount).toBe(callCountBefore);
      expect(await tableCounts()).toEqual(before);
    } finally {
      await app.close();
    }
  });

  it('serves the stored renderedMarkdown verbatim and never re-renders on GET', async () => {
    const SENTINEL_MARKDOWN = 'SENTINEL_STORED_MARKDOWN_MUST_NOT_BE_RERENDERED_4c1e';
    const { sessionId, lessonId, packetId } = await seedReadyLesson();
    const fixture = noteFixture({ lessonId, evidencePacketId: packetId });
    const { app, llm } = appFor(fixture);
    try {
      const created = await generateNote(app, sessionId);
      await pool.query('update notes set rendered_markdown = $1 where id = $2', [
        SENTINEL_MARKDOWN,
        created.id,
      ]);
      const before = await tableCounts();

      const response = await getNote(app, created.id);
      expect(response.statusCode).toBe(200);
      const body = NoteViewSchema.parse(response.json());
      expect(body.renderedMarkdown).toBe(SENTINEL_MARKDOWN);
      expect(body.renderedMarkdown).not.toBe(renderNoteMarkdown(NoteArtifactSchema.parse(fixture)));
      expect(body.payload).toEqual(created.payload);
      expect(llm.callCount).toBe(1);
      expect(await tableCounts()).toEqual(before);
    } finally {
      await app.close();
    }
  });

  it('rejects a non-uuid with 400 VALIDATION_FAILED and an unknown uuid with 404 NOTE_NOT_FOUND, writing nothing', async () => {
    const { app } = appFor(noteFixture());
    try {
      await expectRefusal(() => getNote(app, 'not-a-uuid'), 400, 'VALIDATION_FAILED');
      await expectRefusal(() => getNote(app, UNKNOWN_NOTE_ID), 404, 'NOTE_NOT_FOUND', [
        UNKNOWN_NOTE_ID,
      ]);
    } finally {
      await app.close();
    }
  });
});

// Guarded so a missing file is an assertion failure in the scan tests, not a
// module-level crash that prevents the route tests from reporting their red.
const SERVICE_SOURCE = readSource('./notes.service.ts');
const ROUTES_SOURCE = readSource('./notes.routes.ts');

function readSource(relativePath: string): string {
  const url = new URL(relativePath, import.meta.url);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
}
const IMPORT_SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;

function specifiersIn(source: string): string[] {
  return [...source.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? '');
}

describe('notes route and service source scan', () => {
  it('reads both real files, so the scan cannot pass vacuously', () => {
    expect(SERVICE_SOURCE).toContain('export async function createNote');
    expect(SERVICE_SOURCE).toContain('export async function getNoteView');
    expect(SERVICE_SOURCE).toContain('runNotes(');
    expect(SERVICE_SOURCE).toContain('renderNoteMarkdown(');
    expect(ROUTES_SOURCE).toContain("'/api/v1/sessions/:id/notes'");
    expect(ROUTES_SOURCE).toContain("'/api/v1/notes/:id'");
  });

  it('imports no builder, runner, executor, moderation or lesson-write module', () => {
    for (const [name, source] of [
      ['notes.service.ts', SERVICE_SOURCE],
      ['notes.routes.ts', ROUTES_SOURCE],
    ] as const) {
      const specifiers = specifiersIn(source);
      expect(specifiers.length, name).toBeGreaterThan(0);
      const forbidden = specifiers.filter((specifier) =>
        /(builder|runner|executor|moderation|lesson\.routes)/i.test(specifier),
      );
      expect(forbidden, name).toEqual([]);
    }
    expect(specifiersIn(SERVICE_SOURCE)).toContain('./notes.js');
    expect(specifiersIn(SERVICE_SOURCE)).toContain('./note-markdown.js');
    expect(specifiersIn(SERVICE_SOURCE)).toContain('../lesson/lesson.js');
    expect(specifiersIn(SERVICE_SOURCE)).toContain('../cost/ledger.js');
    expect(specifiersIn(ROUTES_SOURCE)).toContain('./notes.service.js');
    expect(specifiersIn(ROUTES_SOURCE)).toContain('../session/session.js');
  });

  it('contains no console, logger or request.log in either file', () => {
    for (const [name, source] of [
      ['notes.service.ts', SERVICE_SOURCE],
      ['notes.routes.ts', ROUTES_SOURCE],
    ] as const) {
      expect(source.length, name).toBeGreaterThan(0);
      expect(source, name).not.toMatch(/console\./);
      expect(source, name).not.toContain('logger');
      expect(source, name).not.toContain('request.log');
    }
  });

  it('calls T48 runNotes and renderNoteMarkdown and copies no grounding, citation or renderer logic', () => {
    expect(SERVICE_SOURCE).not.toMatch(/\.complete\s*\(/);
    expect(SERVICE_SOURCE).not.toContain('packet.claims');
    expect(SERVICE_SOURCE).not.toContain('packet.sources');
    expect(SERVICE_SOURCE).not.toMatch(/claimIds/);
    expect(SERVICE_SOURCE).not.toMatch(/claimId/);
    expect(SERVICE_SOURCE).not.toContain('NOTE_CITATION_UNRESOLVED');
    expect(SERVICE_SOURCE).not.toContain('NOTE_INVALID');
    expect(SERVICE_SOURCE).not.toContain('ESCAPES');
    expect(SERVICE_SOURCE).not.toContain('escapeText');
    expect(SERVICE_SOURCE).not.toContain('isSafeHttpUrl');
    expect(SERVICE_SOURCE).not.toContain('replace(');
    expect(ROUTES_SOURCE).not.toMatch(/new NotesRefusal|NoteArtifactSchema|packet\.claims/);
    // The route maps refusal codes from runNotes rather than reconstructing them.
    expect(ROUTES_SOURCE).toContain('NOTE_INVALID: 502');
    expect(ROUTES_SOURCE).toContain('NOTE_CITATION_UNRESOLVED: 422');
  });

  it('puts both writes in one transaction, has one insert path and never updates or deletes', () => {
    const transactionStart = SERVICE_SOURCE.indexOf('db.transaction(');
    const insertStart = SERVICE_SOURCE.indexOf('insert(schema.notes)');
    const ledgerStart = SERVICE_SOURCE.indexOf('recordCost(tx');
    expect(transactionStart).toBeGreaterThan(-1);
    expect(insertStart).toBeGreaterThan(transactionStart);
    expect(ledgerStart).toBeGreaterThan(insertStart);

    expect((SERVICE_SOURCE.match(/\.insert\s*\(/g) ?? []).length).toBe(1);
    expect((ROUTES_SOURCE.match(/\.insert\s*\(/g) ?? []).length).toBe(0);
    expect((SERVICE_SOURCE.match(/runNotes\s*\(/g) ?? []).length).toBe(1);
    expect((SERVICE_SOURCE.match(/renderNoteMarkdown\s*\(/g) ?? []).length).toBe(1);
    for (const source of [SERVICE_SOURCE, ROUTES_SOURCE]) {
      expect(source).not.toMatch(/\.(update|delete)\s*\(/);
    }
  });
});

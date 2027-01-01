import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';

import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase, readErrorField } from '../../db/test-database.js';
import type { ComposerProvenance } from '../composer/compose.js';
import type { DirectorProvenance } from '../director/direct.js';
import type { PlanProvenance } from '../planner/plan.js';
import type { ResearchProvenance } from '../research/research.js';
import { createSession } from '../session/session.js';
import {
  addCostStrings,
  amendCost,
  recordCost,
  type ArtefactKind,
  type CostEntry,
  type Provenance,
} from './ledger.js';

// Destructive user of `sce_test`, like schema/session/research/builder. One
// `recordCost` call is one row, and `builder.test.ts` counts those rows, so the
// two files must not run concurrently: `fileParallelism: false` in
// `apps/server/vitest.config.ts` serialises them, and this file's
// `prepareTestDatabase()` drops and re-migrates the schema before it asserts.

const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'build-v1';
const ZERO_COST = '0.000000';
const NON_ZERO_COST = '0.250000';
const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;

let db: NodePgDatabase<typeof schema>;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
});

afterAll(async () => {
  await closeTestDatabase();
});

async function aSession(): Promise<string> {
  const session = await createSession(db, {
    topic: 'Why does Earth have seasons?',
    audience: AUDIENCE,
  });
  return session.id;
}

async function rowsFor(sessionId: string) {
  return db.select().from(schema.costEntries).where(eq(schema.costEntries.sessionId, sessionId));
}

/** A real session → topic → evidence_packets → lessons chain for the P4 artefact rows. */
async function seedLessonChain(sessionId: string): Promise<{ lessonId: string }> {
  const [topic] = await db
    .select({ id: schema.topics.id })
    .from(schema.topics)
    .where(eq(schema.topics.sessionId, sessionId));
  if (topic === undefined) throw new Error('insert into topics returned no row');

  const [packet] = await db
    .insert(schema.evidencePackets)
    .values({
      topicId: topic.id,
      schemaVersion: 1,
      researchedAt: new Date('2024-01-01T00:00:00.000Z'),
      payload: { claims: [{ id: 'c1' }], sources: [{ id: 's1' }] },
    })
    .returning();
  if (packet === undefined) throw new Error('insert into evidence_packets returned no row');

  const [lesson] = await db
    .insert(schema.lessons)
    .values({
      sessionId,
      evidencePacketId: packet.id,
      plan: { title: 'Why does Earth have seasons?', scenes: [{ index: 0 }] },
      status: 'ready',
      durationMs: 84_000,
      readyAt: new Date('2024-01-01T00:00:00.000Z'),
      version: 1,
    })
    .returning();
  if (lesson === undefined) throw new Error('insert into lessons returned no row');

  return { lessonId: lesson.id };
}

/** Returns the thrown value, or null when the operation succeeded. */
async function captureFailure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

describe('recordCost', () => {
  it('inserts exactly one cost_entries row per call and stores the caller-supplied values', async () => {
    const sessionId = await aSession();
    // `artefact_id` is deliberately not a foreign key (§13), so an opaque id is
    // enough here; the join proof against real rows lives in builder.test.ts.
    const packetId = '11111111-1111-4111-8111-111111111111';
    const lessonId = '22222222-2222-4222-8222-222222222222';

    await recordCost(db, {
      sessionId,
      artefactKind: 'evidence_packet',
      artefactId: packetId,
      provider: 'mock',
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 1,
      estimatedCost: ZERO_COST,
    });
    await recordCost(db, {
      sessionId,
      artefactKind: 'lesson',
      artefactId: lessonId,
      provider: 'acme-llm',
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 3,
      estimatedCost: '0.125000',
    });

    const rows = await rowsFor(sessionId);
    expect(rows).toHaveLength(2);

    const packet = rows.find((row) => row.artefactId === packetId);
    expect(packet).toMatchObject({
      sessionId,
      // Passed explicitly, not defaulted: the ledger stores the caller's label.
      provider: 'mock',
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      artefactKind: 'evidence_packet',
      artefactId: packetId,
      units: 1,
      // Stored as the caller's wire string, never computed from a price table.
      estimatedCost: ZERO_COST,
    });

    const lesson = rows.find((row) => row.artefactId === lessonId);
    // A price table would have overwritten 0.125000 with its own figure.
    expect(lesson?.provider).toBe('acme-llm');
    expect(lesson?.units).toBe(3);
    expect(lesson?.estimatedCost).toBe('0.125000');
  });

  it('refuses a row for a session that does not exist and writes nothing', async () => {
    const before = await db.select({ id: schema.costEntries.id }).from(schema.costEntries);

    const error = await captureFailure(() =>
      recordCost(db, {
        sessionId: '00000000-0000-4000-8000-000000000000',
        artefactKind: 'lesson',
        artefactId: '33333333-3333-4333-8333-333333333333',
        provider: 'mock',
        model: MODEL,
        promptVersion: PROMPT_VERSION,
        units: 1,
        estimatedCost: ZERO_COST,
      }),
    );

    // `cost_entries.session_id` is a foreign key, so a provenance row can never
    // name a session that does not exist.
    expect(readErrorField(error, 'code')).toBe('23503');
    const after = await db.select({ id: schema.costEntries.id }).from(schema.costEntries);
    expect(after).toHaveLength(before.length);
  });

  it('stores a deepseek provider label verbatim', async () => {
    const sessionId = await aSession();
    const packetId = '44444444-4444-4444-8444-444444444444';

    await recordCost(db, {
      sessionId,
      artefactKind: 'evidence_packet',
      artefactId: packetId,
      provider: 'deepseek',
      model: 'deepseek-flash',
      promptVersion: PROMPT_VERSION,
      units: 1,
      estimatedCost: NON_ZERO_COST,
    });

    const [row] = (await rowsFor(sessionId)).filter((entry) => entry.artefactId === packetId);
    expect(row?.provider).toBe('deepseek');
    expect(row?.model).toBe('deepseek-flash');
  });

  it('refuses an empty or whitespace-only provider before any row is written', async () => {
    const sessionId = await aSession();
    const before = await db.select({ id: schema.costEntries.id }).from(schema.costEntries);

    for (const provider of ['', '   ']) {
      const error = await captureFailure(() =>
        recordCost(db, {
          sessionId,
          artefactKind: 'lesson',
          artefactId: '55555555-5555-4555-8555-555555555555',
          provider,
          model: MODEL,
          promptVersion: PROMPT_VERSION,
          units: 1,
          estimatedCost: ZERO_COST,
        }),
      );

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('provider');
    }

    const after = await db.select({ id: schema.costEntries.id }).from(schema.costEntries);
    expect(after).toHaveLength(before.length);
  });

  it('makes provider a required CostEntry field, never optional', () => {
    type ProviderOptional = undefined extends CostEntry['provider'] ? true : false;
    expectTypeOf<ProviderOptional>().toEqualTypeOf<false>();
    expectTypeOf<Provenance['provider']>().toEqualTypeOf<string>();
    expectTypeOf<CostEntry['provider']>().toEqualTypeOf<string>();
  });

  it('declares one provenance shape: all four stage results are structurally identical', () => {
    // The four interfaces are declared independently, so only this assertion ties
    // them together; a field renamed in one module fails `pnpm typecheck` here.
    expectTypeOf<ResearchProvenance>().toEqualTypeOf<Provenance>();
    expectTypeOf<PlanProvenance>().toEqualTypeOf<Provenance>();
    expectTypeOf<ComposerProvenance>().toEqualTypeOf<Provenance>();
    expectTypeOf<DirectorProvenance>().toEqualTypeOf<Provenance>();
  });

  it('enumerates exactly the six P4 kinds and keeps tts absent under P4-vendor', () => {
    expectTypeOf<ArtefactKind>().toEqualTypeOf<
      'evidence_packet' | 'lesson' | 'scene_spec' | 'cue_sheet' | 'tutor_answer' | 'note'
    >();
    // @ts-expect-error P4-vendor freezes no TTS vendor, so no tts kind exists yet.
    const rejectedTts: ArtefactKind = 'tts';
    void rejectedTts;
  });

  it('records one tutor_answer row that joins to a real tutor_answers row', async () => {
    const sessionId = await aSession();
    const { lessonId } = await seedLessonChain(sessionId);
    const [answer] = await db
      .insert(schema.tutorAnswers)
      .values({
        sessionId,
        lessonId,
        answer: 'Earth reflects sunlight evenly across its tilted surface.',
        resumeAtMs: 12_400,
        groundedClaimIds: ['c1'],
      })
      .returning();
    if (answer === undefined) throw new Error('insert into tutor_answers returned no row');

    await recordCost(db, {
      sessionId,
      artefactKind: 'tutor_answer',
      artefactId: answer.id,
      provider: 'acme-llm',
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 2,
      estimatedCost: NON_ZERO_COST,
    });

    const rows = (await rowsFor(sessionId)).filter((row) => row.artefactKind === 'tutor_answer');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: 'acme-llm',
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 2,
      // Stored verbatim: the ledger never prices the tutor call.
      estimatedCost: NON_ZERO_COST,
      artefactId: answer.id,
    });
    expect(rows[0]?.estimatedCost).toBe('0.250000');

    const joined = await db
      .select({ id: schema.tutorAnswers.id })
      .from(schema.costEntries)
      .innerJoin(schema.tutorAnswers, eq(schema.costEntries.artefactId, schema.tutorAnswers.id))
      .where(eq(schema.costEntries.artefactKind, 'tutor_answer'));
    expect(joined).toEqual([{ id: answer.id }]);
  });

  it('amends the one existing row for a repaired artefact in place, never appending a second', async () => {
    const sessionId = await aSession();
    const sceneId = '66666666-6666-4666-8666-666666666666';

    await recordCost(db, {
      sessionId,
      artefactKind: 'cue_sheet',
      artefactId: sceneId,
      provider: 'deepseek',
      model: 'deepseek-flash',
      promptVersion: PROMPT_VERSION,
      units: 1,
      estimatedCost: '0.000010',
    });
    await amendCost(db, {
      sessionId,
      artefactKind: 'cue_sheet',
      artefactId: sceneId,
      units: 2,
      estimatedCost: '0.000040',
    });

    const rows = await rowsFor(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: 'deepseek',
      model: 'deepseek-flash',
      promptVersion: PROMPT_VERSION,
      artefactKind: 'cue_sheet',
      artefactId: sceneId,
      units: 2,
      estimatedCost: '0.000040',
    });
  });

  it('refuses to amend a row that does not exist instead of silently losing the call', async () => {
    const sessionId = await aSession();
    const before = await rowsFor(sessionId);

    const error = await captureFailure(() =>
      amendCost(db, {
        sessionId,
        artefactKind: 'cue_sheet',
        artefactId: '77777777-7777-4777-8777-777777777777',
        units: 2,
        estimatedCost: '0.000044',
      }),
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('amendCost');
    expect(await rowsFor(sessionId)).toHaveLength(before.length);
  });

  it('refuses to amend when more than one row matches, so a duplicate is never bulk-overwritten', async () => {
    const sessionId = await aSession();
    const sceneId = '88888888-8888-4888-8888-888888888888';
    for (const estimatedCost of ['0.000010', '0.000011']) {
      await recordCost(db, {
        sessionId,
        artefactKind: 'cue_sheet',
        artefactId: sceneId,
        provider: 'mock',
        model: MODEL,
        promptVersion: PROMPT_VERSION,
        units: 1,
        estimatedCost,
      });
    }

    const error = await captureFailure(() =>
      amendCost(db, {
        sessionId,
        artefactKind: 'cue_sheet',
        artefactId: sceneId,
        units: 2,
        estimatedCost: '0.000040',
      }),
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('amendCost');
    // Neither duplicate row changed: the guard runs before any update.
    const rows = (await rowsFor(sessionId)).filter((row) => row.artefactId === sceneId);
    expect(rows.map((row) => row.estimatedCost).sort()).toEqual(['0.000010', '0.000011']);
  });

  it('records one note row that joins to a real notes row', async () => {
    const sessionId = await aSession();
    const { lessonId } = await seedLessonChain(sessionId);
    const [note] = await db
      .insert(schema.notes)
      .values({
        lessonId,
        payload: { schemaVersion: 1, title: 'Why Earth has seasons' },
        renderedMarkdown: '# Why Earth has seasons',
        renderedFormat: 'markdown.v1',
      })
      .returning();
    if (note === undefined) throw new Error('insert into notes returned no row');

    await recordCost(db, {
      sessionId,
      artefactKind: 'note',
      artefactId: note.id,
      provider: 'acme-notes-llm',
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 1,
      estimatedCost: NON_ZERO_COST,
    });

    const rows = (await rowsFor(sessionId)).filter((row) => row.artefactKind === 'note');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: 'acme-notes-llm',
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 1,
      estimatedCost: NON_ZERO_COST,
      artefactId: note.id,
    });
    expect(rows[0]?.estimatedCost).toBe('0.250000');

    const joined = await db
      .select({ id: schema.notes.id })
      .from(schema.costEntries)
      .innerJoin(schema.notes, eq(schema.costEntries.artefactId, schema.notes.id))
      .where(eq(schema.costEntries.artefactKind, 'note'));
    expect(joined).toEqual([{ id: note.id }]);
  });
});

describe('addCostStrings', () => {
  it('sums two six-decimal strings in integer micro-dollars without float drift', () => {
    expect(addCostStrings('0.100000', '0.200000', 'test')).toBe('0.300000');
    expect(addCostStrings('0.000010', '0.000030', 'test')).toBe('0.000040');
    expect(addCostStrings('0.000009', '0.000001', 'test')).toBe('0.000010');
  });

  it('throws on a malformed cost string rather than entering NaN into a sum', () => {
    expect(() => addCostStrings('0.000010', 'free', 'scene brief 2')).toThrow(
      /scene brief 2: estimatedCost "free"/,
    );
  });
});

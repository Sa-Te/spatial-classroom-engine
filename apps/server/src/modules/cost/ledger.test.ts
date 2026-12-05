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
import { recordCost, type Provenance } from './ledger.js';

// Destructive user of `sce_test`, like schema/session/research/builder. One
// `recordCost` call is one row, and `builder.test.ts` counts those rows, so the
// two files must not run concurrently: `fileParallelism: false` in
// `apps/server/vitest.config.ts` serialises them, and this file's
// `prepareTestDatabase()` drops and re-migrates the schema before it asserts.

const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'build-v1';
const ZERO_COST = '0.000000';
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
      // Omitted by the caller, defaulted for P2's mock provider.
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

  it('declares one provenance shape: all four stage results are structurally identical', () => {
    // The four interfaces are declared independently, so only this assertion ties
    // them together; a field renamed in one module fails `pnpm typecheck` here.
    expectTypeOf<ResearchProvenance>().toEqualTypeOf<Provenance>();
    expectTypeOf<PlanProvenance>().toEqualTypeOf<Provenance>();
    expectTypeOf<ComposerProvenance>().toEqualTypeOf<Provenance>();
    expectTypeOf<DirectorProvenance>().toEqualTypeOf<Provenance>();
  });
});

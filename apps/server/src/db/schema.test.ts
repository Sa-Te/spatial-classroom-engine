import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import * as schema from './schema.js';
import { closeTestDatabase, prepareTestDatabase, readErrorField } from './test-database.js';

/** A fixed instant so the round-trip assertion does not depend on the clock. */
const RESEARCHED_AT = new Date('2026-12-02T09:00:00.000Z');
/** The retention deadline P2 writes; its window is P6's decision (OPEN-5). */
const EXPIRES_AT = new Date('2027-01-01T00:00:00.000Z');

const SESSION_VALUES = {
  audienceProfile: {
    ageBand: '16+',
    readingLevel: 'intro',
    priorKnowledge: 'none',
    pace: 'standard',
  },
  sensitivity: { flags: [] },
  state: 'grounding',
  budgetTokens: 60_000,
  expiresAt: EXPIRES_AT,
} as const;

/** `noUncheckedIndexedAccess` makes a returned row `T | undefined`; a silent skip is a defect. */
function required<T>(rows: readonly T[], table: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(`insert into ${table} returned no row`);
  }
  return row;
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

describe('P2 schema', () => {
  afterAll(async () => {
    await closeTestDatabase();
  });

  it('round-trips one row through all eight tables in foreign-key order', async () => {
    const { db } = await prepareTestDatabase();

    const session = required(
      await db.insert(schema.sessions).values(SESSION_VALUES).returning(),
      'sessions',
    );

    const topic = required(
      await db
        .insert(schema.topics)
        .values({
          sessionId: session.id,
          rawText: 'Why is it hotter in July?',
          normalisedIntent: 'explain seasonal temperature from sun angle',
          depth: 1,
        })
        .returning(),
      'topics',
    );

    const packet = required(
      await db
        .insert(schema.evidencePackets)
        .values({
          topicId: topic.id,
          schemaVersion: 1,
          researchedAt: RESEARCHED_AT,
          payload: {
            claims: [{ id: 'c1', websiteRefs: ['s1'] }],
            sources: [{ id: 's1', url: 'https://example.org/seasons' }],
          },
        })
        .returning(),
      'evidence_packets',
    );

    const lesson = required(
      await db
        .insert(schema.lessons)
        .values({
          sessionId: session.id,
          evidencePacketId: packet.id,
          plan: { title: 'Why July is hot', scenes: [{ index: 0 }] },
          status: 'ready',
          durationMs: 84_000,
          readyAt: RESEARCHED_AT,
          version: 1,
        })
        .returning(),
      'lessons',
    );

    const scene = required(
      await db
        .insert(schema.scenes)
        .values({
          lessonId: lesson.id,
          index: 0,
          idea: 'Sunlight lands steeper in July',
          cueSheet: { schemaVersion: 1, sceneId: 'july/s1', utterances: [], cues: [] },
          sceneSpec: { schemaVersion: 1, sceneId: 'july/s1', anchors: ['sun', 'earth'] },
        })
        .returning(),
      'scenes',
    );

    const utterance = required(
      await db
        .insert(schema.utterances)
        .values({
          sceneId: scene.id,
          text: 'Same sunlight, same amount.',
          voiceId: 'teacher.maya',
          utteranceKey: 'july/s1:u1',
          startMs: 0,
          durationMs: 780,
          wordTimings: [
            { word: 'Same', startMs: 0, endMs: 320 },
            { word: 'sunlight,', startMs: 320, endMs: 780 },
          ],
        })
        .returning(),
      'utterances',
    );

    const cost = required(
      await db
        .insert(schema.costEntries)
        .values({
          sessionId: session.id,
          provider: 'mock',
          model: 'mock-llm-v1',
          promptVersion: 'research.v1',
          artefactKind: 'evidence_packet',
          artefactId: packet.id,
          units: 1_250,
          estimatedCost: '0.000000',
        })
        .returning(),
      'cost_entries',
    );

    const event = required(
      await db
        .insert(schema.buildEvents)
        .values({
          sessionId: session.id,
          seq: 1,
          state: 'queued',
          payload: { message: 'Queued', percent: 0 },
        })
        .returning(),
      'build_events',
    );

    const [sessionRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, session.id));
    expect(sessionRow?.state).toBe('grounding');
    // P2 writes the retention deadline; nothing reads it until P6 answers OPEN-5.
    expect(sessionRow?.expiresAt?.toISOString()).toBe(EXPIRES_AT.toISOString());

    const [topicRow] = await db.select().from(schema.topics).where(eq(schema.topics.id, topic.id));
    expect(topicRow?.rawText).toBe('Why is it hotter in July?');

    const [packetRow] = await db
      .select()
      .from(schema.evidencePackets)
      .where(eq(schema.evidencePackets.id, packet.id));
    expect(packetRow?.payload).toEqual({
      claims: [{ id: 'c1', websiteRefs: ['s1'] }],
      sources: [{ id: 's1', url: 'https://example.org/seasons' }],
    });
    expect(packetRow?.researchedAt.toISOString()).toBe(RESEARCHED_AT.toISOString());

    const [lessonRow] = await db
      .select()
      .from(schema.lessons)
      .where(eq(schema.lessons.id, lesson.id));
    expect(lessonRow?.version).toBe(1);
    // Default from the frozen decision `P2-schema-gaps`, applied by the database.
    expect(lessonRow?.schemaVersion).toBe(1);
    // Null until validating passes; this row stands in for a finished build.
    expect(lessonRow?.readyAt?.toISOString()).toBe(RESEARCHED_AT.toISOString());

    const [sceneRow] = await db.select().from(schema.scenes).where(eq(schema.scenes.id, scene.id));
    expect(sceneRow?.idea).toBe('Sunlight lands steeper in July');
    expect(sceneRow?.schemaVersion).toBe(1);

    const [utteranceRow] = await db
      .select()
      .from(schema.utterances)
      .where(eq(schema.utterances.id, utterance.id));
    expect(utteranceRow?.wordTimings).toEqual([
      { word: 'Same', startMs: 0, endMs: 320 },
      { word: 'sunlight,', startMs: 320, endMs: 780 },
    ]);
    // The director's measurement is persisted alongside the words (0002).
    expect(utteranceRow?.startMs).toBe(0);
    expect(utteranceRow?.durationMs).toBe(780);

    const [costRow] = await db
      .select()
      .from(schema.costEntries)
      .where(eq(schema.costEntries.id, cost.id));
    expect(costRow?.estimatedCost).toBe('0.000000');
    // Provenance is checkable by a join, not by reading a log line (§13.1).
    expect({ kind: costRow?.artefactKind, id: costRow?.artefactId }).toEqual({
      kind: 'evidence_packet',
      id: packet.id,
    });

    const [eventRow] = await db
      .select()
      .from(schema.buildEvents)
      .where(eq(schema.buildEvents.id, event.id));
    expect(eventRow?.state).toBe('queued');

    // Deleting the session must take the whole session-owned chain with it.
    await db.delete(schema.sessions).where(eq(schema.sessions.id, session.id));

    const orphans = await db
      .select()
      .from(schema.utterances)
      .where(eq(schema.utterances.id, utterance.id));
    expect(orphans).toHaveLength(0);
    const survivingEvents = await db
      .select()
      .from(schema.buildEvents)
      .where(eq(schema.buildEvents.id, event.id));
    expect(survivingEvents).toHaveLength(0);
  });

  it('refuses a second lessons row with the same (session_id, version)', async () => {
    const { db } = await prepareTestDatabase();

    const session = required(
      await db.insert(schema.sessions).values(SESSION_VALUES).returning(),
      'sessions',
    );
    const topic = required(
      await db
        .insert(schema.topics)
        .values({
          sessionId: session.id,
          rawText: 'Why is it colder at the poles?',
          normalisedIntent: 'explain insolation angle',
          depth: 1,
        })
        .returning(),
      'topics',
    );
    const packet = required(
      await db
        .insert(schema.evidencePackets)
        .values({
          topicId: topic.id,
          schemaVersion: 1,
          researchedAt: RESEARCHED_AT,
          payload: { claims: [], sources: [] },
        })
        .returning(),
      'evidence_packets',
    );

    const lessonValues = {
      sessionId: session.id,
      evidencePacketId: packet.id,
      plan: { title: 'Poles are colder', scenes: [] },
      status: 'ready',
      durationMs: 60_000,
      version: 1,
    };

    await db.insert(schema.lessons).values(lessonValues);

    const failure = await captureFailure(() => db.insert(schema.lessons).values(lessonValues));

    expect(failure).not.toBeNull();
    expect({
      code: readErrorField(failure, 'code'),
      constraint: readErrorField(failure, 'constraint'),
    }).toEqual({ code: '23505', constraint: 'lessons_session_id_version_unique' });
  });

  it('refuses a build_events state outside the eight pipeline states', async () => {
    const { db } = await prepareTestDatabase();

    const session = required(
      await db.insert(schema.sessions).values(SESSION_VALUES).returning(),
      'sessions',
    );

    // 'exploded' is deliberately close to 'failed': the check must be the closed
    // set of eight, not "any of the plausible words".
    const failure = await captureFailure(() =>
      db.insert(schema.buildEvents).values({
        sessionId: session.id,
        seq: 1,
        state: 'exploded',
        payload: { message: 'exploded' },
      }),
    );

    expect(failure).not.toBeNull();
    expect({
      code: readErrorField(failure, 'code'),
      constraint: readErrorField(failure, 'constraint'),
    }).toEqual({ code: '23514', constraint: 'build_events_state_check' });
  });

  it('refuses a second build_events row with the same (session_id, seq)', async () => {
    const { db } = await prepareTestDatabase();

    const session = required(
      await db.insert(schema.sessions).values(SESSION_VALUES).returning(),
      'sessions',
    );

    const eventValues = {
      sessionId: session.id,
      seq: 1,
      state: 'queued',
      payload: { message: 'Queued', percent: 0 },
    };

    await db.insert(schema.buildEvents).values(eventValues);

    const failure = await captureFailure(() => db.insert(schema.buildEvents).values(eventValues));

    expect(failure).not.toBeNull();
    expect({
      code: readErrorField(failure, 'code'),
      constraint: readErrorField(failure, 'constraint'),
    }).toEqual({ code: '23505', constraint: 'build_events_session_id_seq_unique' });
  });
});

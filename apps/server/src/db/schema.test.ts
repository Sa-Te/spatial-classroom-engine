import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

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

type TestDb = Awaited<ReturnType<typeof prepareTestDatabase>>['db'];

/** Seeds the prerequisite session → topic → packet → lesson chain for one P4 test. */
async function seedLesson(db: TestDb) {
  const session = required(
    await db.insert(schema.sessions).values(SESSION_VALUES).returning(),
    'sessions',
  );
  const topic = required(
    await db
      .insert(schema.topics)
      .values({
        sessionId: session.id,
        rawText: 'Why does the Moon have phases?',
        normalisedIntent: 'explain lunar phases from sun-earth-moon geometry',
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
        payload: { claims: [{ id: 'c1' }], sources: [{ id: 's1' }] },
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
        plan: { title: 'Lunar phases', scenes: [{ index: 0 }] },
        status: 'ready',
        durationMs: 84_000,
        readyAt: RESEARCHED_AT,
        version: 1,
      })
      .returning(),
    'lessons',
  );
  return { session, lesson };
}

/**
 * Asserts the Postgres verdict by walking the Drizzle cause chain
 * (`docs/GOTCHAS.md` §4.4): the SQLSTATE alone cannot name the constraint.
 */
async function expectConstraintFailure(
  run: () => Promise<unknown>,
  expected: { code: string; constraint: string },
): Promise<void> {
  const failure = await captureFailure(run);
  expect(failure).not.toBeNull();
  expect({
    code: readErrorField(failure, 'code'),
    constraint: readErrorField(failure, 'constraint'),
  }).toEqual(expected);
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
    // T74 writes expires_at as created_at + 30 days and the retention predicate reads it (§13.1).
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

describe('P4 schema (migration 0005)', () => {
  afterAll(async () => {
    await closeTestDatabase();
  });

  it('round-trips one row through all five P4 tables and cascades on session delete', async () => {
    const { db } = await prepareTestDatabase();
    const { session, lesson } = await seedLesson(db);

    const teacher = required(
      await db
        .insert(schema.teachers)
        .values({
          id: 'teacher.sample',
          displayName: 'Maya',
          archetype: 'socratic_explainer',
          voiceId: 'logical.teacher.maya',
          registerByAge: { '16+': 'Warm Socratic explainer.' },
          style: 'warm',
          avatarRef: 'avatar://teacher/maya',
        })
        .returning(),
      'teachers',
    );

    const note = required(
      await db
        .insert(schema.notes)
        .values({
          lessonId: lesson.id,
          payload: { schemaVersion: 1, title: 'Lunar phases' },
          renderedMarkdown: '# Lunar phases',
          renderedFormat: 'markdown.v1',
        })
        .returning(),
      'notes',
    );

    const tutorAnswer = required(
      await db
        .insert(schema.tutorAnswers)
        .values({
          sessionId: session.id,
          lessonId: lesson.id,
          answer: 'The Moon reflects sunlight.',
          resumeAtMs: 12_400,
          groundedClaimIds: ['c1'],
        })
        .returning(),
      'tutor_answers',
    );

    const moderationEvent = required(
      await db
        .insert(schema.moderationEvents)
        .values({
          sessionId: session.id,
          level: 'warned',
          signal: { kind: 'profanity', severity: 'low', detectorVersion: 'v1' },
          action: 'warn',
          reversible: true,
        })
        .returning(),
      'moderation_events',
    );

    const consent = required(
      await db
        .insert(schema.consents)
        .values({
          subjectId: session.id,
          purpose: 'age_gate',
          version: '1',
          grantedAt: RESEARCHED_AT,
        })
        .returning(),
      'consents',
    );

    const [teacherRow] = await db
      .select()
      .from(schema.teachers)
      .where(eq(schema.teachers.id, teacher.id));
    expect({
      id: teacherRow?.id,
      displayName: teacherRow?.displayName,
      voiceId: teacherRow?.voiceId,
      registerByAge: teacherRow?.registerByAge,
    }).toEqual({
      id: 'teacher.sample',
      displayName: 'Maya',
      voiceId: 'logical.teacher.maya',
      registerByAge: { '16+': 'Warm Socratic explainer.' },
    });

    const [noteRow] = await db.select().from(schema.notes).where(eq(schema.notes.id, note.id));
    expect({
      payload: noteRow?.payload,
      renderedMarkdown: noteRow?.renderedMarkdown,
      renderedFormat: noteRow?.renderedFormat,
    }).toEqual({
      payload: { schemaVersion: 1, title: 'Lunar phases' },
      renderedMarkdown: '# Lunar phases',
      renderedFormat: 'markdown.v1',
    });

    const [tutorRow] = await db
      .select()
      .from(schema.tutorAnswers)
      .where(eq(schema.tutorAnswers.id, tutorAnswer.id));
    expect({
      answer: tutorRow?.answer,
      resumeAtMs: tutorRow?.resumeAtMs,
      groundedClaimIds: tutorRow?.groundedClaimIds,
    }).toEqual({
      answer: 'The Moon reflects sunlight.',
      resumeAtMs: 12_400,
      groundedClaimIds: ['c1'],
    });

    const [moderationRow] = await db
      .select()
      .from(schema.moderationEvents)
      .where(eq(schema.moderationEvents.id, moderationEvent.id));
    expect({
      level: moderationRow?.level,
      signal: moderationRow?.signal,
      action: moderationRow?.action,
      reversible: moderationRow?.reversible,
    }).toEqual({
      level: 'warned',
      signal: { kind: 'profanity', severity: 'low', detectorVersion: 'v1' },
      action: 'warn',
      reversible: true,
    });

    const [consentRow] = await db
      .select()
      .from(schema.consents)
      .where(eq(schema.consents.id, consent.id));
    expect({
      subjectId: consentRow?.subjectId,
      purpose: consentRow?.purpose,
      version: consentRow?.version,
      grantedAt: consentRow?.grantedAt.toISOString(),
      withdrawnAt: consentRow?.withdrawnAt,
    }).toEqual({
      subjectId: session.id,
      purpose: 'age_gate',
      version: '1',
      grantedAt: RESEARCHED_AT.toISOString(),
      withdrawnAt: null,
    });

    // One delete removes the session-owned rows and the lessons row, which
    // cascades to its notes: every one of the five new FKs is on delete cascade.
    await db.delete(schema.sessions).where(eq(schema.sessions.id, session.id));

    const survivingTutorAnswers = await db
      .select()
      .from(schema.tutorAnswers)
      .where(eq(schema.tutorAnswers.id, tutorAnswer.id));
    expect(survivingTutorAnswers).toHaveLength(0);
    const survivingModeration = await db
      .select()
      .from(schema.moderationEvents)
      .where(eq(schema.moderationEvents.id, moderationEvent.id));
    expect(survivingModeration).toHaveLength(0);
    const survivingConsents = await db
      .select()
      .from(schema.consents)
      .where(eq(schema.consents.id, consent.id));
    expect(survivingConsents).toHaveLength(0);
    const survivingNotes = await db.select().from(schema.notes).where(eq(schema.notes.id, note.id));
    expect(survivingNotes).toHaveLength(0);
    // A teacher is reference data, not session-owned; it must survive the delete.
    const [survivingTeacher] = await db
      .select()
      .from(schema.teachers)
      .where(eq(schema.teachers.id, teacher.id));
    expect(survivingTeacher?.displayName).toBe('Maya');
  });

  it('declares on delete cascade on every P4 foreign key', async () => {
    const { pool } = await prepareTestDatabase();
    const { rows } = await pool.query<{ conname: string; confdeltype: string }>(
      `select c.conname, c.confdeltype
         from pg_constraint c
         join pg_class t on t.oid = c.conrelid
         join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname in ('notes', 'tutor_answers', 'moderation_events', 'consents')
          and c.contype = 'f'
        order by c.conname`,
    );

    // 'c' is Postgres' cascade action; every FK is explicitly named as well.
    expect(rows).toEqual([
      { conname: 'consents_subject_id_sessions_id_fk', confdeltype: 'c' },
      { conname: 'moderation_events_session_id_sessions_id_fk', confdeltype: 'c' },
      { conname: 'notes_lesson_id_lessons_id_fk', confdeltype: 'c' },
      { conname: 'tutor_answers_lesson_id_lessons_id_fk', confdeltype: 'c' },
      { conname: 'tutor_answers_session_id_sessions_id_fk', confdeltype: 'c' },
    ]);
  });

  it('refuses a tutor_answers row with resume_at_ms below zero', async () => {
    const { db } = await prepareTestDatabase();
    const { session, lesson } = await seedLesson(db);

    await expectConstraintFailure(
      () =>
        db.insert(schema.tutorAnswers).values({
          sessionId: session.id,
          lessonId: lesson.id,
          answer: 'Negative resume.',
          resumeAtMs: -1,
          groundedClaimIds: ['c1'],
        }),
      { code: '23514', constraint: 'tutor_answers_resume_at_ms_check' },
    );
  });

  it('refuses a moderation_events level of removed', async () => {
    const { db } = await prepareTestDatabase();
    const { session } = await seedLesson(db);

    await expectConstraintFailure(
      () =>
        db.insert(schema.moderationEvents).values({
          sessionId: session.id,
          level: 'removed',
          signal: { kind: 'harassment', severity: 'high', detectorVersion: 'v1' },
          action: 'pause',
          reversible: true,
        }),
      { code: '23514', constraint: 'moderation_events_level_check' },
    );
  });

  it('refuses a moderation_events action of remove', async () => {
    const { db } = await prepareTestDatabase();
    const { session } = await seedLesson(db);

    await expectConstraintFailure(
      () =>
        db.insert(schema.moderationEvents).values({
          sessionId: session.id,
          level: 'paused',
          signal: { kind: 'harassment', severity: 'high', detectorVersion: 'v1' },
          action: 'remove',
          reversible: true,
        }),
      { code: '23514', constraint: 'moderation_events_action_check' },
    );
  });

  it('refuses a moderation_events row with reversible false', async () => {
    const { db } = await prepareTestDatabase();
    const { session } = await seedLesson(db);

    await expectConstraintFailure(
      () =>
        db.insert(schema.moderationEvents).values({
          sessionId: session.id,
          level: 'warned',
          signal: { kind: 'off_topic', severity: 'low', detectorVersion: 'v1' },
          action: 'warn',
          reversible: false,
        }),
      { code: '23514', constraint: 'moderation_events_reversible_check' },
    );
  });

  it('refuses a consents row with purpose marketing', async () => {
    const { db } = await prepareTestDatabase();
    const { session } = await seedLesson(db);

    await expectConstraintFailure(
      () =>
        db.insert(schema.consents).values({
          subjectId: session.id,
          purpose: 'marketing',
          version: '1',
          grantedAt: RESEARCHED_AT,
        }),
      { code: '23514', constraint: 'consents_purpose_check' },
    );
  });

  it('refuses orphan P4 child rows and names each foreign-key constraint', async () => {
    const { db } = await prepareTestDatabase();
    const { session, lesson } = await seedLesson(db);
    const missingId = randomUUID();

    await expectConstraintFailure(
      () =>
        db.insert(schema.notes).values({
          lessonId: missingId,
          payload: { schemaVersion: 1 },
          renderedMarkdown: '# Orphan',
          renderedFormat: 'markdown.v1',
        }),
      { code: '23503', constraint: 'notes_lesson_id_lessons_id_fk' },
    );

    await expectConstraintFailure(
      () =>
        db.insert(schema.tutorAnswers).values({
          sessionId: missingId,
          lessonId: lesson.id,
          answer: 'Orphan session.',
          resumeAtMs: 0,
          groundedClaimIds: ['c1'],
        }),
      { code: '23503', constraint: 'tutor_answers_session_id_sessions_id_fk' },
    );

    await expectConstraintFailure(
      () =>
        db.insert(schema.tutorAnswers).values({
          sessionId: session.id,
          lessonId: missingId,
          answer: 'Orphan lesson.',
          resumeAtMs: 0,
          groundedClaimIds: ['c1'],
        }),
      { code: '23503', constraint: 'tutor_answers_lesson_id_lessons_id_fk' },
    );

    await expectConstraintFailure(
      () =>
        db.insert(schema.moderationEvents).values({
          sessionId: missingId,
          level: 'clear',
          signal: { kind: 'off_topic', severity: 'low', detectorVersion: 'v1' },
          action: 'none',
          reversible: true,
        }),
      { code: '23503', constraint: 'moderation_events_session_id_sessions_id_fk' },
    );

    await expectConstraintFailure(
      () =>
        db.insert(schema.consents).values({
          subjectId: missingId,
          purpose: 'age_gate',
          version: '1',
          grantedAt: RESEARCHED_AT,
        }),
      { code: '23503', constraint: 'consents_subject_id_sessions_id_fk' },
    );
  });

  it('stores no learner question text column on tutor_answers', async () => {
    const { pool } = await prepareTestDatabase();
    const { rows } = await pool.query<{ column_name: string }>(
      `select column_name
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'tutor_answers'
        order by column_name`,
    );

    // The learner's question text is deliberately not persisted (P4-tables).
    expect(rows.map((row) => row.column_name)).toEqual([
      'answer',
      'created_at',
      'grounded_claim_ids',
      'id',
      'lesson_id',
      'resume_at_ms',
      'session_id',
    ]);
  });
});

describe('sessions.teacher_id (migration 0007)', () => {
  afterAll(async () => {
    await closeTestDatabase();
  });

  it('defaults teacher_id to teacher.maya and references teachers(id)', async () => {
    const { db, pool } = await prepareTestDatabase();

    // SESSION_VALUES deliberately omits teacherId: the database default fills it.
    const session = required(
      await db.insert(schema.sessions).values(SESSION_VALUES).returning(),
      'sessions',
    );
    const [row] = await db.select().from(schema.sessions).where(eq(schema.sessions.id, session.id));
    expect(row?.teacherId).toBe('teacher.maya');

    const { rows } = await pool.query<{ conname: string; definition: string }>(
      `select c.conname, pg_get_constraintdef(c.oid) as definition
         from pg_constraint c
         join pg_class t on t.oid = c.conrelid
         join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'sessions'
          and c.contype = 'f'
        order by c.conname`,
    );
    expect(rows).toEqual([
      {
        conname: 'sessions_teacher_id_teachers_id_fk',
        definition: 'FOREIGN KEY (teacher_id) REFERENCES teachers(id)',
      },
    ]);

    await expectConstraintFailure(
      () =>
        db.insert(schema.sessions).values({
          ...SESSION_VALUES,
          teacherId: 'teacher.unknown',
        }),
      { code: '23503', constraint: 'sessions_teacher_id_teachers_id_fk' },
    );
  });

  it('applies migrations 0000 through 0007 from scratch with the journal in public', async () => {
    const { pool } = await prepareTestDatabase();

    const journal = JSON.parse(
      readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: Array<{ tag: string }> };
    const tags = journal.entries.map((entry) => entry.tag);
    expect(tags).toHaveLength(8);
    expect(tags[0]).toMatch(/^0000_/);
    expect(tags[7]).toMatch(/^0007_/);

    const { rows } = await pool.query<{ count: number }>(
      'select count(*)::int as count from public.__drizzle_migrations',
    );
    expect(rows[0]?.count).toBe(tags.length);
  });
});

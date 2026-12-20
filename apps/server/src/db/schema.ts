import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const appMeta = pgTable('app_meta', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  value: text('value').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// Declared before `sessions` because `sessions.teacher_id` references `teachers.id`.
// Logical id such as `teacher.maya`, not a uuid; personas are named reference
// rows (P4-personas). Created by migration 0005, seeded by T44's 0006.
export const teachers = pgTable('teachers', {
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull(),
  archetype: text('archetype').notNull(),
  voiceId: text('voice_id').notNull(),
  registerByAge: jsonb('register_by_age').notNull(),
  style: text('style').notNull(),
  avatarRef: text('avatar_ref').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  audienceProfile: jsonb('audience_profile').notNull(),
  sensitivity: jsonb('sensitivity').notNull(),
  state: text('state').notNull(),
  budgetTokens: integer('budget_tokens').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Written at creation as created_at + 30 days by T74 and read by the retention
  // predicate (isLiveSession, §13.1). Null means no expiry for legacy rows.
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  // Chosen persona (P4-teacher-id): migration 0007 adds the additive default.
  teacherId: text('teacher_id')
    .notNull()
    .default('teacher.maya')
    .references(() => teachers.id),
});

export const topics = pgTable('topics', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  rawText: text('raw_text').notNull(),
  normalisedIntent: text('normalised_intent').notNull(),
  depth: integer('depth').notNull(),
});

export const evidencePackets = pgTable('evidence_packets', {
  id: uuid('id').primaryKey().defaultRandom(),
  topicId: uuid('topic_id')
    .notNull()
    .references(() => topics.id, { onDelete: 'cascade' }),
  schemaVersion: integer('schema_version').notNull(),
  researchedAt: timestamp('researched_at', { withTimezone: true }).notNull(),
  payload: jsonb('payload').notNull(),
});

export const lessons = pgTable(
  'lessons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    evidencePacketId: uuid('evidence_packet_id')
      .notNull()
      .references(() => evidencePackets.id, { onDelete: 'cascade' }),
    plan: jsonb('plan').notNull(),
    status: text('status').notNull(),
    durationMs: integer('duration_ms').notNull(),
    // Null until validating passes. A build that fails at any stage leaves this
    // null, so the future GET route cannot serve a half-built lesson.
    readyAt: timestamp('ready_at', { withTimezone: true }),
    version: integer('version').notNull(),
    schemaVersion: integer('schema_version').notNull().default(1),
  },
  // A rebuild inserts version = max(version) + 1; a shipped row is never mutated,
  // so this is what keeps a built lesson reproducible (`P2-versioning`).
  (table) => [unique('lessons_session_id_version_unique').on(table.sessionId, table.version)],
);

export const scenes = pgTable('scenes', {
  id: uuid('id').primaryKey().defaultRandom(),
  lessonId: uuid('lesson_id')
    .notNull()
    .references(() => lessons.id, { onDelete: 'cascade' }),
  index: integer('index').notNull(),
  idea: text('idea').notNull(),
  // Nullable: composing persists the spec before directing produces the sheet,
  // so a row exists with no cue sheet for as long as the direct stage is running.
  cueSheet: jsonb('cue_sheet'),
  sceneSpec: jsonb('scene_spec').notNull(),
  schemaVersion: integer('schema_version').notNull().default(1),
});

export const utterances = pgTable('utterances', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id')
    .notNull()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  voiceId: text('voice_id').notNull(),
  // The director's deterministic utterance id (`${sceneId}:u1`). A stored cue
  // sheet's `at.utteranceId` resolves to this, not to the row uuid (0004, §13).
  utteranceKey: text('utterance_key').notNull(),
  // Measured by the director's one TTS call; a spoken utterance always has both.
  startMs: integer('start_ms').notNull(),
  durationMs: integer('duration_ms').notNull(),
  // Nullable on purpose: null means the engine returned no word boundaries and
  // the resolver takes its proportional fallback (§10.3). No audio column: P2
  // consumes no audio (`P2-utterance`).
  wordTimings: jsonb('word_timings'),
});

export const costEntries = pgTable('cost_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  promptVersion: text('prompt_version').notNull(),
  // artefact_id is deliberately not a foreign key: one ledger serves several
  // artefact tables, so the pair is a provenance tag, not a referential claim.
  artefactKind: text('artefact_kind').notNull(),
  artefactId: uuid('artefact_id').notNull(),
  units: integer('units').notNull(),
  // numeric, not a float: currency compared by a budget stop must not drift.
  estimatedCost: numeric('estimated_cost', { precision: 12, scale: 6 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const buildEvents = pgTable(
  'build_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    state: text('state').notNull(),
    payload: jsonb('payload').notNull(),
    // The SSE view's `createdAt`; the database fills it, so the builder's insert
    // is untouched (T25B amendment 1).
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // SSE replays a reconnect from these rows, so the sequence number is the
    // stream's identity and must be unique per session.
    unique('build_events_session_id_seq_unique').on(table.sessionId, table.seq),
    // The eight §15 pipeline states are enforced here rather than in a TypeScript
    // union: a replayed stream must never read a state the player cannot render.
    check(
      'build_events_state_check',
      sql`${table.state} in ('queued', 'researching', 'planning', 'composing', 'directing', 'validating', 'ready', 'failed')`,
    ),
  ],
);

// The remaining P4 tables (migration 0005, docs/TECHNICAL_DESIGN.md §13,
// P4-tables); `teachers` is above because `sessions` references it. Every
// foreign key and check carries an explicit name so a failure in a test or a
// log names the rule that fired. All foreign keys cascade from their parent.

export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lessonId: uuid('lesson_id').notNull(),
    // Structured NoteArtifact only; the derived Markdown lives in its own column
    // and is never trusted back from the payload (T40).
    payload: jsonb('payload').notNull(),
    renderedMarkdown: text('rendered_markdown').notNull(),
    renderedFormat: text('rendered_format').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'notes_lesson_id_lessons_id_fk',
      columns: [table.lessonId],
      foreignColumns: [lessons.id],
    }).onDelete('cascade'),
  ],
);

export const tutorAnswers = pgTable(
  'tutor_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id').notNull(),
    lessonId: uuid('lesson_id').notNull(),
    answer: text('answer').notNull(),
    // Milliseconds from lesson start; the resume directive must never be negative.
    resumeAtMs: integer('resume_at_ms').notNull(),
    groundedClaimIds: jsonb('grounded_claim_ids').notNull(),
    // Deliberately no question or learner-input column: question text is not
    // persisted (P4-tables, AGENTS.md §1.2 invariant 10).
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'tutor_answers_session_id_sessions_id_fk',
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'tutor_answers_lesson_id_lessons_id_fk',
      columns: [table.lessonId],
      foreignColumns: [lessons.id],
    }).onDelete('cascade'),
    check('tutor_answers_resume_at_ms_check', sql`${table.resumeAtMs} >= 0`),
  ],
);

export const moderationEvents = pgTable(
  'moderation_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id').notNull(),
    level: text('level').notNull(),
    signal: jsonb('signal').notNull(),
    action: text('action').notNull(),
    reversible: boolean('reversible').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'moderation_events_session_id_sessions_id_fk',
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete('cascade'),
    // The closed vocabularies are enforced in the database, not only in the
    // contracts: `remove` and `removed` cannot be stored even if the ladder is
    // wrong (P4-dod-6, AGENTS.md §1.2 invariant 11).
    check(
      'moderation_events_level_check',
      sql`${table.level} in ('clear', 'warned', 'muted', 'paused')`,
    ),
    check(
      'moderation_events_action_check',
      sql`${table.action} in ('none', 'warn', 'mute', 'pause')`,
    ),
    check('moderation_events_reversible_check', sql`${table.reversible} = true`),
  ],
);

export const consents = pgTable(
  'consents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectId: uuid('subject_id').notNull(),
    purpose: text('purpose').notNull(),
    version: text('version').notNull(),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull(),
    // Withdrawal is out of V1: there is no user-facing withdrawal flow
    // (P6-retention-absent, docs/ROADMAP.md); retention is resolved (30-day
    // window, §13.1, T74). The column exists so a future flow needs no migration.
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'consents_subject_id_sessions_id_fk',
      columns: [table.subjectId],
      foreignColumns: [sessions.id],
    }).onDelete('cascade'),
    check('consents_purpose_check', sql`${table.purpose} = 'age_gate'`),
  ],
);

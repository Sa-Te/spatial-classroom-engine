import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { SessionViewSchema, type AudienceProfile, type SessionView } from '@sce/contracts';

import { expiresAtFor, isLiveSession } from '../../db/retention.js';
import * as schema from '../../db/schema.js';

type Database = NodePgDatabase<typeof schema>;

/**
 * T20 has no budget input; `sessions.budget_tokens` is `not null`, so the route
 * writes the documented placeholder. OPEN-13/P6 owns the real budget (`§13`).
 */
const DEFAULT_SESSION_BUDGET_TOKENS = 60_000;

/** A session exists before any pipeline stage, so it starts at §15's first state. */
const INITIAL_SESSION_STATE = 'queued';

/** P4-teacher-id: the default persona when the request omits `teacherId`. */
export const DEFAULT_TEACHER_ID = 'teacher.maya';

export interface CreateSessionInput {
  topic: string;
  audience: AudienceProfile;
  teacherId?: string;
}

export interface CreateSessionDeps {
  /** Injected clock, so a test pins `granted_at` to the millisecond. */
  readonly now?: () => Date;
}

/**
 * Writes `sessions`, `topics` and the age-gate `consents` row in one
 * transaction: a session with no topic or no consent is readable corruption,
 * and migrations 0005/0007 keep `consents.subject_id` and `sessions.teacher_id`
 * referential. The four no-input columns carry documented placeholders (§13).
 */
export async function createSession(
  db: Database,
  input: CreateSessionInput,
  deps: CreateSessionDeps = {},
): Promise<SessionView> {
  const clock = deps.now ?? (() => new Date());
  // One clock reading for created_at, expires_at and granted_at: a session born
  // with a past clock is born expired (P6-retention-clock).
  const createdAt = clock();

  return db.transaction(async (tx) => {
    const [sessionRow] = await tx
      .insert(schema.sessions)
      .values({
        audienceProfile: input.audience,
        // Placeholder: moderation / OPEN-13 (P6) writes the real flags.
        sensitivity: { flags: [] },
        state: INITIAL_SESSION_STATE,
        budgetTokens: DEFAULT_SESSION_BUDGET_TOKENS,
        createdAt,
        expiresAt: expiresAtFor(createdAt),
        teacherId: input.teacherId ?? DEFAULT_TEACHER_ID,
      })
      .returning();

    if (sessionRow === undefined) {
      throw new Error('insert into sessions returned no row');
    }

    const [topicRow] = await tx
      .insert(schema.topics)
      .values({
        sessionId: sessionRow.id,
        rawText: input.topic,
        // Placeholder: the research/normaliser task owns the normalised intent.
        normalisedIntent: input.topic,
        // Placeholder: the research task owns the course-split depth.
        depth: 1,
      })
      .returning();

    if (topicRow === undefined) {
      throw new Error('insert into topics returned no row');
    }

    const [consentRow] = await tx
      .insert(schema.consents)
      .values({
        subjectId: sessionRow.id,
        // The DB check constrains purpose to this same literal (0005).
        purpose: 'age_gate',
        version: '1',
        grantedAt: createdAt,
        withdrawnAt: null,
      })
      .returning();

    if (consentRow === undefined) {
      throw new Error('insert into consents returned no row');
    }

    return toView(sessionRow, topicRow.rawText);
  });
}

/** True when `teacherId` names a seeded persona (P4-teacher-id). */
export async function teacherExists(db: Database, teacherId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.teachers.id })
    .from(schema.teachers)
    .where(eq(schema.teachers.id, teacherId))
    .limit(1);
  return row !== undefined;
}

/**
 * Null, not a throw: a miss is the caller's 404, not a server fault. An expired
 * session is null too — expiry is indistinguishable from absence (P6-retention-absent).
 */
export async function getSession(db: Database, id: string): Promise<SessionView | null> {
  const [row] = await db
    .select({ session: schema.sessions, topic: schema.topics })
    .from(schema.sessions)
    .innerJoin(schema.topics, eq(schema.topics.sessionId, schema.sessions.id))
    .where(and(eq(schema.sessions.id, id), isLiveSession()));

  if (row === undefined) {
    return null;
  }

  return toView(row.session, row.topic.rawText);
}

/**
 * Parses rather than casts: `audience_profile` is jsonb and therefore `unknown`
 * until the contract agrees it is an `AudienceProfile`. A corrupt row fails
 * loudly here, at the read boundary, instead of reaching a client unchecked.
 */
function toView(session: typeof schema.sessions.$inferSelect, topic: string): SessionView {
  return SessionViewSchema.parse({
    id: session.id,
    topic,
    audience: session.audienceProfile,
    state: session.state,
    createdAt: session.createdAt.toISOString(),
    expiresAt: session.expiresAt?.toISOString() ?? null,
  });
}

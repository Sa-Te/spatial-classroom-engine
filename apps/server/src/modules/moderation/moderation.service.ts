import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import {
  ModerationDecisionSchema,
  ModerationLevelSchema,
  ModerationSignalSchema,
  type ModerationDecision,
  type ModerationLevel,
  type ModerationSignal,
} from '@sce/contracts';

import * as schema from '../../db/schema.js';
import { decide } from './ladder.js';

type Database = NodePgDatabase<typeof schema>;

/** P4-mod-previous: the order is the contract's own closed level enum. */
const LEVEL_ORDER = ModerationLevelSchema.options;
const CLEAR_LEVEL: ModerationLevel = 'clear';

/**
 * P4-mod-sensitivity: flags count only when the stored jsonb is an object whose
 * `flags` is an array of strings; anything else is an empty set.
 */
function sensitivityFlags(sensitivity: unknown): readonly string[] {
  if (typeof sensitivity !== 'object' || sensitivity === null || Array.isArray(sensitivity)) {
    return [];
  }
  const flags = (sensitivity as { flags?: unknown }).flags;
  return Array.isArray(flags) && flags.every((flag): flag is string => typeof flag === 'string')
    ? flags
    : [];
}

/** Highest-ranked stored level, never the newest row by timestamp. */
async function previousLevel(db: Database, sessionId: string): Promise<ModerationLevel> {
  const rows = await db
    .select({ level: schema.moderationEvents.level })
    .from(schema.moderationEvents)
    .where(eq(schema.moderationEvents.sessionId, sessionId));

  let highest = CLEAR_LEVEL;
  for (const row of rows) {
    const parsed = ModerationLevelSchema.safeParse(row.level);
    if (parsed.success && LEVEL_ORDER.indexOf(parsed.data) > LEVEL_ORDER.indexOf(highest)) {
      highest = parsed.data;
    }
  }
  return highest;
}

/**
 * One signal (§13, §14): derive the previous level, read sensitivity tolerantly,
 * ask T50's `decide`, insert one moderation_events row and return the parsed
 * decision. No ledger row and no other table are written.
 */
export async function recordSignal(
  db: Database,
  sessionId: string,
  signal: ModerationSignal,
): Promise<ModerationDecision> {
  const parsedSignal = ModerationSignalSchema.parse(signal);
  const previous = await previousLevel(db, sessionId);

  const [sessionRow] = await db
    .select({ sensitivity: schema.sessions.sensitivity })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  if (sessionRow === undefined) {
    throw new Error(`session ${sessionId} has no row`);
  }

  const decision = decide(previous, parsedSignal, {
    flags: sensitivityFlags(sessionRow.sensitivity),
  });

  const [inserted] = await db
    .insert(schema.moderationEvents)
    .values({
      sessionId,
      level: decision.level,
      signal: parsedSignal,
      action: decision.action,
      reversible: true,
    })
    .returning({ id: schema.moderationEvents.id });
  if (inserted === undefined) {
    throw new Error('insert into moderation_events returned no row');
  }

  return ModerationDecisionSchema.parse(decision);
}

import { sql, type SQL } from 'drizzle-orm';

import * as schema from './schema.js';

/** OPEN-5 resolved: a session and every session-owned row live for 30 days. */
export const RETENTION_DAYS = 30;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const RETENTION_WINDOW_MS = RETENTION_DAYS * MILLISECONDS_PER_DAY;

/**
 * The expiry written at creation: `expires_at = created_at + 30 days`. The
 * caller passes its injected creation clock, so a session created with a past
 * clock is born expired. An invalid Date must never become an Invalid Date row.
 */
export function expiresAtFor(createdAt: Date): Date {
  if (Number.isNaN(createdAt.getTime())) {
    throw new RangeError('expiresAtFor requires a valid createdAt Date');
  }
  return new Date(createdAt.getTime() + RETENTION_WINDOW_MS);
}

/**
 * The live-session predicate used by every read path. The comparison is against
 * the database clock `now()`, not an injected JavaScript clock, and a null
 * `expires_at` (legacy rows, no backfill) means no expiry.
 */
export function isLiveSession(): SQL {
  return sql`(${schema.sessions.expiresAt} is null or ${schema.sessions.expiresAt} > now())`;
}

/**
 * The purge predicate. Only a non-null deadline at or before `now()` expires;
 * this is the one place outside the read paths that compares the column.
 */
export function isExpiredSession(): SQL {
  return sql`(${schema.sessions.expiresAt} is not null and ${schema.sessions.expiresAt} <= now())`;
}

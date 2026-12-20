import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { createDb } from './client.js';
import { isExpiredSession } from './retention.js';
import * as schema from './schema.js';

type Database = NodePgDatabase<typeof schema>;

/** Every session-owned table the cascade from `sessions` reaches. */
export const PURGE_TABLES = [
  'sessions',
  'topics',
  'evidence_packets',
  'lessons',
  'scenes',
  'utterances',
  'notes',
  'tutor_answers',
  'moderation_events',
  'cost_entries',
  'build_events',
  'consents',
] as const;

export type PurgeTable = (typeof PURGE_TABLES)[number];
export type PurgeCounts = Readonly<Record<PurgeTable, number>>;

export interface PurgeOptions {
  readonly dryRun?: boolean;
}

/**
 * One statement counts how many rows in every session-owned table belong to an
 * expired session. The expiry condition is retention.ts's predicate, so the
 * purge never hand-writes its own comparison and a null deadline never counts.
 */
function expiredCountsQuery(): SQL {
  const expired = isExpiredSession();
  return sql`
    select
      (select count(*)::int from sessions where ${expired}) as "sessions",
      (select count(*)::int from topics
        join sessions on sessions.id = topics.session_id where ${expired}) as "topics",
      (select count(*)::int from evidence_packets
        join topics on topics.id = evidence_packets.topic_id
        join sessions on sessions.id = topics.session_id where ${expired}) as "evidence_packets",
      (select count(*)::int from lessons
        join sessions on sessions.id = lessons.session_id where ${expired}) as "lessons",
      (select count(*)::int from scenes
        join lessons on lessons.id = scenes.lesson_id
        join sessions on sessions.id = lessons.session_id where ${expired}) as "scenes",
      (select count(*)::int from utterances
        join scenes on scenes.id = utterances.scene_id
        join lessons on lessons.id = scenes.lesson_id
        join sessions on sessions.id = lessons.session_id where ${expired}) as "utterances",
      (select count(*)::int from notes
        join lessons on lessons.id = notes.lesson_id
        join sessions on sessions.id = lessons.session_id where ${expired}) as "notes",
      (select count(*)::int from tutor_answers
        join sessions on sessions.id = tutor_answers.session_id where ${expired}) as "tutor_answers",
      (select count(*)::int from moderation_events
        join sessions on sessions.id = moderation_events.session_id where ${expired}) as "moderation_events",
      (select count(*)::int from cost_entries
        join sessions on sessions.id = cost_entries.session_id where ${expired}) as "cost_entries",
      (select count(*)::int from build_events
        join sessions on sessions.id = build_events.session_id where ${expired}) as "build_events",
      (select count(*)::int from consents
        join sessions on sessions.id = consents.subject_id where ${expired}) as "consents"
  `;
}

function readCounts(rows: readonly unknown[]): PurgeCounts {
  const raw = rows[0];
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('the purge count query returned no row');
  }
  const record = raw as Record<string, unknown>;
  const counts: Partial<Record<PurgeTable, number>> = {};
  for (const table of PURGE_TABLES) {
    const value = record[table];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(`the purge count query returned an invalid count for ${table}`);
    }
    counts[table] = value;
  }
  return counts as PurgeCounts;
}

/**
 * Deletes every expired session and relies on the existing foreign-key cascade
 * for its session-owned rows (`P6-purge-safety`). Null-expiry sessions, teachers
 * and app_meta are outside the delete. `dryRun` returns the same per-table
 * counts and deletes nothing; a second run reports zero counts.
 */
export async function purgeExpiredSessions(
  db: Database,
  options: PurgeOptions = {},
): Promise<PurgeCounts> {
  const dryRun = options.dryRun === true;
  return db.transaction(async (tx) => {
    const counted = await tx.execute(expiredCountsQuery());
    const counts = readCounts(counted.rows);
    if (!dryRun) {
      await tx.execute(sql`delete from ${schema.sessions} where ${isExpiredSession()}`);
    }
    return counts;
  });
}

const CLI_NAME = 'db:purge-expired';
const MISSING_DATABASE_URL_MESSAGE =
  'db:purge-expired requires DATABASE_URL; refusing to guess a target database (it never defaults to sce_dev).';

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * CLI entry: refuses to run without DATABASE_URL rather than defaulting to
 * sce_dev, prints the connected database name and the per-table counts, and
 * supports `--dry-run`. Exit codes: 0 success, 1 purge failure, 2 bad input.
 */
export async function runPurgeCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const args = argv.filter((arg) => arg !== '--');
  const unknown = args.filter((arg) => arg !== '--dry-run');
  if (unknown.length > 0) {
    process.stderr.write(
      `${CLI_NAME}: unknown argument(s) ${unknown.join(', ')}; only --dry-run is supported.\n`,
    );
    return 2;
  }
  const dryRun = args.includes('--dry-run');

  const databaseUrl = env['DATABASE_URL'];
  if (databaseUrl === undefined || databaseUrl.trim().length === 0) {
    process.stderr.write(`${MISSING_DATABASE_URL_MESSAGE}\n`);
    return 2;
  }

  let target: URL;
  try {
    target = new URL(databaseUrl);
  } catch {
    process.stderr.write(`${CLI_NAME}: DATABASE_URL is not a valid URL; refusing to run.\n`);
    return 2;
  }
  if (target.protocol !== 'postgres:' && target.protocol !== 'postgresql:') {
    process.stderr.write(`${CLI_NAME}: DATABASE_URL must be a postgres URL; refusing to run.\n`);
    return 2;
  }

  const host = `${target.hostname}:${target.port === '' ? '5432' : target.port}`;
  const { db, pool } = createDb(databaseUrl);
  try {
    const nameResult = await pool.query<{ name: string }>('select current_database() as name');
    const databaseName = nameResult.rows[0]?.name;
    if (typeof databaseName !== 'string' || databaseName.length === 0) {
      throw new Error('current_database() returned no name');
    }
    process.stdout.write(`Target database: ${databaseName} (${host})\n`);
    const counts = await purgeExpiredSessions(db, { dryRun });
    process.stdout.write(dryRun ? 'Dry run: nothing deleted.\n' : 'Purge complete.\n');
    for (const table of PURGE_TABLES) {
      process.stdout.write(`${table}: ${counts[table]}\n`);
    }
    return 0;
  } catch (error) {
    const code = errorCode(error);
    process.stderr.write(`${CLI_NAME}: purge failed${code === undefined ? '' : ` (${code})`}.\n`);
    return 1;
  } finally {
    await pool.end();
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url);
}

if (isDirectRun()) {
  process.exitCode = await runPurgeCli(process.argv.slice(2), process.env);
}

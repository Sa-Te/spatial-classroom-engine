import 'dotenv/config';

import { fileURLToPath } from 'node:url';

import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

import * as schema from './schema.js';

/**
 * These tests own `sce_test` and nothing else. A run may drop and recreate that
 * database's `public` schema; `sce_dev`, the docker volume, and the server the
 * test is aimed at are never reset (frozen decision `P2-db`, `AGENTS.md` §1.10).
 */
const TEST_DATABASE = 'sce_test';
const MAINTENANCE_DATABASE = 'postgres';
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Codes that mean "the server is not there", as opposed to "the SQL is wrong".
 * Only these become `DatabaseUnreachableError`; a broken migration stays its own
 * loud error so it is never mistaken for a stopped container.
 */
const CONNECTION_FAILURE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  '08000',
  '08001',
  '08006',
  '28P01',
  '28000',
  '3D000',
  '57P03',
]);

export class DatabaseUnreachableError extends Error {
  readonly code: string;

  constructor(target: string, cause: unknown) {
    const code = readErrorCode(cause) ?? 'NO_CODE';
    super(
      `Cannot reach the test database at ${target}: ${code}. Start it with \`pnpm db:up\`; a skipped database test is a failed one.`,
      { cause },
    );
    this.name = 'DatabaseUnreachableError';
    this.code = code;
  }
}

export interface TestDatabase {
  db: NodePgDatabase<typeof schema>;
  pool: Pool;
}

const FALLBACK_DATABASE_URL = 'postgres://sce:sce_dev_password@127.0.0.1:5432/sce_dev';

/**
 * `DATABASE_URL` with the host forced to 127.0.0.1 — never localhost
 * (`GOTCHAS.md` §2.2). Naming a database overrides the path; omitting one keeps
 * the database the server actually uses.
 */
function configuredDatabaseUrl(database?: string): string {
  const url = new URL(process.env['DATABASE_URL'] ?? FALLBACK_DATABASE_URL);
  url.hostname = '127.0.0.1';
  if (database !== undefined) {
    url.pathname = `/${database}`;
  }
  return url.toString();
}

let prepared: Promise<TestDatabase> | undefined;

/**
 * Creates `sce_test` if it is missing, resets its `public` schema, and applies
 * every migration from scratch. Memoised, so a file's tests share one migrated
 * database instead of racing to migrate it.
 */
export function prepareTestDatabase(): Promise<TestDatabase> {
  prepared ??= createMigratedDatabase();
  return prepared;
}

export async function closeTestDatabase(): Promise<void> {
  const current = prepared;
  prepared = undefined;
  if (!current) {
    return;
  }
  const settled = await current.catch(() => undefined);
  await settled?.pool.end();
}

/**
 * Opens a short-lived pool on the configured database and proves it answers.
 * Deliberately non-destructive: two test files running in parallel must not both
 * rebuild `sce_test`, so this never resets a schema. Connection failures become
 * `DatabaseUnreachableError`; a SQL error is rethrown unchanged, because that is
 * a defect in the query rather than a stopped server.
 */
export async function connectToConfiguredDatabase(): Promise<Pool> {
  const target = configuredDatabaseUrl();
  const pool = new Pool({ connectionString: target, connectionTimeoutMillis: 5_000 });
  pool.on('error', () => undefined);

  try {
    await pool.query('select 1');
    return pool;
  } catch (error) {
    await pool.end().catch(() => undefined);
    if (isConnectionFailure(error)) {
      throw new DatabaseUnreachableError(targetHost(target), error);
    }
    throw error;
  }
}

async function createMigratedDatabase(): Promise<TestDatabase> {
  const target = configuredDatabaseUrl(TEST_DATABASE);

  await ensureDatabaseExists(target);

  const pool = new Pool({ connectionString: target });
  // Idle-client failures surface on the pool; without a listener Node crashes the run.
  pool.on('error', () => undefined);

  try {
    await pool.query('drop schema if exists public cascade');
    await pool.query('create schema public');

    const db = drizzle(pool, { schema });
    await migrate(db, {
      migrationsFolder: MIGRATIONS_FOLDER,
      migrationsSchema: 'public',
      migrationsTable: '__drizzle_migrations',
    });

    return { db, pool };
  } catch (error) {
    await pool.end().catch(() => undefined);
    if (isConnectionFailure(error)) {
      throw new DatabaseUnreachableError(targetHost(target), error);
    }
    throw error;
  }
}

async function ensureDatabaseExists(target: string): Promise<void> {
  const admin = new Pool({
    connectionString: configuredDatabaseUrl(MAINTENANCE_DATABASE),
    connectionTimeoutMillis: 5_000,
  });
  admin.on('error', () => undefined);

  try {
    const existing = await admin.query('select 1 from pg_database where datname = $1', [
      TEST_DATABASE,
    ]);
    if (existing.rowCount === 0) {
      // A database name cannot be a bind parameter; TEST_DATABASE is a constant
      // in this file, never caller input.
      await admin.query(`create database ${TEST_DATABASE}`);
    }
  } catch (error) {
    if (readErrorCode(error) === '42P04') {
      return; // another worker created it first
    }
    if (isConnectionFailure(error)) {
      throw new DatabaseUnreachableError(targetHost(target), error);
    }
    throw error;
  } finally {
    await admin.end().catch(() => undefined);
  }
}

function targetHost(target: string): string {
  const url = new URL(target);
  return `${url.hostname}:${url.port}`;
}

function isConnectionFailure(error: unknown): boolean {
  const code = readErrorCode(error);
  return code !== undefined && CONNECTION_FAILURE_CODES.has(code);
}

/**
 * Drizzle wraps driver errors in `DrizzleQueryError`, so the Postgres `code`
 * and `constraint` live on the cause chain. Bounded, because a cyclic cause is
 * possible and an unbounded walk would hang the run.
 */
function readErrorCode(error: unknown): string | undefined {
  return readErrorField(error, 'code');
}

export function readErrorField(error: unknown, field: 'code' | 'constraint'): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    const record = current as Record<string, unknown>;
    const value = record[field];
    if (typeof value === 'string') {
      return value;
    }
    current = record['cause'];
  }
  return undefined;
}

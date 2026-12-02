import 'dotenv/config';

import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { pingDatabase } from './client.js';
import { connectToConfiguredDatabase } from './test-database.js';

describe('pingDatabase', () => {
  it('returns false against an unreachable database', async () => {
    const pool = new Pool({
      connectionString: 'postgres://nobody:nobody@127.0.0.1:1/nothing',
      connectionTimeoutMillis: 500,
    });

    try {
      await expect(pingDatabase(pool)).resolves.toBe(false);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  // Unconditional by `P2-db`: a database test that skips is a failed one. An
  // unreachable server throws DatabaseUnreachableError from the helper instead.
  it('returns true against the configured database', async () => {
    const pool = await connectToConfiguredDatabase();

    try {
      await expect(pingDatabase(pool)).resolves.toBe(true);
    } finally {
      await pool.end();
    }
  });
});

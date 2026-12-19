import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { createSession } from '../session/session.js';
import { checkSessionBudget, PER_SESSION_COST_CEILING_USD } from './budget.js';

// Every mock provider in this repo writes cost_entries.estimated_cost =
// '0.000000'. The non-zero rows seeded by SQL and the priced fake ledger below
// are fixtures: these tests prove the ceiling enforcement mechanism, not
// real-provider billing.
//
// Destructive user of sce_test: prepareTestDatabase() drops and re-migrates the
// schema. vitest.config.ts keeps fileParallelism: false so it cannot race the
// other destructive files.

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const BUDGET_MODULE = 'apps/server/src/modules/cost/budget.ts';
// Matches 0.75 plus the zero-padded forms a six-decimal numeric text produces
// (0.750, 0.7500, 0.75000, 0.750000), but not 10.75 or 0.750001.
const COST_LITERAL = /(?<![\d.])0\.75(?:0{1,4})?(?!\d)/;

let db: NodePgDatabase<typeof schema>;
let pool: Awaited<ReturnType<typeof prepareTestDatabase>>['pool'];

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  pool = prepared.pool;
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

/** Priced rows are inserted by SQL: no mock provider ever writes a non-zero cost. */
async function seedCost(sessionId: string, estimatedCosts: readonly string[]): Promise<void> {
  for (const estimatedCost of estimatedCosts) {
    await pool.query(
      `insert into cost_entries
         (session_id, provider, model, prompt_version, artefact_kind, artefact_id, units, estimated_cost)
       values ($1, 'seed', 'seed-model', 'seed-v1', 'tutor_answer', $2, 1, $3)`,
      [sessionId, '99999999-9999-4999-8999-999999999999', estimatedCost],
    );
  }
}

interface FakeBudgetRow {
  readonly spentUsd: string;
  readonly ceilingReached: boolean;
}

/**
 * A priced fake ledger with exact integer micro-dollar arithmetic: it exists to
 * exercise checkSessionBudget without the database and never uses floats for
 * money. The real SQL sum and comparison are pinned by the seeded tests below.
 */
class PricedFakeLedger {
  private readonly pricesMicros: readonly bigint[];
  calls = 0;

  constructor(prices: readonly string[]) {
    this.pricesMicros = prices.map(toMicros);
  }

  async execute(): Promise<{ rows: readonly FakeBudgetRow[] }> {
    this.calls += 1;
    const totalMicros = this.pricesMicros.reduce((sum, value) => sum + value, 0n);
    return {
      rows: [
        {
          spentUsd: formatMicros(totalMicros),
          ceilingReached: totalMicros >= toMicros(PER_SESSION_COST_CEILING_USD),
        },
      ],
    };
  }
}

function toMicros(dollars: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(dollars);
  if (match === null) {
    throw new Error(`not a non-negative dollar amount: ${dollars}`);
  }
  const whole = BigInt(match[1] ?? '0');
  const fraction = (match[2] ?? '').padEnd(6, '0');
  return whole * 1_000_000n + BigInt(fraction);
}

function formatMicros(micros: bigint): string {
  const whole = micros / 1_000_000n;
  const fraction = (micros % 1_000_000n).toString().padStart(6, '0');
  return `${whole.toString()}.${fraction}`;
}

class RejectingFakeLedger {
  async execute(): Promise<{ rows: readonly FakeBudgetRow[] }> {
    throw new Error('connection terminated');
  }
}

const FAIL_CLOSED = {
  ok: false,
  code: 'COST_CEILING_REACHED',
  spentUsd: '0.000000',
} as const;

describe('checkSessionBudget against a priced fake ledger', () => {
  it('allows a priced total below the ceiling and reports the exact numeric string', async () => {
    const fake = new PricedFakeLedger(['0.100000', '0.200000', '0.449999']);
    const decision = await checkSessionBudget(fake, '00000000-0000-4000-8000-000000000000');

    expect(decision).toEqual({ ok: true, spentUsd: '0.749999' });
    expect(fake.calls).toBe(1);
  });

  it('refuses a priced total at the ceiling and carries the total and code', async () => {
    const fake = new PricedFakeLedger(['0.250000', '0.250000', '0.250000']);
    const decision = await checkSessionBudget(fake, '00000000-0000-4000-8000-000000000000');

    expect(decision).toEqual({
      ok: false,
      code: 'COST_CEILING_REACHED',
      spentUsd: '0.750000',
    });
  });

  it('treats a priced ledger with zero rows as zero spend and ok', async () => {
    const fake = new PricedFakeLedger([]);
    const decision = await checkSessionBudget(fake, '00000000-0000-4000-8000-000000000000');

    expect(decision).toEqual({ ok: true, spentUsd: '0.000000' });
  });

  it('returns a fail-closed refusal instead of throwing when the ledger rejects', async () => {
    const decision = await checkSessionBudget(
      new RejectingFakeLedger(),
      '00000000-0000-4000-8000-000000000000',
    );

    expect(decision).toBeDefined();
    expect(decision).toEqual(FAIL_CLOSED);
  });

  it.each<[string, readonly unknown[]]>([
    ['no aggregate row', []],
    ['a row missing spentUsd', [{ ceilingReached: false }]],
    ['a non-numeric spentUsd', [{ spentUsd: 'not-money', ceilingReached: false }]],
    ['a non-boolean ceilingReached', [{ spentUsd: '0.000000', ceilingReached: 'no' }]],
  ])('fails closed on a malformed aggregate row: %s', async (_label, rows) => {
    const decision = await checkSessionBudget(
      { execute: async () => ({ rows }) },
      '00000000-0000-4000-8000-000000000000',
    );

    expect(decision).toBeDefined();
    expect(decision).toEqual(FAIL_CLOSED);
  });

  it('fails closed when reading the aggregate row throws', async () => {
    const throwingRow = {
      get spentUsd(): string {
        throw new Error('corrupt aggregate row');
      },
      ceilingReached: false,
    };

    const decision = await checkSessionBudget(
      { execute: async () => ({ rows: [throwingRow] }) },
      '00000000-0000-4000-8000-000000000000',
    );

    expect(decision).toBeDefined();
    expect(decision).toEqual(FAIL_CLOSED);
  });
});

describe('checkSessionBudget with seeded cost_entries rows', () => {
  it('reports zero spend as 0.000000 and ok when a session has no ledger rows', async () => {
    const sessionId = await aSession();

    await expect(checkSessionBudget(db, sessionId)).resolves.toEqual({
      ok: true,
      spentUsd: '0.000000',
    });
  });

  it('refuses exactly 0.750000 at the boundary', async () => {
    const sessionId = await aSession();
    await seedCost(sessionId, ['0.750000']);

    await expect(checkSessionBudget(db, sessionId)).resolves.toEqual({
      ok: false,
      code: 'COST_CEILING_REACHED',
      spentUsd: '0.750000',
    });
  });

  it('allows 0.749999 one micro-dollar below the boundary', async () => {
    const sessionId = await aSession();
    await seedCost(sessionId, ['0.749999']);

    await expect(checkSessionBudget(db, sessionId)).resolves.toEqual({
      ok: true,
      spentUsd: '0.749999',
    });
  });

  it('refuses 0.25 + 0.25 + 0.25 rather than drifting below the ceiling', async () => {
    const sessionId = await aSession();
    await seedCost(sessionId, ['0.250000', '0.250000', '0.250000']);

    await expect(checkSessionBudget(db, sessionId)).resolves.toEqual({
      ok: false,
      code: 'COST_CEILING_REACHED',
      spentUsd: '0.750000',
    });
  });

  it('allows a many-fraction sum that JS float arithmetic drifts at 0.749999', async () => {
    const sessionId = await aSession();
    await seedCost(sessionId, ['0.100000', '0.200000', '0.300000', '0.149999']);
    // In JS binary floats this decimal sum drifts above 0.749999;
    // Postgres numeric keeps it exact, so the boundary check must allow it.
    expect(0.1 + 0.2 + 0.3 + 0.149999).not.toBe(0.749999);

    await expect(checkSessionBudget(db, sessionId)).resolves.toEqual({
      ok: true,
      spentUsd: '0.749999',
    });
  });

  it('returns ok 0.000000 for an unknown session id and never undefined', async () => {
    const decision = await checkSessionBudget(db, '00000000-0000-4000-8000-000000000000');
    expect(decision).toBeDefined();
    expect(decision).toEqual({ ok: true, spentUsd: '0.000000' });
  });
});

function sourceFilesIn(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.next') {
        continue;
      }
      files.push(...sourceFilesIn(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function scanCostLiteral(files: readonly string[]): Array<{ file: string; line: number }> {
  const hits: Array<{ file: string; line: number }> = [];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (COST_LITERAL.test(line)) {
        hits.push({ file, line: index + 1 });
      }
    }
  }
  return hits;
}

function scannedSourceFiles(): string[] {
  const roots = [join(REPO_ROOT, 'apps/server/src'), join(REPO_ROOT, 'apps/web/src')];
  const packagesDir = join(REPO_ROOT, 'packages');
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const src = join(packagesDir, entry.name, 'src');
    if (existsSync(src)) {
      roots.push(src);
    }
  }
  return roots.flatMap(sourceFilesIn).filter((file) => {
    const rel = relative(REPO_ROOT, file).split('\\').join('/');
    return rel !== BUDGET_MODULE;
  });
}

describe('cost ceiling literal source scan', () => {
  it('finds the literal 0.75 only in budget.ts across apps and packages sources', () => {
    const files = scannedSourceFiles();
    // Positive control on the real tree: the scan did read real modules.
    expect(files.map((file) => relative(REPO_ROOT, file).split('\\').join('/'))).toContain(
      'apps/server/src/modules/cost/ledger.ts',
    );
    // budget.ts itself carries the literal and is excluded; without it the scan
    // would report it.
    const budgetSource = readFileSync(join(REPO_ROOT, BUDGET_MODULE), 'utf8');
    expect(scanCostLiteral([join(REPO_ROOT, BUDGET_MODULE)])).not.toEqual([]);
    expect(scanCostLiteral(files)).toEqual([]);
    expect(budgetSource).toContain(PER_SESSION_COST_CEILING_USD);
  });

  it('positive control: catches a planted 0.75 and 0.750000 in temp files and removes them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sce-cost-scan-'));
    try {
      const planted = join(dir, 'planted.ts');
      writeFileSync(planted, 'export const CEILING = 0.75;\n');
      expect(scanCostLiteral([planted])).toEqual([{ file: planted, line: 1 }]);

      // The six-decimal numeric text a SQL sum returns is the same ceiling.
      const padded = join(dir, 'padded.ts');
      writeFileSync(padded, 'export const CEILING = 0.750000;\n');
      expect(scanCostLiteral([padded])).toEqual([{ file: padded, line: 1 }]);

      // A larger number that merely contains the digits is not a match.
      const unrelated = join(dir, 'unrelated.ts');
      writeFileSync(unrelated, 'export const VERSION = 10.75;\n');
      expect(scanCostLiteral([unrelated])).toEqual([]);

      // Nor is a different value just above the ceiling.
      const above = join(dir, 'above.ts');
      writeFileSync(above, 'export const CEILING = 0.750001;\n');
      expect(scanCostLiteral([above])).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(existsSync(dir)).toBe(false);
  });
});

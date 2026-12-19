import { sql, type SQL } from 'drizzle-orm';

import * as schema from '../../db/schema.js';

/**
 * The one hard per-session ceiling in dollars across all artefact kinds
 * (OPEN-13 resolved, docs/TECHNICAL_DESIGN.md §17). It is a string on purpose:
 * money never becomes a JavaScript float.
 */
export const PER_SESSION_COST_CEILING_USD = '0.75';

/**
 * The minimal database surface the guard needs. The real server passes the
 * Drizzle database; a priced fake ledger satisfies the same shape in unit tests.
 */
export interface BudgetDb {
  execute(query: SQL): Promise<{ readonly rows: readonly unknown[] }>;
}

export type SessionBudgetDecision =
  | { readonly ok: true; readonly spentUsd: string }
  | { readonly ok: false; readonly code: 'COST_CEILING_REACHED'; readonly spentUsd: string };

/**
 * Sums cost_entries.estimated_cost as numeric and compares it with the ceiling
 * in the same SQL statement: no JavaScript arithmetic touches money, so a sum of
 * fractional rows cannot drift below the ceiling. Zero rows yield '0.000000'
 * and ok. A rejected query, a throw while reading, or a missing or malformed row
 * all fail closed as a refusal, so the result is never undefined and this
 * function never throws.
 */
export async function checkSessionBudget(
  db: BudgetDb,
  sessionId: string,
): Promise<SessionBudgetDecision> {
  try {
    const result = await db.execute(sql`
      select
        to_char(
          coalesce(sum(${schema.costEntries.estimatedCost}), 0),
          'FM999999999999999990.000000'
        ) as "spentUsd",
        (
          coalesce(sum(${schema.costEntries.estimatedCost}), 0) >=
          ${PER_SESSION_COST_CEILING_USD}::numeric
        ) as "ceilingReached"
      from ${schema.costEntries}
      where ${schema.costEntries.sessionId} = ${sessionId}
    `);

    const raw = result.rows[0];
    if (typeof raw === 'object' && raw !== null) {
      const row = raw as Record<string, unknown>;
      const spentUsd = row['spentUsd'];
      const ceilingReached = row['ceilingReached'];
      if (
        typeof spentUsd === 'string' &&
        /^\d+\.\d{6}$/.test(spentUsd) &&
        typeof ceilingReached === 'boolean'
      ) {
        return ceilingReached
          ? { ok: false, code: 'COST_CEILING_REACHED', spentUsd }
          : { ok: true, spentUsd };
      }
    }
  } catch {
    // The contract is a typed decision, never a thrown error: a rejected query
    // is just as much a broken ledger reader as a corrupt row.
  }

  // The aggregate always returns one row; a missing or corrupt row is a broken
  // ledger reader, so fail closed rather than let spend continue unchecked.
  return { ok: false, code: 'COST_CEILING_REACHED', spentUsd: '0.000000' };
}

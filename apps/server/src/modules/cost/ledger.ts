import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import * as schema from '../../db/schema.js';

type Database = NodePgDatabase<typeof schema>;
/** A transaction has the same insert surface, so the tutor route can pair its writes. */
type LedgerWriter = Pick<Database, 'insert'>;

/**
 * The six P4-relevant artefacts an LLM produces. Utterances are TTS and carry
 * no row under `P4-vendor`; `tts` lands with the first real TTS adapter.
 */
export type ArtefactKind =
  'evidence_packet' | 'lesson' | 'scene_spec' | 'cue_sheet' | 'tutor_answer' | 'note';

/**
 * The one shape every LLM stage reports: which provider label and model
 * produced the artefact, which prompt version, and how many provider calls it
 * cost. Units are counted by the stage that made the calls; the ledger never
 * derives them (§13.1).
 */
export interface Provenance {
  /** The provider label the composition root selected, e.g. 'mock' or 'deepseek'. */
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly units: number;
  /** The numeric wire string the adapter computed; the ledger never formats or prices. */
  readonly estimatedCost: string;
}

export interface CostEntry extends Provenance {
  readonly sessionId: string;
  readonly artefactKind: ArtefactKind;
  readonly artefactId: string;
}

/** Appends one provenance row. The caller owns the price; the ledger only stores it. */
export async function recordCost(db: LedgerWriter, entry: CostEntry): Promise<void> {
  // Required with no default: a row that says 'mock' while model says
  // deepseek-flash is a provenance record that lies about who produced it.
  const provider = entry.provider.trim();
  if (provider.length === 0) {
    throw new Error('recordCost: provider must be a non-empty provider label');
  }
  await db.insert(schema.costEntries).values({
    sessionId: entry.sessionId,
    provider,
    model: entry.model,
    promptVersion: entry.promptVersion,
    artefactKind: entry.artefactKind,
    artefactId: entry.artefactId,
    units: entry.units,
    estimatedCost: entry.estimatedCost,
  });
}

/** What amending an existing row updates: the call count and the summed cost only. */
export interface CostAmendment {
  readonly sessionId: string;
  readonly artefactKind: ArtefactKind;
  readonly artefactId: string;
  readonly units: number;
  readonly estimatedCost: string;
}

/**
 * Amends the one provenance row an artefact already has, in place
 * (`P6V-validate-repair-accounting`). A validation repair makes one more
 * director call for the same cue sheet: that scene's single `cue_sheet` row
 * gains the call and its summed cost, and no second row is appended. Provider,
 * model and prompt version are unchanged because both calls used the same
 * stage configuration. A missing row throws: amending nothing would lose a
 * measured call silently.
 */
export async function amendCost(db: Database, entry: CostAmendment): Promise<void> {
  const match = and(
    eq(schema.costEntries.sessionId, entry.sessionId),
    eq(schema.costEntries.artefactKind, entry.artefactKind),
    eq(schema.costEntries.artefactId, entry.artefactId),
  );
  // Exactly one row, checked before the update: a duplicate artefact row must
  // never be bulk-overwritten with one call's total.
  const existing = await db
    .select({ id: schema.costEntries.id })
    .from(schema.costEntries)
    .where(match);
  const [target] = existing;
  if (existing.length !== 1 || target === undefined) {
    throw new Error(
      `amendCost: expected exactly one cost_entries row for ${entry.artefactKind} ${entry.artefactId}, found ${existing.length}`,
    );
  }
  const updated = await db
    .update(schema.costEntries)
    .set({ units: entry.units, estimatedCost: entry.estimatedCost })
    .where(eq(schema.costEntries.id, target.id))
    .returning({ id: schema.costEntries.id });
  if (updated.length !== 1) {
    throw new Error(
      `amendCost: expected exactly one cost_entries row updated for ${entry.artefactKind} ${entry.artefactId}, updated ${updated.length}`,
    );
  }
}

const MICROS_PER_DOLLAR = 1_000_000;

/**
 * Adds two six-decimal cost strings in integer micro-dollars: binary floating
 * point would drift, and a malformed string throws instead of entering a
 * ledger row as NaN. Used by the builder's repair sum; the composer keeps its
 * own local helpers rather than importing the ledger (accepted duplication).
 */
export function addCostStrings(first: string, second: string, context: string): string {
  const micros = costMicros(first, context) + costMicros(second, context);
  const whole = Math.floor(micros / MICROS_PER_DOLLAR);
  const fraction = String(micros % MICROS_PER_DOLLAR).padStart(6, '0');
  return `${whole}.${fraction}`;
}

function costMicros(estimatedCost: string, context: string): number {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(estimatedCost);
  if (match === null) {
    throw new Error(`${context}: estimatedCost "${estimatedCost}" is not a decimal cost string`);
  }
  const whole = Number(match[1] ?? '0');
  const fraction = (match[2] ?? '').padEnd(6, '0');
  return whole * MICROS_PER_DOLLAR + Number(fraction);
}

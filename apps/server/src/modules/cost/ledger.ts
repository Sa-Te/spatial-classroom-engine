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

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
 * The one shape every LLM stage reports: which model, which prompt version, and
 * how many provider calls the artefact cost. Units are counted by the stage that
 * made the calls; the ledger never derives them (§13.1).
 */
export interface Provenance {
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
  /** P2 writes the mock; a real adapter passes its own name. */
  readonly provider?: string;
}

/** Appends one provenance row. The caller owns the price; the ledger only stores it. */
export async function recordCost(db: LedgerWriter, entry: CostEntry): Promise<void> {
  await db.insert(schema.costEntries).values({
    sessionId: entry.sessionId,
    provider: entry.provider ?? 'mock',
    model: entry.model,
    promptVersion: entry.promptVersion,
    artefactKind: entry.artefactKind,
    artefactId: entry.artefactId,
    units: entry.units,
    estimatedCost: entry.estimatedCost,
  });
}

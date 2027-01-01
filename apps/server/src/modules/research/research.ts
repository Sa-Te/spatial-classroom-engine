import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import {
  EvidencePacketSchema,
  type EvidencePacket,
  type TopicRef,
  type ZodType,
} from '@sce/contracts';

import * as schema from '../../db/schema.js';

type Database = NodePgDatabase<typeof schema>;

/**
 * The one method research needs from the text-generation port. Declared
 * structurally, not imported from `platform/llm/provider.ts`: the T18 boundary
 * scan forbids a module outside `platform/` importing the seam. A provider that
 * is wider than this (`LlmProvider`) is still assignable.
 */
export interface ResearchLlm {
  complete<T>(
    request: { kind: 'research'; promptVersion: string; system?: string; user: string },
    schema: ZodType<T>,
  ): Promise<{
    readonly value: T;
    readonly usage: {
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly estimatedCost: string;
    };
  }>;
}

export interface ResearchDeps {
  readonly llm: ResearchLlm;
  readonly db: Database;
  /** The provider label the composition root selected; recorded in provenance. */
  readonly provider: string;
  /** Recorded with the artefact; T26's ledger reads it from the result. */
  readonly model: string;
  readonly promptVersion: string;
  /** Injected clock, so a test pins `researchedAt` to the millisecond. */
  readonly now?: () => Date;
}

export interface ResearchProvenance {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly units: number;
  /** The adapter-computed six-decimal cost string; carried to the ledger unchanged. */
  readonly estimatedCost: string;
}

export interface ResearchResult {
  readonly packet: EvidencePacket;
  /** The inserted row's id: `lessons.evidence_packet_id` is a foreign key to it. */
  readonly evidencePacketId: string;
  readonly provenance: ResearchProvenance;
}

/**
 * Every way research refuses. One code because every refusal is the same
 * product fact: the packet cannot ground a lesson (`AGENTS.md` §1.2.6). A broken
 * adapter or an aborted call is rethrown unchanged instead of being laundered
 * into this code.
 */
export class ResearchError extends Error {
  readonly code: 'EVIDENCE_INVALID';
  readonly topic: TopicRef;

  constructor(code: 'EVIDENCE_INVALID', topic: TopicRef, reason: string) {
    super(`research refused for topic "${topic.rawText}" (${topic.id}): ${reason}`);
    this.name = 'ResearchError';
    this.code = code;
    this.topic = topic;
  }
}

/**
 * The evidence-packet rules `EvidencePacketSchema` and the empty-claims refusal
 * enforce, stated in the prompt so the model emits a packet that grounds a
 * lesson. One module-level constant: a new rule is a one-line edit, not a
 * template hunt.
 */
const EVIDENCE_RULES = [
  'The packet must carry at least one claim.',
  'Every claim must have a non-empty websiteRefs list with at least one URL.',
].join('\n');

/**
 * Runs one research pass and appends one `evidence_packets` row.
 *
 * Append-only is a property of this module's exported surface, not of the
 * database: there is no update or delete path to call, so a second run for the
 * same topic adds a version and leaves the earlier row byte-identical. A
 * database-level guard (trigger, or revoked UPDATE/DELETE) is a P6 hardening
 * candidate; T21 does not claim it.
 *
 * No cost row is written. The returned provenance is what T26A's ledger needs,
 * and that ledger must remain `cost_entries`' only writer.
 */
export async function runResearch(topic: TopicRef, deps: ResearchDeps): Promise<ResearchResult> {
  const request = {
    kind: 'research' as const,
    promptVersion: deps.promptVersion,
    user:
      `Research the topic "${topic.rawText}" and return an evidence packet.\n` +
      `Evidence packet rules, every one of them enforced:\n${EVIDENCE_RULES}`,
  };

  let answer: EvidencePacket;
  let estimatedCost: string;
  try {
    // The real schema is the boundary: model output is parsed, never trusted.
    const call = await deps.llm.complete(request, EvidencePacketSchema);
    answer = call.value;
    estimatedCost = call.usage.estimatedCost;
  } catch (error) {
    if (isProviderSchemaMismatch(error)) {
      throw new ResearchError(
        'EVIDENCE_INVALID',
        topic,
        'the model answered with a packet that fails EvidencePacketSchema (an ungrounded claim is the usual cause)',
      );
    }
    throw error;
  }

  // Pinned, not copied: the model's own topic and timestamp are discarded, so
  // the row is traceable to the requested topic and to the recorded instant.
  const packet: EvidencePacket = {
    ...answer,
    topic,
    researchedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };

  if (packet.claims.length === 0) {
    throw new ResearchError(
      'EVIDENCE_INVALID',
      topic,
      'the packet carries no claims, so there is nothing to ground a lesson in',
    );
  }

  const [row] = await deps.db
    .insert(schema.evidencePackets)
    .values({
      topicId: topic.id,
      schemaVersion: packet.schemaVersion,
      researchedAt: new Date(packet.researchedAt),
      payload: packet,
    })
    .returning({ id: schema.evidencePackets.id });
  if (row === undefined) {
    throw new Error('insert into evidence_packets returned no row');
  }

  // One provider call per run, no retry, so the count is a fact this function
  // knows rather than something it asks the adapter for.
  return {
    packet,
    evidencePacketId: row.id,
    provenance: {
      provider: deps.provider,
      model: deps.model,
      promptVersion: deps.promptVersion,
      units: 1,
      estimatedCost,
    },
  };
}

/**
 * A schema mismatch is recognised by the port's stable `code`, not by
 * `instanceof ProviderError`, because importing the seam's class would break the
 * boundary the T18 scan enforces.
 */
function isProviderSchemaMismatch(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  return (error as { readonly code?: unknown }).code === 'PROVIDER_SCHEMA_MISMATCH';
}

import {
  LessonPlanSchema,
  type AudienceProfile,
  type EvidencePacket,
  type LessonPlan,
  type ZodType,
} from '@sce/contracts';

/**
 * The one method the planner needs from the text-generation port. Declared
 * structurally, not imported from `platform/llm/provider.ts`: the T18 boundary
 * scan forbids a module outside `platform/` importing the seam (AGENTS.md §1.3,
 * frozen decision `P2-ports`).
 */
export interface PlannerLlm {
  complete<T>(
    request: { kind: 'plan'; promptVersion: string; system?: string; user: string },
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

export interface PlannerDeps {
  readonly llm: PlannerLlm;
  /** The provider label the composition root selected; recorded in provenance. */
  readonly provider: string;
  /** Recorded with the artefact; the builder's provenance needs it. */
  readonly model: string;
  readonly promptVersion: string;
}

/** The shared shape every LLM stage returns; the ledger stores it verbatim. */
export interface PlanProvenance {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly units: number;
  /** The adapter-computed six-decimal cost string; carried to the ledger unchanged. */
  readonly estimatedCost: string;
}

export class PlanRefusal {
  readonly code: 'PLAN_INVALID' | 'PLAN_CITATION_UNRESOLVED';
  readonly message: string;
  readonly sceneIndex?: number;
  readonly claimId?: string;

  constructor(
    code: 'PLAN_INVALID' | 'PLAN_CITATION_UNRESOLVED',
    message: string,
    sceneIndex?: number,
    claimId?: string,
  ) {
    this.code = code;
    this.message = message;
    this.sceneIndex = sceneIndex;
    this.claimId = claimId;
  }
}

export type PlanResult =
  | { readonly ok: true; readonly plan: LessonPlan; readonly provenance: PlanProvenance }
  | { readonly ok: false; readonly refusal: PlanRefusal };

/**
 * The plan range rules `LessonPlanSchema` enforces, stated in the prompt so the
 * model emits a plan the schema accepts. One module-level constant: a new rule
 * is a one-line edit, not a template hunt.
 */
const PLAN_RULES = [
  'estimatedMinutes is an integer from 5 to 12 inclusive.',
  "Each scene brief's durationTargetSec is an integer from 60 to 90 inclusive.",
  "Each scene brief's narrationText must be non-blank text.",
].join('\n');

/**
 * Builds the one provider request. `system` carries the trusted grounding rule
 * and the plan range rules; `user` carries the topic, all four audience values
 * and the packet's claims. The citation gate below requires every
 * `evidenceClaimIds` entry to exist in the packet, so the model must be shown
 * those ids — a topic-and-audience-only prompt produced invented ids in the T79
 * smoke (PLAN_FAILED).
 */
function buildRequest(packet: EvidencePacket, audience: AudienceProfile, promptVersion: string) {
  const system =
    'Plan the lesson only from the attached evidence packet. Every evidenceClaimIds entry ' +
    'in every scene brief must be a claim id from that packet: use the exact id and do not ' +
    'invent claim ids.\n' +
    `Plan rules, every one of them enforced:\n${PLAN_RULES}`;

  const user =
    `Plan one lesson on "${packet.topic.rawText}" for a ${audience.ageBand} learner ` +
    `at ${audience.readingLevel} reading level, with ${audience.priorKnowledge} prior ` +
    `knowledge, paced ${audience.pace}.\n` +
    `Evidence packet claims: ${JSON.stringify(packet.claims)}`;

  return { kind: 'plan' as const, promptVersion, system, user };
}

/**
 * Plans one lesson from one frozen packet.
 *
 * The plan is returned, never persisted: `lessons.plan` is the lesson builder's
 * column (T25) and this module has no database dependency at all. Grounding is
 * checked here and only here: every claim id a scene brief cites must exist in
 * the packet the planner was given, and a miss is a refusal, not a warning
 * (AGENTS.md §1.2.6).
 *
 * A claim with no supporting refs has no second gate here on purpose. A packet
 * is only ever read after `EvidencePacketSchema` accepted it, and that schema
 * requires at least one ref per claim; the runtime refusal is the builder's
 * under `P2-DoD-2`.
 */
export async function runPlanner(
  packet: EvidencePacket,
  audience: AudienceProfile,
  deps: PlannerDeps,
): Promise<PlanResult> {
  const request = buildRequest(packet, audience, deps.promptVersion);

  let plan: LessonPlan;
  let estimatedCost: string;
  try {
    // The real schema is the boundary: model output is parsed, never trusted.
    const call = await deps.llm.complete(request, LessonPlanSchema);
    plan = call.value;
    estimatedCost = call.usage.estimatedCost;
  } catch (error) {
    if (isProviderSchemaMismatch(error)) {
      return {
        ok: false,
        refusal: new PlanRefusal(
          'PLAN_INVALID',
          'the model answered with a plan that fails LessonPlanSchema',
        ),
      };
    }
    throw error;
  }

  const claimIds = new Set(packet.claims.map((claim) => claim.id));
  for (const brief of plan.scenes) {
    for (const claimId of brief.evidenceClaimIds) {
      if (!claimIds.has(claimId)) {
        return {
          ok: false,
          refusal: new PlanRefusal(
            'PLAN_CITATION_UNRESOLVED',
            `scene brief ${brief.index} cites claim "${claimId}", which the packet does not carry`,
            brief.index,
            claimId,
          ),
        };
      }
    }
  }

  return {
    ok: true,
    plan,
    // One provider call per plan, no retry, so `units` is a fact this module knows.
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
 * boundary the T18 scan enforces. Same distinction T21 made.
 */
function isProviderSchemaMismatch(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  return (error as { readonly code?: unknown }).code === 'PROVIDER_SCHEMA_MISMATCH';
}

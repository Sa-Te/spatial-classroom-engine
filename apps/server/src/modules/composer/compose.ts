import {
  SceneSpecSchema,
  type AudienceProfile,
  type LessonPlan,
  type SceneSpec,
  type ZodType,
} from '@sce/contracts';

/**
 * The one method the composer needs from the text-generation port. Declared
 * structurally, not imported from `platform/llm/provider.ts`: the T18 boundary
 * scan forbids a module outside `platform/` importing the seam (AGENTS.md §1.3,
 * frozen decision `P2-ports`). A provider that is wider than this (`LlmProvider`)
 * is still assignable.
 */
export interface ComposerLlm {
  complete<T>(
    request: { kind: 'compose'; promptVersion: string; system?: string; user: string },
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

export interface ComposerDeps {
  readonly llm: ComposerLlm;
  /** The provider label the composition root selected; recorded in provenance. */
  readonly provider: string;
  /** Recorded with the artefact; the builder's provenance needs it. */
  readonly model: string;
  readonly promptVersion: string;
}

/** The shared shape every LLM stage returns; the ledger stores it verbatim. */
export interface ComposerProvenance {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly units: number;
  /** The summed six-decimal cost of every brief's call; carried to the ledger unchanged. */
  readonly estimatedCost: string;
}

/**
 * Every way the composer refuses. One code because every refusal is the same
 * product fact: a brief could not be turned into a playable scene. A broken
 * adapter or an aborted call is rethrown unchanged instead of being laundered
 * into this code.
 */
export class ComposerRefusal {
  readonly code: 'SCENE_INVALID';
  readonly message: string;
  readonly briefIndex?: number;

  constructor(code: 'SCENE_INVALID', message: string, briefIndex?: number) {
    this.code = code;
    this.message = message;
    this.briefIndex = briefIndex;
  }
}

export type ComposerResult =
  | {
      readonly ok: true;
      readonly scenes: SceneSpec[];
      readonly provenance: ComposerProvenance;
      /** One cost string per brief, in brief order, so each row can bill its own call. */
      readonly briefCosts: readonly string[];
    }
  | { readonly ok: false; readonly refusal: ComposerRefusal };

/**
 * Cost strings are six-decimal numeric strings from the adapter. Summing in
 * integer micro-dollars keeps the stage total exact — binary floating point
 * would drift (0.1 + 0.2 + 0.06) — and a malformed string fails loudly instead
 * of entering provenance as NaN.
 */
function costMicros(estimatedCost: string, context: string): number {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(estimatedCost);
  if (match === null) {
    throw new Error(`${context}: estimatedCost "${estimatedCost}" is not a decimal cost string`);
  }
  const whole = Number(match[1] ?? '0');
  const fraction = (match[2] ?? '').padEnd(6, '0');
  return whole * 1_000_000 + Number(fraction);
}

function costStringOf(micros: number): string {
  const whole = Math.floor(micros / 1_000_000);
  const fraction = String(micros % 1_000_000).padStart(6, '0');
  return `${whole}.${fraction}`;
}

/**
 * The SceneSpec rules `SceneSpecSchema` enforces, stated in the prompt so the
 * model composes a spec the schema accepts. One module-level constant: a new
 * rule is a one-line edit, not a template hunt. The anchor-name rule exists
 * because the names the composer emits are what every downstream cue must cite
 * by exact equality (`P6V-anchor-names`): the schema and validator are unchanged,
 * so the prompt carries the naming convention and examples.
 */
const SCENE_SPEC_RULES = [
  'Every anchor name is a short identifier-like name: lowercase ASCII letters and digits in dot-separated segments, at most 32 characters, no spaces, no colons, no claim ids and no sentences - for example sun, earth.axis, board.surface.',
  'The scene must declare at least one anchor: anchors is a non-empty list of those names.',
  'Anchor names must be unique: no name may appear twice in the anchors list.',
  'Every manipulable must satisfy min <= default <= max, with min <= max.',
].join('\n');

/**
 * Composes one scene spec per scene brief, in brief order.
 *
 * One call per brief: a scene is the unit a cue sheet and a renderer consume, so
 * asking for the whole lesson's specs in one answer would let one bad scene spoil
 * every good one and would make "which brief failed" unanswerable.
 *
 * The returned SceneSpec is the model's, unchanged. §7's SceneBrief declares no
 * anchor field, so this module constructs no anchor name and adds none the model
 * did not write; the scene graph (T14) owns anchor membership and rejects a name
 * that is not in the graph. The composer calls no TTS, builds no CueSheet, and
 * touches neither the database nor the ledger (T23B is the director).
 */
export async function runComposer(
  plan: LessonPlan,
  audience: AudienceProfile,
  deps: ComposerDeps,
): Promise<ComposerResult> {
  const scenes: SceneSpec[] = [];
  const briefCosts: string[] = [];
  let estimatedCostMicros = 0;

  for (const brief of plan.scenes) {
    const request = {
      kind: 'compose' as const,
      promptVersion: deps.promptVersion,
      user:
        `Compose one scene for this brief — the idea "${brief.idea}" — spoken as ` +
        `"${brief.narrationText}". Ground it in evidence claims ` +
        `${brief.evidenceClaimIds.join(', ')}. Participation: ` +
        `${brief.participation ?? 'unspecified'}. Target duration: ` +
        `${brief.durationTargetSec} seconds. Audience: ${audience.ageBand} learner ` +
        `at ${audience.readingLevel} reading level, with ${audience.priorKnowledge} ` +
        `prior knowledge, paced ${audience.pace}.\n` +
        `Scene spec rules, every one of them enforced:\n${SCENE_SPEC_RULES}`,
    };

    let scene: SceneSpec;
    try {
      // The real schema is the boundary: model output is parsed, never trusted.
      const call = await deps.llm.complete(request, SceneSpecSchema);
      scene = call.value;
      estimatedCostMicros += costMicros(call.usage.estimatedCost, `scene brief ${brief.index}`);
      briefCosts.push(call.usage.estimatedCost);
    } catch (error) {
      if (isProviderSchemaMismatch(error)) {
        return {
          ok: false,
          refusal: new ComposerRefusal(
            'SCENE_INVALID',
            `scene brief ${brief.index} produced a SceneSpec that fails SceneSpecSchema`,
            brief.index,
          ),
        };
      }
      throw error;
    }

    scenes.push(scene);
  }

  return {
    ok: true,
    scenes,
    briefCosts,
    // One call per brief, so the stage's units is the call count. The builder
    // writes 1 and the brief's own cost on each scene's ledger row, and those
    // rows sum back to this.
    provenance: {
      provider: deps.provider,
      model: deps.model,
      promptVersion: deps.promptVersion,
      units: scenes.length,
      estimatedCost: costStringOf(estimatedCostMicros),
    },
  };
}

/**
 * A schema mismatch is recognised by the port's stable `code`, not by
 * `instanceof ProviderError`, because importing the seam's class would break the
 * boundary the T18 scan enforces. Same distinction T21 and T22 made.
 */
function isProviderSchemaMismatch(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  return (error as { readonly code?: unknown }).code === 'PROVIDER_SCHEMA_MISMATCH';
}

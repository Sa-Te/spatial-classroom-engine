import {
  CueSheetSchema,
  type CueSheet,
  type SceneSpec,
  type WordTiming,
  type ZodType,
} from '@sce/contracts';

/**
 * The one method the director needs from the text-generation port. Declared
 * structurally, not imported from `platform/llm/provider.ts`: the T18 boundary
 * scan forbids a module outside `platform/` importing the seam (AGENTS.md §1.3,
 * frozen decision `P2-ports`). A provider that is wider than this (`LlmProvider`)
 * is still assignable.
 */
export interface DirectorLlm {
  complete<T>(
    request: { kind: 'direct'; promptVersion: string; system?: string; user: string },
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

/**
 * One utterance's measured speech, as the director uses it. Declared here rather
 * than imported because `Utterance` lives in `platform/tts/provider.ts`, and the
 * boundary scan forbids that import outside `platform/`.
 */
export interface DirectorUtterance {
  readonly utteranceId: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly wordTimings: WordTiming[] | null;
}

/** The one method the director needs from the speech-synthesis port. */
export interface DirectorTts {
  synthesise(request: {
    utteranceId: string;
    text: string;
    voiceId: string;
    style?: { pace: 'slow' | 'normal'; emphasis?: string[] };
  }): Promise<DirectorUtterance>;
}

/**
 * One validator problem carried back to the director verbatim
 * (`P6V-validate-repair`). The rule is the ordering rule sentence, or the
 * validator's own code when the problem came from another pass.
 */
export interface DirectorRepairProblem {
  readonly cueId: string;
  readonly rule: string;
  readonly message: string;
}

/**
 * Validation feedback for one refused scene: the sheet the validator refused
 * and every problem it reported. Optional on the input, so a first director
 * call and every existing caller send today's request unchanged.
 */
export interface DirectorRepairContext {
  readonly refusedCueSheet: CueSheet;
  readonly problems: readonly DirectorRepairProblem[];
}

export interface DirectorInput {
  readonly sceneSpec: SceneSpec;
  /** Spoken from the scene brief (§7's `SceneBrief.narrationText`), not from `SceneSpec`. */
  readonly narrationText?: string;
  readonly repair?: DirectorRepairContext;
}

export interface DirectorDeps {
  readonly llm: DirectorLlm;
  readonly tts: DirectorTts;
  /** The provider label the composition root selected; recorded in provenance. */
  readonly provider: string;
  /** Recorded with the artefact; the builder's provenance needs it. */
  readonly model: string;
  readonly promptVersion: string;
  readonly voiceId: string;
}

/** The shared shape every LLM stage returns; the ledger stores it verbatim. */
export interface DirectorProvenance {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly units: number;
  /** The adapter-computed six-decimal cost string; carried to the ledger unchanged. */
  readonly estimatedCost: string;
}

/**
 * The five cross-cue ordering rules `checkOrdering` enforces, stated as plain
 * sentences because no JSON Schema can express them (P6V-director-prompt). One
 * module-level constant so a new rule is a one-line edit, not a template hunt.
 */
const ORDERING_RULES = [
  'Every teacher.point on a target needs a teacher.lookAt on the same target at or before that instant; a teacher.lookAt at the same instant as the teacher.point satisfies it.',
  'A teacher.point must not come after the word that names its target.',
  'No second scene.setParam on a parameter without an intervening scene.animateParam on that same parameter.',
  'No non-camera cue inside a learner.holdSilence window other than the hold itself.',
  "Each cue's track must match its primitive's track.",
].join('\n');

/**
 * The scene-membership rules `validateCues` enforces as
 * `ANCHOR_NOT_IN_GRAPH`, `OBJECT_NOT_IN_SCENE`/`PARAMETER_NOT_DECLARED`, stated
 * in the prompt so the model picks from what the scene declares: smoke cycle 1
 * named `sun` (a light) as a grab object, smoke cycle 2 named
 * `sky-backdrop-still` as a point target (an anchor the graph lacks). One
 * module-level constant: a new rule is a one-line edit, not a template hunt.
 */
const SCENE_MEMBERSHIP_RULES = [
  "Every teacher.lookAt and teacher.point cue's target must name one of the declared scene anchors.",
  "Every learner.enableGrab cue's objectId must name one of the declared scene objects, and its parameter must name one of the declared manipulables.",
].join('\n');

/**
 * The cue-schema and scene-aware rules `CueSheetSchema` and `validateCues`
 * enforce, stated in the prompt so the model emits cues these checks accept
 * (`P6V-prompt-or-validator`). The ordering and membership rules above stay
 * unchanged in their own constants. One module-level constant: a new rule is a
 * one-line edit, not a template hunt.
 */
const CUE_SCHEMA_RULES = [
  "A cue's primitive must be one of the nine closed registry ids: camera.lockOff, camera.cut, teacher.lookAt, teacher.point, scene.setParam, scene.animateParam, light.keyFromSun, learner.holdSilence, learner.enableGrab; its params must match that primitive exactly.",
  "Every scene.setParam and scene.animateParam cue's parameter must name one of the declared manipulables.",
  'Every scene.setParam value and every scene.animateParam from and to must lie within the declared [min, max] of its manipulable.',
  'A camera cue must declare a non-empty motivation.',
  'A camera cue framing must be one of wideSideProfile, mediumFront, closeUpFace, wideHighAngle, overShoulderBoard.',
  "A light.keyFromSun cue's sunElevationDeg must be between 1 and 90 inclusive.",
  "A learner.holdSilence cue's ms must be an integer between 500 and 4000 inclusive.",
  "Every word-anchored cue's at.utteranceId must be the one utterance id this scene's narration is spoken as.",
].join('\n');

/**
 * Every way the director refuses. Three codes, because the three are different
 * product facts: nothing to say, a cue anchored to a word that was never spoken,
 * or a sheet that is not the contract's shape. A broken adapter or an aborted
 * call is rethrown unchanged instead of being laundered into these.
 */
export class DirectorRefusal {
  readonly code: 'NARRATION_MISSING' | 'CUE_WORD_OUT_OF_RANGE' | 'CUE_SHEET_INVALID';
  readonly message: string;
  readonly sceneId: string;
  readonly cueId?: string;
  readonly wordIndex?: number;
  readonly wordCount?: number;
  /**
   * The cost the provider call already spent when the refusal happened after
   * it: a post-call schema failure or a bad word index. Carried only when the
   * cost is actually known — best effort for a thrown error that itself
   * carries a usage block (read structurally below); a production adapter's
   * repair-exhaustion error carries no usage, so that path stays absent and
   * unbilled (`P6V-failed-billing`).
   */
  readonly estimatedCost?: string;

  constructor(
    code: 'NARRATION_MISSING' | 'CUE_WORD_OUT_OF_RANGE' | 'CUE_SHEET_INVALID',
    message: string,
    sceneId: string,
    cueId?: string,
    wordIndex?: number,
    wordCount?: number,
    estimatedCost?: string,
  ) {
    this.code = code;
    this.message = message;
    this.sceneId = sceneId;
    this.cueId = cueId;
    this.wordIndex = wordIndex;
    this.wordCount = wordCount;
    this.estimatedCost = estimatedCost;
  }
}

export type DirectorResult =
  | {
      readonly ok: true;
      readonly cueSheet: CueSheet;
      readonly utterance: DirectorUtterance;
      readonly provenance: DirectorProvenance;
    }
  | { readonly ok: false; readonly refusal: DirectorRefusal };

/**
 * Turns one scene and its narration into a cue sheet whose cues land on spoken
 * words (docs/TECHNICAL_DESIGN.md §8.2).
 *
 * One utterance per scene in P2: the TTS port is called exactly once, under a
 * deterministic id derived from the scene id, because multi-utterance pacing has
 * nothing to be exact against until `OPEN-1`'s timings are real. The id is what
 * makes a word-anchored cue checkable here at all — a cue may only name the
 * utterance this call produced.
 *
 * This module is deliberately blind to the scene graph: it does not resolve an
 * anchor or check ordering, and it reads only the scene's declared anchors,
 * objects and manipulable bounds to state what the scene offers in the prompt. Enforcement
 * stays T24's `validateCues` and `checkOrdering`, where the graph exists to
 * check them against. It writes nothing: the sheet and the measurement are
 * returned, and T25 persists them.
 */
export async function runDirector(
  input: DirectorInput,
  deps: DirectorDeps,
): Promise<DirectorResult> {
  const { sceneSpec } = input;
  const narrationText = input.narrationText;

  // Sequenced before either port: an empty narration would buy a zero-length
  // synthesis and a sheet with no word to point at, so it is refused instead.
  if (narrationText === undefined || narrationText.trim().length === 0) {
    return {
      ok: false,
      refusal: new DirectorRefusal(
        'NARRATION_MISSING',
        `scene '${sceneSpec.sceneId}' has no narration to speak, so no cue can be anchored to a word`,
        sceneSpec.sceneId,
      ),
    };
  }

  const utteranceId = `${sceneSpec.sceneId}:u1`;
  const utterance = await deps.tts.synthesise({
    utteranceId,
    text: narrationText,
    voiceId: deps.voiceId,
  });

  const wordCount = utterance.wordTimings?.length ?? 0;
  const timingInstruction =
    wordCount > 0
      ? `The engine returned ${wordCount} word timings for it, so anchor cues to its words with wordIndex from 0 to ${wordCount - 1}.`
      : `The engine returned no word timings for it, so give every cue an explicit offsetMs and anchor none of them to a word.`;
  const manipulateInstruction =
    sceneSpec.manipulables.length === 0
      ? 'none declared'
      : sceneSpec.manipulables
          .map(
            (manipulable) =>
              `${manipulable.parameter} min=${manipulable.min} max=${manipulable.max} ` +
              `default=${manipulable.default} unit=${manipulable.unit}`,
          )
          .join('; ');
  const objectsInstruction =
    sceneSpec.objects.length === 0
      ? 'none declared'
      : sceneSpec.objects.map((object) => `${object.id} (${object.kind})`).join(', ');

  const repairInstruction =
    input.repair === undefined
      ? ''
      : `\n\nThe validator refused your previous cue sheet for this scene. ` +
        `Every problem it reported, verbatim:\n` +
        input.repair.problems
          .map((problem) => `- cueId ${problem.cueId}, rule ${problem.rule}: ${problem.message}`)
          .join('\n') +
        `\nThe refused cue sheet, verbatim:\n${JSON.stringify(input.repair.refusedCueSheet)}\n` +
        `Return a complete corrected cue sheet for the whole scene that fixes every problem above. ` +
        `Do not return a patch or a fragment.`;

  const request = {
    kind: 'direct' as const,
    promptVersion: deps.promptVersion,
    user:
      `Direct the cue sheet for scene "${sceneSpec.sceneId}". Its narration is ` +
      `"${narrationText}", spoken as one utterance with id "${utteranceId}". ` +
      `${timingInstruction}\n` +
      `Cue-sheet ordering rules, every one of them enforced across the sheet:\n` +
      `${ORDERING_RULES}\n` +
      `Declared scene anchors: ${sceneSpec.anchors.join(', ')}.\n` +
      `Declared scene objects: ${objectsInstruction}.\n` +
      `${SCENE_MEMBERSHIP_RULES}\n` +
      `Cue-schema rules, every one of them enforced:\n${CUE_SCHEMA_RULES}\n` +
      `Manipulable bounds: ${manipulateInstruction}.` +
      // Empty when absent, so the no-repair request is today's text byte for byte.
      repairInstruction,
  };

  let answer: CueSheet;
  let estimatedCost: string;
  try {
    // The real schema is the boundary: model output is parsed, never trusted.
    const call = await deps.llm.complete(request, CueSheetSchema);
    answer = call.value;
    estimatedCost = call.usage.estimatedCost;
  } catch (error) {
    if (isProviderSchemaMismatch(error)) {
      return {
        ok: false,
        refusal: new DirectorRefusal(
          'CUE_SHEET_INVALID',
          `scene '${sceneSpec.sceneId}' produced a cue sheet that fails CueSheetSchema`,
          sceneSpec.sceneId,
          undefined,
          undefined,
          undefined,
          // Best effort only: an adapter error that itself carries a measured
          // usage block (test/structural support) is billed; production repair
          // exhaustion in `platform/llm/repair.ts` throws a ProviderError with
          // no usage and stays unbilled under `P6V-failed-billing`.
          measuredCostOf(error),
        ),
      };
    }
    throw error;
  }

  // Pinned, not copied: the model's scene and utterance list are discarded, so
  // the sheet names the scene that was directed and the one utterance that was
  // actually measured. The cue union is the only params check; nothing here
  // re-validates a primitive by hand.
  const cueSheet: CueSheet = {
    ...answer,
    sceneId: sceneSpec.sceneId,
    utterances: [{ id: utteranceId, text: narrationText, voiceId: deps.voiceId }],
  };

  const reparsed = CueSheetSchema.safeParse(cueSheet);
  if (!reparsed.success) {
    return {
      ok: false,
      refusal: new DirectorRefusal(
        'CUE_SHEET_INVALID',
        `scene '${sceneSpec.sceneId}' produced a cue sheet that fails CueSheetSchema`,
        sceneSpec.sceneId,
        undefined,
        undefined,
        undefined,
        estimatedCost,
      ),
    };
  }

  for (const cue of reparsed.data.cues) {
    if (!('utteranceId' in cue.at)) continue;

    // `wordCount` is this utterance's own count, so a foreign utterance id can
    // never pass: it has no timings here, and the count is zero.
    if (cue.at.utteranceId !== utteranceId || cue.at.wordIndex >= wordCount) {
      return {
        ok: false,
        refusal: new DirectorRefusal(
          'CUE_WORD_OUT_OF_RANGE',
          `cue ${cue.id} is anchored to word ${cue.at.wordIndex} of utterance '${cue.at.utteranceId}', ` +
            `but this scene has one utterance ('${utteranceId}') with ${wordCount} word timings`,
          sceneSpec.sceneId,
          cue.id,
          cue.at.wordIndex,
          wordCount,
          estimatedCost,
        ),
      };
    }
  }

  return {
    ok: true,
    cueSheet: reparsed.data,
    utterance,
    // One model call per invocation, so this sheet's units is 1. A repaired
    // scene's two invocations share one cue_sheet ledger row of units 2; the
    // builder writes that count and sums the two costs
    // (`P6V-validate-repair-accounting`).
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
 * boundary the T18 scan enforces. Same distinction T21, T22 and T23 made.
 */
function isProviderSchemaMismatch(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  return (error as { readonly code?: unknown }).code === 'PROVIDER_SCHEMA_MISMATCH';
}

/**
 * Best-effort read of a usage block on a thrown provider error, without
 * importing the seam (forbidden outside `platform/`). Used only for structural
 * support cases; the production repair wrapper's exhausted error carries no
 * usage, so this returns undefined there and the spend stays unbilled
 * (`P6V-failed-billing`). A missing or malformed block is "nothing known", not
 * zero and not a throw.
 */
function measuredCostOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const usage = (error as { readonly usage?: unknown }).usage;
  if (typeof usage !== 'object' || usage === null) {
    return undefined;
  }
  const estimatedCost = (usage as { readonly estimatedCost?: unknown }).estimatedCost;
  return typeof estimatedCost === 'string' ? estimatedCost : undefined;
}

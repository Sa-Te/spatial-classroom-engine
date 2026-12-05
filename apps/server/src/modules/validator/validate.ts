import type { CueSheet, SceneSpec } from '@sce/contracts';
import type { SceneGraph, SceneProblem } from '@sce/scene/graph';
import { validateCues } from '@sce/scene/validate';
import {
  checkOrdering,
  resolve,
  type ProblemCode,
  type ResolutionProblem,
  type Timeline,
  type UtteranceMeasurement,
} from '@sce/timeline';

// One verdict for one scene (docs/TECHNICAL_DESIGN.md §9, T24). The three pure
// passes already exist and each owns its own refusals; this module only decides
// which one ran, in which order, and what a caller sees. It re-implements none of
// them, invents no code, and adds no fourth result shape.
//
// One scene per call, and the graph is an input: T25 owns iterating a lesson's
// scenes and persisting the result. Nothing here touches the database, the
// ledger, the network or the filesystem. The only untrusted data is the cue
// sheet, which the three passes already refuse by problem rather than by throw.

export type ValidatorStage = 'resolve' | 'ordering' | 'scene';

/**
 * One refused cue, attributed to the scene that owns it. `code` is the stage's
 * own code, never a new one; `detail` is always a readable sentence because the
 * scene-stage problems carry none of their own.
 */
export interface ValidatorProblem {
  sceneId: string;
  cueId: string;
  code: ProblemCode | SceneProblem['code'];
  detail: string;
  /** The ordering rule that produced this problem; absent on resolver problems. */
  rule?: string;
}

export interface ValidateSceneInput {
  cueSheet: CueSheet;
  utterances: Record<string, UtteranceMeasurement>;
  graph: SceneGraph;
  sceneSpec: SceneSpec;
  sceneId: string;
}

/**
 * A refusal, as a plain class so the stage and its problem list travel together.
 * `stage` names the pass that refused; the problems are that pass's only, never
 * a union of earlier successes and later silence.
 */
export class ValidatorRefusal {
  readonly stage: ValidatorStage;
  readonly problems: ValidatorProblem[];

  constructor(stage: ValidatorStage, problems: ValidatorProblem[]) {
    this.stage = stage;
    this.problems = problems;
  }
}

export type ValidatorResult =
  { ok: true; timeline: Timeline } | { ok: false; refusal: ValidatorRefusal };

/** The cue-level half of `SceneProblem`; `validateCues` emits only these. */
type CueLevelSceneProblem = Extract<SceneProblem, { cueId: string }>;

export function validateScene(input: ValidateSceneInput): ValidatorResult {
  const resolution = resolve({ cueSheet: input.cueSheet, utterances: input.utterances });
  if (!resolution.ok) {
    return { ok: false, refusal: refusalOfProblems('resolve', input.sceneId, resolution.problems) };
  }

  // The ordering pass reads the same sheet and the timeline just resolved; it
  // never re-resolves and returns that timeline unchanged on success.
  const ordering = checkOrdering(
    { cueSheet: input.cueSheet, utterances: input.utterances },
    resolution.timeline,
  );
  if (!ordering.ok) {
    return { ok: false, refusal: refusalOfProblems('ordering', input.sceneId, ordering.problems) };
  }

  const validation = validateCues(input.cueSheet, input.graph, input.sceneSpec);
  if (!validation.ok) {
    return {
      ok: false,
      refusal: new ValidatorRefusal(
        'scene',
        validation.problems.map((problem) => sceneProblem(input.sceneId, problem)),
      ),
    };
  }

  return { ok: true, timeline: resolution.timeline };
}

/** Resolver and ordering problems already carry a cue, a code and a detail. */
function refusalOfProblems(
  stage: 'resolve' | 'ordering',
  sceneId: string,
  problems: ReadonlyArray<ResolutionProblem>,
): ValidatorRefusal {
  return new ValidatorRefusal(
    stage,
    problems.map((problem) => ({ sceneId, ...problem })),
  );
}

/**
 * Attributes one scene problem to its cue and writes the detail the scene stage
 * does not carry. The guard keeps the two spec-level variants (`DUPLICATE_ANCHOR`,
 * `ANCHOR_NOT_FOUND`) out of the cue-level switch; `validateCues` never emits
 * them — they belong to the graph builder in packages/scene — so that arm is
 * defensive and still refuses rather than dropping the problem.
 */
function sceneProblem(sceneId: string, problem: SceneProblem): ValidatorProblem {
  if (!isCueLevelProblem(problem)) {
    return {
      sceneId,
      cueId: sceneId,
      code: problem.code,
      detail: `scene '${sceneId}' was refused as ${problem.code} on anchor '${problem.anchorName}'`,
    };
  }
  return {
    sceneId,
    cueId: problem.cueId,
    code: problem.code,
    detail: detailForSceneProblem(problem),
  };
}

function isCueLevelProblem(problem: SceneProblem): problem is CueLevelSceneProblem {
  return 'cueId' in problem;
}

/**
 * One readable sentence per scene code. `code` and `cueId` are the stage's own;
 * only the missing human-readable half is added here.
 */
function detailForSceneProblem(problem: CueLevelSceneProblem): string {
  const cue = `cue ${problem.cueId}`;
  switch (problem.code) {
    case 'ANCHOR_NOT_IN_GRAPH':
      return `${cue} names anchor '${problem.anchorName}', which the scene graph does not declare`;
    case 'PARAMETER_NOT_DECLARED':
      return `${cue} names parameter '${problem.parameter}', which no manipulable in the scene declares`;
    case 'OBJECT_NOT_IN_SCENE':
      return `${cue} names object '${problem.objectId}', which the scene does not contain`;
    case 'PARAMETER_OUT_OF_RANGE':
      return `${cue} sets '${problem.parameter}' to ${problem.value}, outside the declared range ${problem.min}..${problem.max}`;
    case 'UNKNOWN_PRIMITIVE':
      return `${cue} names primitive '${problem.primitive}', which the primitive registry does not define`;
    default:
      // Unreachable: the cue-level union is closed and every member is above.
      return `${cue} was refused by the scene check`;
  }
}

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CueSheetSchema, type CueSheet } from '@sce/contracts';
import { buildSceneGraph, type SceneGraph } from '@sce/scene/graph';
import { validateCues } from '@sce/scene/validate';
import { checkOrdering, resolve, type UtteranceMeasurement } from '@sce/timeline';

import {
  referenceSceneSpec,
  referenceUtterances,
} from '../../../../../packages/timeline/fixtures/reference-scene.js';

import * as validatorModule from './validate.js';
import { ValidatorRefusal, validateScene, type ValidatorResult } from './validate.js';

// The later stages are spied on without being replaced: each mock delegates to
// the real pass, so a stage that runs really runs. A spy that returned a canned
// success would make "never called" and "called and found nothing" identical.
vi.mock('@sce/timeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sce/timeline')>();
  return {
    ...actual,
    resolve: vi.fn(actual.resolve),
    checkOrdering: vi.fn(actual.checkOrdering),
  };
});

vi.mock('@sce/scene/validate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sce/scene/validate')>();
  return { ...actual, validateCues: vi.fn(actual.validateCues) };
});

// The T16 reference sheet is the fixture this validator is first exercised on.
// Read as bytes and parsed at the boundary, exactly as the pipeline receives it;
// the file is never edited by this test.
function loadReferenceCueSheet(): CueSheet {
  const fileUrl = new URL(
    '../../../../../packages/timeline/fixtures/reference-cue-sheet.json',
    import.meta.url,
  );
  return CueSheetSchema.parse(JSON.parse(readFileSync(fileUrl, 'utf8')));
}

function referenceGraph(): SceneGraph {
  const built = buildSceneGraph(referenceSceneSpec);
  if (!built.ok) {
    throw new Error(
      `buildSceneGraph refused the reference scene: ${JSON.stringify(built.problems)}`,
    );
  }
  return built.graph;
}

const SCENE_ID = 'hot-in-july/s4';
const REFERENCE_SHEET = loadReferenceCueSheet();
const GRAPH = referenceGraph();

// A broken variant is a parsed copy of the reference sheet, never an edit to it.
// `CueSheetSchema` is the boundary, so a variant that drifted from §8.2 fails at
// parse rather than quietly in the validator under test.
function sheetWith(cues: readonly unknown[]): CueSheet {
  return CueSheetSchema.parse({ ...REFERENCE_SHEET, cues });
}

function withoutLookPatch(): CueSheet {
  return sheetWith(REFERENCE_SHEET.cues.filter((cue) => cue.id !== 'c-look-patch'));
}

// Both cues that name the anchor move together: a lookAt on one target does not
// satisfy the point rule for another, so editing only the point would fail at
// ordering and never reach the scene stage.
function withUnknownAnchor(): CueSheet {
  return sheetWith(
    REFERENCE_SHEET.cues.map((cue) =>
      cue.id === 'c-look-patch' || cue.id === 'c-point-patch'
        ? { ...cue, params: { ...cue.params, target: 'moon.patch' } }
        : cue,
    ),
  );
}

// u1 is the utterance every early cue is anchored to; dropping its measurement
// makes those cues unplaceable while u2's cues stay resolvable.
const MEASURED_WITHOUT_U1: Record<string, UtteranceMeasurement> = Object.fromEntries(
  Object.entries(referenceUtterances).filter(([id]) => id !== 'u1'),
);

function validate(
  cueSheet: CueSheet,
  utterances: Record<string, UtteranceMeasurement> = referenceUtterances,
): ValidatorResult {
  return validateScene({
    cueSheet,
    utterances,
    graph: GRAPH,
    sceneSpec: referenceSceneSpec,
    sceneId: SCENE_ID,
  });
}

function refusalOf(result: ValidatorResult): ValidatorRefusal {
  if (result.ok) throw new Error('expected the cue sheet to be refused');
  return result.refusal;
}

/** Mock call order, or infinity so "never called" loses a `<` comparison loudly. */
function callOrder(mocked: { mock: { invocationCallOrder: number[] } }): number {
  return mocked.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY;
}

const REFERENCE_ENTRIES = [
  'c-lock-off-open',
  'c-look-sun',
  'c-light-winter',
  'c-setparam-winter',
  'c-cut-july',
  'c-animate-sun',
  'c-setparam-july',
  'c-look-patch',
  'c-point-patch',
  'c-enable-grab',
  'c-hold-silence',
  'c-lock-off-silence',
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe('validateScene', () => {
  it('returns the reference timeline, in order, with no approximate cue', () => {
    const result = validate(REFERENCE_SHEET);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected the reference sheet to play');
    expect(result.timeline.entries.map((entry) => entry.cueId)).toEqual(REFERENCE_ENTRIES);
    expect(result.timeline.durationMs).toBe(10_900);
    expect(result.timeline.approximateCueIds).toEqual([]);

    // Every stage ran once, in composition order: resolve, then ordering, then
    // the scene check. The reference sheet passes all three.
    expect(vi.mocked(resolve)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(checkOrdering)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(validateCues)).toHaveBeenCalledTimes(1);
    expect(callOrder(vi.mocked(resolve))).toBeLessThan(callOrder(vi.mocked(checkOrdering)));
    expect(callOrder(vi.mocked(checkOrdering))).toBeLessThan(callOrder(vi.mocked(validateCues)));
  });

  it("refuses at 'resolve' with the resolver's code when an utterance is unmeasured", () => {
    const refusal = refusalOf(validate(REFERENCE_SHEET, MEASURED_WITHOUT_U1));

    expect(refusal.stage).toBe('resolve');
    expect(refusal.problems.length).toBeGreaterThan(0);
    expect(refusal.problems.map((problem) => problem.code)).toContain('TIMINGS_MISSING');
    expect(refusal.problems.map((problem) => problem.cueId)).toContain('c-lock-off-open');

    // Fail-fast: the stages after the one that refused never ran.
    expect(vi.mocked(resolve)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(checkOrdering)).not.toHaveBeenCalled();
    expect(vi.mocked(validateCues)).not.toHaveBeenCalled();
  });

  it("refuses at 'ordering' when a point has no lookAt on its target", () => {
    const refusal = refusalOf(validate(withoutLookPatch()));

    expect(refusal.stage).toBe('ordering');
    expect(refusal.problems).toHaveLength(1);
    const [problem] = refusal.problems;
    expect(problem?.code).toBe('POINT_WITHOUT_LOOKAT');
    expect(problem?.cueId).toBe('c-point-patch');
    // Ordering problems already carry a rule name; the validator must not drop it.
    expect(problem?.rule).toBe('look at the target before pointing at it');

    // Resolve ran and passed; only the scene stage was never reached.
    expect(vi.mocked(resolve)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(checkOrdering)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(validateCues)).not.toHaveBeenCalled();
  });

  it("refuses at 'scene' when a target is not an anchor in the graph", () => {
    const refusal = refusalOf(validate(withUnknownAnchor()));

    expect(refusal.stage).toBe('scene');
    expect(refusal.problems).toHaveLength(2);
    expect(refusal.problems.map((problem) => problem.code)).toEqual([
      'ANCHOR_NOT_IN_GRAPH',
      'ANCHOR_NOT_IN_GRAPH',
    ]);
    expect(refusal.problems.map((problem) => problem.cueId)).toEqual([
      'c-look-patch',
      'c-point-patch',
    ]);

    // Both earlier stages ran and found nothing: "ran and passed" is distinct
    // from "never ran", so all three spies must show a call.
    expect(vi.mocked(resolve)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(checkOrdering)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(validateCues)).toHaveBeenCalledTimes(1);
  });

  it('names the cue and the offending anchor in every scene-stage detail', () => {
    const refusal = refusalOf(validate(withUnknownAnchor()));

    for (const problem of refusal.problems) {
      expect(problem.detail).toContain(problem.cueId);
      expect(problem.detail).toContain('moon.patch');
    }
  });

  it("stamps every problem with the sceneId, the stage's own code and a detail", () => {
    const cases = [
      { sheet: REFERENCE_SHEET, utterances: MEASURED_WITHOUT_U1, stage: 'resolve' as const },
      { sheet: withoutLookPatch(), utterances: undefined, stage: 'ordering' as const },
      { sheet: withUnknownAnchor(), utterances: undefined, stage: 'scene' as const },
    ];

    for (const testCase of cases) {
      const refusal = refusalOf(validate(testCase.sheet, testCase.utterances));

      expect(refusal.stage).toBe(testCase.stage);
      expect(refusal.problems.length).toBeGreaterThan(0);
      for (const problem of refusal.problems) {
        expect(problem.sceneId).toBe(SCENE_ID);
        expect(problem.cueId.length).toBeGreaterThan(0);
        expect(problem.code.length).toBeGreaterThan(0);
        expect(problem.detail.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

// Read as text on purpose: the single-scene scope and the no-db/no-graph rules
// are assertions about what this module contains, not about behaviour.
const VALIDATE_SOURCE = readFileSync(
  fileURLToPath(new URL('./validate.ts', import.meta.url)),
  'utf8',
);

const IMPORT_SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;

describe('the validator module', () => {
  it('exposes exactly the refusal type and the one entry point', () => {
    expect(Object.keys(validatorModule).sort()).toEqual(['ValidatorRefusal', 'validateScene']);
  });

  it('imports no database, ledger or platform module and builds no scene graph', () => {
    const specifiers = [...VALIDATE_SOURCE.matchAll(IMPORT_SPECIFIER)].map(
      (match) => match[1] ?? '',
    );

    // A broken extractor would pass the assertion below for the wrong reason.
    expect(specifiers.length).toBeGreaterThan(0);
    const forbidden = specifiers.filter((specifier) =>
      /(^|\/)db(\/|$)|drizzle|ledger|platform/.test(specifier),
    );
    expect(forbidden).toEqual([]);

    // The graph is an input: this module constructs none, knows no lesson, and
    // has no loop over scenes because T25 owns iteration.
    expect(VALIDATE_SOURCE).not.toMatch(/buildSceneGraph|LessonPlan|plan\.scenes/);
    expect(VALIDATE_SOURCE).not.toMatch(/\.scenes\b/);
    expect(VALIDATE_SOURCE).not.toMatch(/\bfor\s*\(/);
  });
});

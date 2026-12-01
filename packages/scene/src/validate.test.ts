import { describe, expect, it } from 'vitest';
import {
  CueSheetSchema,
  SceneSpecSchema,
  type Cue,
  type CueSheet,
  type SceneSpec,
} from '@sce/contracts';
import { sceneSpecFixture } from '../fixtures/scene-spec.js';
import { buildSceneGraph, type SceneGraph, type SceneProblem } from './graph.js';
import { validateCues } from './validate.js';

// Parsed, not cast: a fixture that does not satisfy the contract is not a spec,
// and the schema is the only place the shape is stated.
const fixtureSpec = SceneSpecSchema.parse(sceneSpecFixture);

/** The success arm of buildSceneGraph; a refusal here is the fixture's fault. */
function graphOf(spec: SceneSpec): SceneGraph {
  const result = buildSceneGraph(spec);
  if (!result.ok) {
    throw new Error(`buildSceneGraph refused the fixture: ${JSON.stringify(result.problems)}`);
  }
  return result.graph;
}

/**
 * Every sheet goes through CueSheetSchema, so a helper that drifted from §8.2
 * fails at parse rather than quietly in the validator under test.
 */
function sheetOf(cues: readonly unknown[]): CueSheet {
  return CueSheetSchema.parse({
    schemaVersion: 1,
    sceneId: 'hot-in-july/s4',
    utterances: [{ id: 'u4', text: 'Same sunlight, same amount.', voiceId: 'teacher.maya' }],
    cues,
  });
}

/** The refusal arm, so every rejection test asserts on the problem list itself. */
function problemsOf(result: ReturnType<typeof validateCues>): readonly SceneProblem[] {
  if (result.ok) {
    throw new Error('expected the cue sheet to be refused');
  }
  return result.problems;
}

const wordZero = { utteranceId: 'u4', wordIndex: 0 };

describe('validateCues', () => {
  it('accepts a sheet whose anchors, objects and parameters are all declared', () => {
    // The last four cues fall through the validator's `default:` arm: camera,
    // light and hold primitives address nothing in the scene, so an arm that
    // over-rejected would refuse a legal sheet here rather than in production.
    const sheet = sheetOf([
      {
        id: 'c1',
        track: 'teacher',
        primitive: 'teacher.lookAt',
        params: { target: 'earth.patch' },
        at: wordZero,
      },
      {
        id: 'c2',
        track: 'teacher',
        primitive: 'teacher.point',
        params: { hand: 'right', target: 'earth.patch' },
        at: wordZero,
      },
      {
        id: 'c3',
        track: 'scene',
        primitive: 'scene.setParam',
        params: { parameter: 'sunElevationDeg', value: 45 },
        at: wordZero,
      },
      {
        id: 'c4',
        track: 'scene',
        primitive: 'scene.animateParam',
        params: { parameter: 'sunElevationDeg', from: 0, to: 90, durationMs: 800 },
        at: wordZero,
      },
      {
        id: 'c5',
        track: 'learner',
        primitive: 'learner.enableGrab',
        params: { objectId: 'earth', parameter: 'sunElevationDeg' },
        at: wordZero,
      },
      {
        id: 'c6',
        track: 'camera',
        primitive: 'camera.lockOff',
        params: { framing: 'wideSideProfile' },
        at: wordZero,
        motivation: 'hold the frame so the two patches can be compared',
      },
      {
        id: 'c7',
        track: 'camera',
        primitive: 'camera.cut',
        params: { framing: 'closeUpFace' },
        at: { utteranceId: 'u4', wordIndex: 1 },
        motivation: 'cut to the teacher for the question',
      },
      {
        id: 'c8',
        track: 'light',
        primitive: 'light.keyFromSun',
        params: { sunElevationDeg: 45 },
        at: { utteranceId: 'u4', wordIndex: 2 },
      },
      {
        id: 'c9',
        track: 'learner',
        primitive: 'learner.holdSilence',
        params: { ms: 2000 },
        at: { offsetMs: 0 },
      },
    ]);

    expect(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec)).toEqual({
      ok: true,
      cueSheet: sheet,
    });
  });

  it('rejects a lookAt whose target is not in the graph, naming cue and anchor', () => {
    const sheet = sheetOf([
      {
        id: 'c1',
        track: 'teacher',
        primitive: 'teacher.lookAt',
        params: { target: 'earth.pole' },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'ANCHOR_NOT_IN_GRAPH', cueId: 'c1', anchorName: 'earth.pole' },
    ]);
  });

  it('rejects a point whose target is not in the graph, naming cue and anchor', () => {
    const sheet = sheetOf([
      {
        id: 'c7',
        track: 'teacher',
        primitive: 'teacher.point',
        params: { hand: 'left', target: 'sun.core' },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'ANCHOR_NOT_IN_GRAPH', cueId: 'c7', anchorName: 'sun.core' },
    ]);
  });

  it('rejects a setParam whose parameter is not declared, naming cue and parameter', () => {
    // axisTiltDeg is a legal parameter name (Q10) that this spec never declares.
    const sheet = sheetOf([
      {
        id: 'c1',
        track: 'scene',
        primitive: 'scene.setParam',
        params: { parameter: 'axisTiltDeg', value: 23.4 },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'PARAMETER_NOT_DECLARED', cueId: 'c1', parameter: 'axisTiltDeg' },
    ]);
  });

  it('rejects a setParam below the declared minimum', () => {
    const sheet = sheetOf([
      {
        id: 'c1',
        track: 'scene',
        primitive: 'scene.setParam',
        params: { parameter: 'sunElevationDeg', value: -1 },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'c1',
        parameter: 'sunElevationDeg',
        value: -1,
        min: 0,
        max: 90,
      },
    ]);
  });

  it('rejects a setParam above the declared maximum', () => {
    const sheet = sheetOf([
      {
        id: 'c1',
        track: 'scene',
        primitive: 'scene.setParam',
        params: { parameter: 'sunElevationDeg', value: 91 },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'c1',
        parameter: 'sunElevationDeg',
        value: 91,
        min: 0,
        max: 90,
      },
    ]);
  });

  it('rejects an animateParam whose parameter is not declared', () => {
    const sheet = sheetOf([
      {
        id: 'c2',
        track: 'scene',
        primitive: 'scene.animateParam',
        params: { parameter: 'orbitSpeed', from: 10, to: 20, durationMs: 500 },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'PARAMETER_NOT_DECLARED', cueId: 'c2', parameter: 'orbitSpeed' },
    ]);
  });

  it('rejects an animateParam whose from is outside the declared range', () => {
    const sheet = sheetOf([
      {
        id: 'c3',
        track: 'scene',
        primitive: 'scene.animateParam',
        params: { parameter: 'sunElevationDeg', from: -5, to: 30, durationMs: 500 },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'c3',
        parameter: 'sunElevationDeg',
        value: -5,
        min: 0,
        max: 90,
      },
    ]);
  });

  it('rejects an animateParam whose to is outside the declared range', () => {
    const sheet = sheetOf([
      {
        id: 'c4',
        track: 'scene',
        primitive: 'scene.animateParam',
        params: { parameter: 'sunElevationDeg', from: 30, to: 120, durationMs: 500 },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'c4',
        parameter: 'sunElevationDeg',
        value: 120,
        min: 0,
        max: 90,
      },
    ]);
  });

  it('reports one out-of-range problem per animateParam endpoint, from before to', () => {
    // Both ends outside: a single problem, or two reported to-before-from, would
    // each pass the one-endpoint tests above.
    const sheet = sheetOf([
      {
        id: 'c5',
        track: 'scene',
        primitive: 'scene.animateParam',
        params: { parameter: 'sunElevationDeg', from: -5, to: 120, durationMs: 500 },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'c5',
        parameter: 'sunElevationDeg',
        value: -5,
        min: 0,
        max: 90,
      },
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'c5',
        parameter: 'sunElevationDeg',
        value: 120,
        min: 0,
        max: 90,
      },
    ]);
  });

  it('accepts an animateParam whose endpoints are inside the range', () => {
    // Both endpoints sit exactly on a boundary: an exclusive comparison, or a
    // strict inequality, fails here.
    const sheet = sheetOf([
      {
        id: 'c6',
        track: 'scene',
        primitive: 'scene.animateParam',
        params: { parameter: 'sunElevationDeg', from: 0, to: 90, durationMs: 800 },
        at: wordZero,
      },
    ]);

    expect(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec).ok).toBe(true);
  });

  it('rejects an enableGrab whose parameter is not declared', () => {
    const sheet = sheetOf([
      {
        id: 'c8',
        track: 'learner',
        primitive: 'learner.enableGrab',
        params: { objectId: 'earth', parameter: 'axisTiltDeg' },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'PARAMETER_NOT_DECLARED', cueId: 'c8', parameter: 'axisTiltDeg' },
    ]);
  });

  it('rejects an enableGrab whose object is not in the scene, naming cue and object', () => {
    const sheet = sheetOf([
      {
        id: 'c9',
        track: 'learner',
        primitive: 'learner.enableGrab',
        params: { objectId: 'moon', parameter: 'sunElevationDeg' },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'OBJECT_NOT_IN_SCENE', cueId: 'c9', objectId: 'moon' },
    ]);
  });

  it('accepts an enableGrab with a declared object and parameter', () => {
    const sheet = sheetOf([
      {
        id: 'c10',
        track: 'learner',
        primitive: 'learner.enableGrab',
        params: { objectId: 'patch', parameter: 'sunElevationDeg' },
        at: wordZero,
      },
    ]);

    expect(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec).ok).toBe(true);
  });

  it("reports the grab's object before its parameter when both are wrong", () => {
    // One cue, two defects: the object is absent from the spec's scene and the
    // parameter is a legal name (Q10) this spec never declares. Swapping the two
    // checks in validate.ts leaves both cues' problems intact but reorders this
    // list, so the exact sequence is what is asserted, not just membership.
    const sheet = sheetOf([
      {
        id: 'c15',
        track: 'learner',
        primitive: 'learner.enableGrab',
        params: { objectId: 'moon', parameter: 'axisTiltDeg' },
        at: wordZero,
      },
    ]);

    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'OBJECT_NOT_IN_SCENE', cueId: 'c15', objectId: 'moon' },
      { code: 'PARAMETER_NOT_DECLARED', cueId: 'c15', parameter: 'axisTiltDeg' },
    ]);
  });

  it('reads the bounds from the spec, not from a constant', () => {
    // [10, 20] rather than the fixture's [0, 90]: 9 and 15 are accepted by the
    // fixture's own range, so only a validator that reads this entry separates them.
    const tiltSpec = SceneSpecSchema.parse({
      ...sceneSpecFixture,
      manipulables: [
        {
          parameter: 'axisTiltDeg',
          min: 10,
          max: 20,
          default: 15,
          unit: 'deg',
          affordance: 'slider',
        },
      ],
    });
    const graph = graphOf(tiltSpec);
    const setParam = (id: string, value: number) => ({
      id,
      track: 'scene',
      primitive: 'scene.setParam',
      params: { parameter: 'axisTiltDeg', value },
      at: wordZero,
    });

    const accepted = sheetOf([setParam('c11', 15)]);
    expect(validateCues(accepted, graph, tiltSpec)).toEqual({ ok: true, cueSheet: accepted });

    const rejected = sheetOf([setParam('c12', 9)]);
    expect(problemsOf(validateCues(rejected, graph, tiltSpec))).toEqual([
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'c12',
        parameter: 'axisTiltDeg',
        value: 9,
        min: 10,
        max: 20,
      },
    ]);
  });

  it('rejects an unknown primitive before reading its params', () => {
    // The parse boundary normally makes this unreachable: CueSheetSchema's
    // superRefine refuses an id outside the closed nine and names it. This cast is
    // the only way to hand the validator a cue the contract already forbids, and
    // it is what proves the registry is consulted before params are read — a
    // validator that read them first would either throw on a shape it does not
    // know or report an anchor this cue never claimed. Mirrors T10's wordIndex
    // probe. Never `any`.
    const parsed = sheetOf([
      {
        id: 'c13',
        track: 'camera',
        primitive: 'camera.lockOff',
        params: { framing: 'wideSideProfile' },
        at: wordZero,
        motivation: 'hold the frame so the two patches can be compared',
      },
    ]);
    const [authored] = parsed.cues;
    if (authored === undefined) {
      throw new Error('the parsed sheet lost its cue');
    }
    const smuggled = {
      ...authored,
      primitive: 'holo.spin',
      params: { target: 'no.such.anchor', hand: 'tentacle' },
    } as unknown as Cue;
    const sheet: CueSheet = { ...parsed, cues: [smuggled] };

    // The whole list, so an anchor or range problem sneaking in from params fails.
    expect(problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec))).toEqual([
      { code: 'UNKNOWN_PRIMITIVE', cueId: 'c13', primitive: 'holo.spin' },
    ]);
  });

  it('orders problems by the cue position in the sheet, not by its id', () => {
    const sheet = sheetOf([
      {
        id: 'z-first',
        track: 'teacher',
        primitive: 'teacher.point',
        params: { hand: 'left', target: 'earth.pole' },
        at: wordZero,
      },
      {
        id: 'a-second',
        track: 'scene',
        primitive: 'scene.setParam',
        params: { parameter: 'sunElevationDeg', value: 400 },
        at: wordZero,
      },
    ]);

    const problems = problemsOf(validateCues(sheet, graphOf(fixtureSpec), fixtureSpec));

    // Matched, not read: the union's two graph codes carry no cueId, so
    // `problems[0].cueId` does not typecheck without narrowing.
    expect(problems[0]).toMatchObject({ cueId: 'z-first' });
    expect(problems).toEqual([
      { code: 'ANCHOR_NOT_IN_GRAPH', cueId: 'z-first', anchorName: 'earth.pole' },
      {
        code: 'PARAMETER_OUT_OF_RANGE',
        cueId: 'a-second',
        parameter: 'sunElevationDeg',
        value: 400,
        min: 0,
        max: 90,
      },
    ]);
  });

  it('returns the same cue sheet on success', () => {
    const sheet = sheetOf([
      {
        id: 'c14',
        track: 'teacher',
        primitive: 'teacher.lookAt',
        params: { target: 'sun' },
        at: wordZero,
      },
    ]);

    const result = validateCues(sheet, graphOf(fixtureSpec), fixtureSpec);

    if (!result.ok) {
      throw new Error('expected the sheet to be accepted');
    }
    // Identity, not deep equality: a pass that re-parsed or rebuilt the sheet
    // would hand back a different object than the caller's.
    expect(result.cueSheet).toBe(sheet);
  });
});

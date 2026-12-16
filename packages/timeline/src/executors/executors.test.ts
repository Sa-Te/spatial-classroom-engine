import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PrimitiveIdSchema } from '@sce/contracts';
import type { AnchorRef, SceneGraph } from '@sce/scene/graph';
import { REFERENCE_OBJECT_HEIGHT_M, shadowLengthM } from '@sce/scene/physics';
import { executorFor, type ExecutorContext, type ExecutorTable } from '../executor.js';
import type { TimelineEntry } from '../timeline.js';
import type { WorldState } from '../world.js';
import * as executors from './index.js';
import { executorTable } from './index.js';

// The executors are pure transforms over one world (docs/TECHNICAL_DESIGN.md §10.5).
// Each primitive gets one golden that compares the WHOLE resulting world, so an
// executor that clobbers a track it does not own fails even when its own field is
// right. The input world carries non-default values in every track for the same
// reason.

const NOW_MS = 12_400;

// Read-only views: nothing in these tests can mutate the graph a context holds.
const anchors: ReadonlyMap<string, AnchorRef> = new Map<string, AnchorRef>();
const sceneGraph: SceneGraph = { anchors };
const ctx: ExecutorContext = { sceneGraph, nowMs: NOW_MS };

function baseWorld(): WorldState {
  return {
    atMs: 5_000,
    camera: { framing: 'wideSideProfile', targetAnchor: 'earth.axis' },
    teacher: { lookTarget: 'sun', pointTarget: 'earth.patch', hand: 'left' },
    scene: { params: { axisTiltDeg: 23.4, orbitSpeed: 0.5 } },
    light: { sunElevationDeg: 12, shadowLengthM: shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 12) },
    learner: { grab: { objectId: 'earth', parameter: 'orbitSpeed' }, silenceUntilMs: 7_000 },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

interface Golden {
  readonly name: string;
  readonly entry: TimelineEntry;
  readonly input: WorldState;
  readonly expected: WorldState;
}

/**
 * Builds a golden with the whole world spelled out: the input, with `atMs` moved
 * to the frame instant and only the named tracks replaced. Everything not named
 * stays exactly as the input had it, which is what catches a clobber.
 */
function golden(
  name: string,
  entry: TimelineEntry,
  input: WorldState,
  patch: Partial<Omit<WorldState, 'atMs'>>,
): Golden {
  // Clone and freeze per case (T29 reviewer obligation): the module-level base
  // world is mutable and shared, so handing it to a golden would let one case
  // contaminate the next through a mutation the freeze test never sees.
  const caseInput = deepFreeze(structuredClone(input));
  return { name, entry, input: caseInput, expected: { ...caseInput, atMs: NOW_MS, ...patch } };
}

const base = baseWorld();
const unlit: WorldState = { ...base, light: { sunElevationDeg: null, shadowLengthM: null } };

const goldens: readonly Golden[] = [
  golden(
    'camera.lockOff sets the framing and leaves targetAnchor alone',
    {
      cueId: 'c-lock-off',
      atMs: 1_000,
      primitive: 'camera.lockOff',
      params: { framing: 'mediumFront' },
      track: 'camera',
      durationMs: 0,
      approximate: false,
    },
    base,
    { camera: { framing: 'mediumFront', targetAnchor: base.camera.targetAnchor } },
  ),
  golden(
    'camera.cut sets the framing and leaves targetAnchor alone',
    {
      cueId: 'c-cut',
      atMs: 2_000,
      primitive: 'camera.cut',
      params: { framing: 'closeUpFace' },
      track: 'camera',
      durationMs: 0,
      approximate: false,
    },
    base,
    { camera: { framing: 'closeUpFace', targetAnchor: base.camera.targetAnchor } },
  ),
  golden(
    'teacher.lookAt moves the gaze only',
    {
      cueId: 'c-look',
      atMs: 200,
      primitive: 'teacher.lookAt',
      params: { target: 'earth.axis' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    },
    base,
    { teacher: { ...base.teacher, lookTarget: 'earth.axis' } },
  ),
  golden(
    'teacher.point sets the point target and the hand together',
    {
      cueId: 'c-point',
      atMs: 300,
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.axis' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    },
    base,
    { teacher: { ...base.teacher, pointTarget: 'earth.axis', hand: 'right' } },
  ),
  golden(
    'scene.setParam writes one parameter, keeping the others',
    {
      cueId: 'c-set',
      atMs: 900,
      primitive: 'scene.setParam',
      params: { parameter: 'axisTiltDeg', value: 41 },
      track: 'scene',
      durationMs: 0,
      approximate: false,
    },
    base,
    { scene: { params: { ...base.scene.params, axisTiltDeg: 41 } } },
  ),
  golden(
    'scene.animateParam interpolates from the entry instant to the midpoint',
    {
      cueId: 'c-animate',
      // nowMs - atMs = 1,000 of the 2,000 ms animation: the midpoint.
      atMs: 11_400,
      primitive: 'scene.animateParam',
      params: { parameter: 'orbitSpeed', from: 0, to: 2, durationMs: 2_000 },
      track: 'scene',
      durationMs: 2_000,
      approximate: false,
    },
    base,
    { scene: { params: { ...base.scene.params, orbitSpeed: 1 } } },
  ),
  golden(
    'light.keyFromSun replaces a null elevation with the cue number',
    {
      cueId: 'c-light',
      atMs: 400,
      primitive: 'light.keyFromSun',
      params: { sunElevationDeg: 35 },
      track: 'light',
      durationMs: 0,
      approximate: false,
    },
    unlit,
    {
      light: {
        sunElevationDeg: 35,
        shadowLengthM: shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 35),
      },
    },
  ),
  golden(
    'learner.holdSilence sets silenceUntilMs from the entry instant and ms',
    {
      cueId: 'c-hold',
      atMs: 3_000,
      primitive: 'learner.holdSilence',
      params: { ms: 1_500 },
      track: 'learner',
      durationMs: 1_500,
      approximate: false,
    },
    base,
    { learner: { ...base.learner, silenceUntilMs: 4_500 } },
  ),
  golden(
    'learner.enableGrab sets grab to the object and parameter',
    {
      cueId: 'c-grab',
      atMs: 600,
      primitive: 'learner.enableGrab',
      params: { objectId: 'sun', parameter: 'axisTiltDeg' },
      track: 'learner',
      durationMs: 0,
      approximate: false,
    },
    base,
    { learner: { ...base.learner, grab: { objectId: 'sun', parameter: 'axisTiltDeg' } } },
  ),
];

describe('the nine executors', () => {
  it('has one executor for every primitive id, so the table is total at runtime too', () => {
    expect(Object.keys(executorTable).sort()).toEqual([...PrimitiveIdSchema.options].sort());
  });

  it('exposes exactly the executor table and nothing else at runtime', () => {
    expect(Object.keys(executors)).toEqual(['executorTable']);
  });

  it.each(goldens)('$name', ({ entry, input, expected }) => {
    expect(executorTable[entry.primitive](entry, input, ctx)).toEqual(expected);
  });
});

// T29's spread obligation, made testable: a later cue on a different track must
// not lose the light fields. A rebuild of `light` in the pre-T36 shape
// `{ sunElevationDeg }` fails this test with `shadowLengthM` undefined.
describe('a later cue spreads the sub-objects instead of rebuilding them', () => {
  const lit: TimelineEntry = {
    cueId: 'c-light',
    atMs: 400,
    primitive: 'light.keyFromSun',
    params: { sunElevationDeg: 35 },
    track: 'light',
    durationMs: 0,
    approximate: false,
  };
  const setParam: TimelineEntry = {
    cueId: 'c-set',
    atMs: 900,
    primitive: 'scene.setParam',
    params: { parameter: 'axisTiltDeg', value: 41 },
    track: 'scene',
    durationMs: 0,
    approximate: false,
  };

  it('keeps both light fields through a later scene.setParam', () => {
    const afterLight = executorTable['light.keyFromSun'](lit, baseWorld(), ctx);
    const afterScene = executorTable['scene.setParam'](setParam, afterLight, ctx);

    expect(afterScene.scene.params.axisTiltDeg).toBe(41);
    expect(afterScene.scene.params.orbitSpeed).toBe(0.5);
    expect(afterScene.light.sunElevationDeg).toBe(35);
    expect(afterScene.light.shadowLengthM).toBeCloseTo(
      shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 35),
      6,
    );
  });
});

// The one invariant the two light fields must never break, checked after every
// golden's executor has run: null elevation and null shadow travel together, and
// a real elevation always carries its derived length.
describe('the derived shadow is never inconsistent with its elevation', () => {
  it.each(goldens)('$name leaves light consistent', ({ entry, input }) => {
    const world = executorTable[entry.primitive](entry, input, ctx);
    const { sunElevationDeg, shadowLengthM: derivedM } = world.light;

    if (sunElevationDeg === null) {
      expect(derivedM).toBeNull();
      return;
    }
    expect(derivedM).not.toBeNull();
    expect(derivedM).toBeCloseTo(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, sunElevationDeg), 6);
  });
});

describe('scene.animateParam five instants', () => {
  const entry: TimelineEntry = {
    cueId: 'c-anim',
    atMs: 1_000,
    primitive: 'scene.animateParam',
    params: { parameter: 'axisTiltDeg', from: 10, to: 40, durationMs: 2_000 },
    track: 'scene',
    durationMs: 2_000,
    approximate: false,
  };

  function animate(nowMs: number): number | undefined {
    const world = executorTable['scene.animateParam'](entry, baseWorld(), { ...ctx, nowMs });
    return world.scene.params.axisTiltDeg;
  }

  const instants: ReadonlyArray<readonly [string, number, number]> = [
    ['before the window, holds from', 999, 10],
    ['at atMs, exactly from', 1_000, 10],
    ['at the midpoint, the linear mid', 2_000, 25],
    ['at atMs + durationMs, exactly to', 3_000, 40],
    ['after the window, holds to', 9_999, 40],
  ];

  it.each(instants)('%s', (_label, nowMs, value) => {
    expect(animate(nowMs)).toBe(value);
  });
});

describe('each executor returns a new world and leaves a frozen input intact', () => {
  // Nine cases, one per executor: a shared check would let one executor's
  // mutation hide behind another's clean run.
  it.each(goldens)('$name', ({ entry, input, expected }) => {
    // The frozen world is the PRE-apply input, not the expected result: cloning
    // `expected` let a no-op executor return its own argument and still pass
    // (T29 reviewer obligation).
    const frozen = deepFreeze(structuredClone(input));
    const before = structuredClone(frozen);

    const result = executorTable[entry.primitive](entry, frozen, ctx);

    expect(result).toEqual(expected);
    expect(result).not.toBe(frozen);
    expect(result.atMs).toBe(NOW_MS);
    expect(frozen).toEqual(before);
  });

  it('still throws when an executor writes to the frozen world, so the check can fail', () => {
    const frozen = deepFreeze(baseWorld());
    const mutator = (world: WorldState): WorldState => {
      (world as { atMs: number }).atMs = 1;
      return world;
    };

    expect(() => mutator(frozen)).toThrow();
    expect(frozen.atMs).toBe(5_000);
  });
});

describe('the programmer-error guard in each executor', () => {
  // Unreachable through the table (it pairs each key with its own function), so
  // this is the only way to exercise it: an entry from another primitive must
  // throw rather than let one branch read another primitive's params.
  const cases = PrimitiveIdSchema.options.map(
    (primitive) =>
      [
        primitive,
        executorTable[primitive],
        goldens.find((item) => item.entry.primitive !== primitive),
      ] as const,
  );

  it.each(cases)('%s refuses an entry for a different primitive', (primitive, executor, wrong) => {
    if (wrong === undefined) throw new Error('no mismatched golden to use');
    expect(() => executor(wrong.entry, baseWorld(), ctx)).toThrow(wrong.entry.primitive);
    expect(primitive).not.toBe(wrong.entry.primitive);
  });
});

describe('executorFor keeps the refusal as the defensive path', () => {
  it('returns EXECUTOR_MISSING and the id when a table lacks that id', () => {
    // The total type forbids a partial table, so this disclosed cast is the only
    // way to reach the branch; it must still name the code and the primitive.
    const emptyTable = {} as ExecutorTable;

    const lookup = executorFor('teacher.point', emptyTable);

    expect(lookup.ok).toBe(false);
    if (lookup.ok) throw new Error('an empty table produced an executor');
    expect(lookup.code).toBe('EXECUTOR_MISSING');
    expect(lookup.primitive).toBe('teacher.point');
  });
});

// A separate, non-vacuous scan of the six executor sources. This is not a second
// I/O purity test: purity.test.ts already forbids clocks, fetch and fs across src.
const EXECUTOR_SOURCES = [
  'camera.ts',
  'teacher.ts',
  'scene.ts',
  'light.ts',
  'learner.ts',
  'index.ts',
] as const;

const executorSources = EXECUTOR_SOURCES.map((name) => {
  const source = readFileSync(new URL(name, new URL('.', import.meta.url)), 'utf8');
  return [name, source] as const;
});

function importsOf(source: string): string[] {
  const specifiers: string[] = [];
  const pattern = /\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier !== undefined) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

function isForbidden(specifier: string): boolean {
  const cleaned = specifier.trim();
  return (
    cleaned === 'three' ||
    cleaned.startsWith('@react-three/') ||
    cleaned === 'react' ||
    cleaned === 'drizzle-orm' ||
    cleaned === 'pg' ||
    cleaned === 'postgres' ||
    cleaned.split('/').includes('db') ||
    cleaned === '@sce/scene' ||
    // The shadow helper is pure and shared with the light executor; its siblings
    // stay forbidden (T36's amendment to the T29 scan).
    (cleaned.startsWith('@sce/scene/') && cleaned !== '@sce/scene/physics') ||
    cleaned === './ordering.js' ||
    cleaned === '../ordering.js'
  );
}

describe('the six executor sources', () => {
  it('were all read, so the scan cannot pass vacuously', () => {
    expect(executorSources.map(([name]) => name)).toEqual([...EXECUTOR_SOURCES]);
    for (const [name, source] of executorSources) {
      expect(source.length, `${name} was read`).toBeGreaterThan(0);
      expect(source, `${name} exports a symbol`).toContain('export');
    }
  });

  it('import no renderer, database, graph/validate, React or ordering module', () => {
    for (const [name, source] of executorSources) {
      const bad = importsOf(source).filter(isForbidden);
      expect(bad, `${name} imports ${bad.join(', ')}`).toEqual([]);
    }
  });

  it('allows exactly @sce/scene/physics and rejects every other scene specifier', () => {
    expect(isForbidden('@sce/scene/physics')).toBe(false);
    for (const sibling of ['@sce/scene', '@sce/scene/graph', '@sce/scene/validate']) {
      expect(isForbidden(sibling), `${sibling} must stay forbidden`).toBe(true);
    }
  });
});

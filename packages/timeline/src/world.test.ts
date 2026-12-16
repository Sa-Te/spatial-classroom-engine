import { describe, expect, expectTypeOf, it } from 'vitest';
import type { AxisParameter, CameraFraming, Manipulable, SceneSpec } from '@sce/contracts';
import { REFERENCE_OBJECT_HEIGHT_M, shadowLengthM } from '@sce/scene/physics';
import { applyManipulable, createInitialWorld, type WorldState } from './world.js';

function manipulable(parameter: AxisParameter, value: number): Manipulable {
  return { parameter, min: 0, max: 100, default: value, unit: 'unit', affordance: 'grab' };
}

function spec(manipulables: readonly Manipulable[]): SceneSpec {
  return {
    schemaVersion: 1,
    sceneId: 'solar-system',
    anchors: ['sun', 'earth.patch'],
    objects: [],
    lights: [{ id: 'sun', kind: 'sun' }],
    manipulables: [...manipulables],
  };
}

// Specs whose axisTiltDeg defaults differ, and where specB omits orbitSpeed and
// sunElevationDeg entirely, so the params must follow the spec. specC declares a
// sunElevationDeg manipulable, which seeds the light instead of leaving it unlit.
function specA(): SceneSpec {
  return spec([manipulable('axisTiltDeg', 23.4), manipulable('orbitSpeed', 1)]);
}

function specB(): SceneSpec {
  return spec([manipulable('axisTiltDeg', 10)]);
}

const SUN_DEFAULT_DEG = 30;

function specC(): SceneSpec {
  return spec([manipulable('axisTiltDeg', 23.4), manipulable('sunElevationDeg', SUN_DEFAULT_DEG)]);
}

// Freezes every nested object, so a mutating createInitialWorld throws instead of
// silently editing the caller's spec.
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

describe('WorldState shape', () => {
  it('has exactly the six top-level keys, so no position field can slip in', () => {
    expectTypeOf<keyof WorldState>().toEqualTypeOf<
      'atMs' | 'camera' | 'teacher' | 'scene' | 'light' | 'learner'
    >();
  });

  it('pins every nested object key set, including the grab payload', () => {
    expectTypeOf<keyof WorldState['camera']>().toEqualTypeOf<'framing' | 'targetAnchor'>();
    expectTypeOf<keyof WorldState['teacher']>().toEqualTypeOf<
      'lookTarget' | 'pointTarget' | 'hand'
    >();
    expectTypeOf<keyof WorldState['scene']>().toEqualTypeOf<'params'>();
    expectTypeOf<keyof WorldState['light']>().toEqualTypeOf<'sunElevationDeg' | 'shadowLengthM'>();
    expectTypeOf<keyof WorldState['learner']>().toEqualTypeOf<'grab' | 'silenceUntilMs'>();
    expectTypeOf<keyof NonNullable<WorldState['learner']['grab']>>().toEqualTypeOf<
      'objectId' | 'parameter'
    >();
  });

  it('carries no vector, position or renderer type and is readonly throughout', () => {
    expectTypeOf<WorldState['camera']['framing']>().toEqualTypeOf<CameraFraming | null>();
    expectTypeOf<WorldState['light']['sunElevationDeg']>().toEqualTypeOf<number | null>();
    expectTypeOf<WorldState['light']['shadowLengthM']>().toEqualTypeOf<number | null>();
    expectTypeOf<WorldState['atMs']>().toEqualTypeOf<number>();
    type Mutable<T> = { -readonly [K in keyof T]: T[K] };
    // If any top-level field lost `readonly`, WorldState would equal its mutable map.
    expectTypeOf<WorldState>().not.toEqualTypeOf<Mutable<WorldState>>();
  });
});

describe('createInitialWorld', () => {
  it('starts every track empty and the light unlit', () => {
    const world = createInitialWorld(specA());

    expect(world.atMs).toBe(0);
    expect(world.camera).toEqual({ framing: null, targetAnchor: null });
    expect(world.teacher).toEqual({ lookTarget: null, pointTarget: null, hand: null });
    expect(world.learner).toEqual({ grab: null, silenceUntilMs: 0 });
    // A spec with no sunElevationDeg manipulable leaves both fields null, never
    // 0 or 45: elevation is cue-owned (§9, §12.1).
    expect(world.light.sunElevationDeg).toBeNull();
    expect(world.light.shadowLengthM).toBeNull();
  });

  it('seeds the light from a sunElevationDeg manipulable default, via the helper', () => {
    const light = createInitialWorld(specC()).light;

    expect(light.sunElevationDeg).toBe(SUN_DEFAULT_DEG);
    expect(light.shadowLengthM).toBeCloseTo(
      shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, SUN_DEFAULT_DEG),
      6,
    );
    expect(light.shadowLengthM).toBeCloseTo(1.732, 3);
  });

  it('seeds scene.params from each manipulable default', () => {
    expect(createInitialWorld(specA()).scene.params).toEqual({
      axisTiltDeg: 23.4,
      orbitSpeed: 1,
    });
  });

  it('takes defaults from the spec, not a constant: two specs differ', () => {
    const a = createInitialWorld(specA()).scene.params;
    const b = createInitialWorld(specB()).scene.params;

    expect(a).not.toEqual(b);
    expect(a.axisTiltDeg).toBe(23.4);
    expect(b.axisTiltDeg).toBe(10);
  });

  it('leaves a parameter absent when the spec does not declare it', () => {
    const params = createInitialWorld(specB()).scene.params;

    expect('orbitSpeed' in params).toBe(false);
    expect('sunElevationDeg' in params).toBe(false);
    expect(params.orbitSpeed).toBeUndefined();
  });

  it('does not mutate the scene spec', () => {
    const frozenSpec = deepFreeze(specA());
    const before = structuredClone(specA());

    expect(() => createInitialWorld(frozenSpec)).not.toThrow();
    expect(frozenSpec).toEqual(before);
  });
});

describe('applyManipulable', () => {
  it('writes the exact value the control sent, as a new world', () => {
    const world = createInitialWorld(specC());

    const next = applyManipulable(world, 'axisTiltDeg', 41);

    expect(next).not.toBe(world);
    expect(next.scene.params.axisTiltDeg).toBe(41);
    expect(next.scene.params.sunElevationDeg).toBe(SUN_DEFAULT_DEG);
    expect(world.scene.params.axisTiltDeg).toBe(23.4);
  });

  it('leaves the light alone for a parameter that is not the sun', () => {
    const world = createInitialWorld(specC());
    const lightBefore = world.light;

    const next = applyManipulable(world, 'orbitSpeed', 0.25);

    expect(next.scene.params.orbitSpeed).toBe(0.25);
    expect(next.light).toEqual(lightBefore);
    expect(next.light.shadowLengthM).toBeCloseTo(
      shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, SUN_DEFAULT_DEG),
      6,
    );
  });

  it('moves both light fields together for sunElevationDeg', () => {
    const world = createInitialWorld(specC());

    const next = applyManipulable(world, 'sunElevationDeg', 60);

    expect(next.scene.params.sunElevationDeg).toBe(60);
    expect(next.light.sunElevationDeg).toBe(60);
    expect(next.light.shadowLengthM).toBeCloseTo(0.577, 3);
  });

  it('does not mutate a frozen world, so the store can hand it its snapshot', () => {
    const frozen = deepFreeze(createInitialWorld(specC()));
    const before = structuredClone(frozen);

    expect(() => applyManipulable(frozen, 'sunElevationDeg', 80)).not.toThrow();
    expect(frozen).toEqual(before);
  });

  it('accepts the full declared range at both ends without inventing a clamp', () => {
    const world = createInitialWorld(specC());

    expect(applyManipulable(world, 'sunElevationDeg', 1).light.shadowLengthM).toBeCloseTo(57.29, 2);
    expect(applyManipulable(world, 'sunElevationDeg', 90).light.shadowLengthM).toBe(0);
  });
});

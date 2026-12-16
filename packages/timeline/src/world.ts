import type { AxisParameter, CameraFraming, SceneSpec } from '@sce/contracts';
import { REFERENCE_OBJECT_HEIGHT_M, shadowLengthM } from '@sce/scene/physics';

/**
 * The pure, serializable world a P3 executor transforms (docs/TECHNICAL_DESIGN.md
 * §10.5). Every field is a plain value: no Vec3, no position, no Three.js object
 * and no React type, so the world survives structuredClone and a node test with
 * no renderer (AGENTS.md §1.2, §1.4).
 *
 * `light.sunElevationDeg` is cue-owned by `light.keyFromSun` (§9, §12.1) unless
 * the spec declares a `sunElevationDeg` manipulable, in which case it starts on
 * that default. `light.shadowLengthM` is derived from the elevation and
 * `REFERENCE_OBJECT_HEIGHT_M`, never authored, so the invariant holds every
 * time: the shadow is `null` exactly when the elevation is `null`, and otherwise
 * equals `shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, sunElevationDeg)`.
 */
export interface WorldState {
  readonly atMs: number;
  readonly camera: {
    readonly framing: CameraFraming | null;
    readonly targetAnchor: string | null;
  };
  readonly teacher: {
    readonly lookTarget: string | null;
    readonly pointTarget: string | null;
    readonly hand: 'left' | 'right' | null;
  };
  readonly scene: {
    readonly params: Readonly<Partial<Record<AxisParameter, number>>>;
  };
  readonly light: {
    readonly sunElevationDeg: number | null;
    readonly shadowLengthM: number | null;
  };
  readonly learner: {
    readonly grab: { readonly objectId: string; readonly parameter: AxisParameter } | null;
    readonly silenceUntilMs: number;
  };
}

/**
 * The world before any cue has run. `scene.params` is seeded from each
 * `Manipulable.parameter` → that entry's own `default`, so the values come from
 * the spec rather than a constant. A spec that declares no such parameter leaves
 * it absent from `params`.
 */
export function createInitialWorld(sceneSpec: SceneSpec): WorldState {
  const params: Partial<Record<AxisParameter, number>> = {};
  for (const manipulable of sceneSpec.manipulables) {
    params[manipulable.parameter] = manipulable.default;
  }

  // Both light fields are seeded together or neither is: a spec that lets the
  // learner start on a sun height starts the world lit, and a spec that does not
  // starts it unlit. `null` never means "0 degrees" (§10.5).
  const sunDefaultDeg = params.sunElevationDeg;
  const light: WorldState['light'] =
    sunDefaultDeg === undefined
      ? { sunElevationDeg: null, shadowLengthM: null }
      : {
          sunElevationDeg: sunDefaultDeg,
          shadowLengthM: shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, sunDefaultDeg),
        };

  return {
    atMs: 0,
    camera: { framing: null, targetAnchor: null },
    teacher: { lookTarget: null, pointTarget: null, hand: null },
    scene: { params },
    light,
    learner: { grab: null, silenceUntilMs: 0 },
  };
}

/**
 * The world transition a manipulable control writes: the learner sets a named
 * parameter, and the render follows (AGENTS.md §1.7.6). Returns a new world and
 * never edits its argument.
 */
export function applyManipulable(
  world: WorldState,
  parameter: AxisParameter,
  value: number,
): WorldState {
  const scene: WorldState['scene'] = {
    ...world.scene,
    params: { ...world.scene.params, [parameter]: value },
  };
  if (parameter !== 'sunElevationDeg') {
    return { ...world, scene };
  }
  // Only the sun drives the light, so only this branch touches it — and it sets
  // both fields in one spread, the same way `light.keyFromSun` does.
  return {
    ...world,
    scene,
    light: {
      ...world.light,
      sunElevationDeg: value,
      shadowLengthM: shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, value),
    },
  };
}

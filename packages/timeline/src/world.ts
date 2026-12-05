import type { AxisParameter, CameraFraming, SceneSpec } from '@sce/contracts';

/**
 * The pure, serializable world a P3 executor transforms (docs/TECHNICAL_DESIGN.md
 * §10.5). Every field is a plain value: no Vec3, no position, no Three.js object
 * and no React type, so the world survives structuredClone and a node test with
 * no renderer (AGENTS.md §1.2, §1.4).
 *
 * `light.sunElevationDeg` starts `null` and is cue-owned: elevation comes from a
 * `light.keyFromSun` cue (§9, §12.1), never a manipulable default that would
 * masquerade as one.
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

  return {
    atMs: 0,
    camera: { framing: null, targetAnchor: null },
    teacher: { lookTarget: null, pointTarget: null, hand: null },
    scene: { params },
    light: { sunElevationDeg: null },
    learner: { grab: null, silenceUntilMs: 0 },
  };
}

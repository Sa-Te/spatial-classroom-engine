import type { WorldState } from '@sce/timeline';
import { ANCHOR_NAMES, ANCHOR_POSITIONS_M, type AnchorName, type Vec3M } from './anchors.js';
import { cameraPose, type CameraPose } from './scene-description.js';

/** The placeholder the eventual asset provides; `empty` is a transform-only node. */
export type PlaceholderGeometry = 'empty' | 'sphere' | 'plane';

export interface AnchorDescription {
  readonly name: AnchorName;
  readonly geometry: PlaceholderGeometry;
  readonly positionM: Vec3M;
}

/** A drawn stand-in for the asset at an anchor. */
export interface SurfaceDescription {
  readonly anchor: AnchorName;
  readonly geometry: 'sphere' | 'plane';
  /** The plane's edge length, or the sphere's diameter, in metres. */
  readonly sizeM: number;
}

/**
 * The sun as the renderer needs it. `elevationDeg: null` means no light cue has
 * run: `positionM` is `null` too and `intensity` is `0`, because a height
 * invented here would light a scene the lesson has not asked for (§12.1).
 */
export interface SunLightDescription {
  readonly elevationDeg: number | null;
  readonly positionM: Vec3M | null;
  readonly intensity: number;
}

/** Plain data. No Three.js value crosses this boundary, so node can test it. */
export interface ReferenceSceneDescription {
  readonly anchors: readonly AnchorDescription[];
  readonly surfaces: readonly SurfaceDescription[];
  readonly light: SunLightDescription;
  readonly camera: CameraPose | null;
}

// Only the elevation is cue-owned (§12.1). The azimuth and the distance are the
// rig's, not a cue's: a light cue that moved either would be a different rig.
const SUN_AZIMUTH_DEG = 35;
const SUN_DISTANCE_M = 12;

const ANCHOR_GEOMETRY: Record<AnchorName, PlaceholderGeometry> = {
  sun: 'empty',
  earth: 'sphere',
  'earth.axis': 'empty',
  'earth.patch': 'plane',
  'teacher.root': 'empty',
  'teacher.hand.left': 'empty',
  'teacher.hand.right': 'empty',
  'teacher.eyes': 'empty',
  'learner.camera': 'empty',
  'board.surface': 'plane',
};

/**
 * Derives the directional light from the world's sun elevation in degrees. The
 * direction is the physical one: height `sin(elevation)`, horizontal reach
 * `cos(elevation)`, fixed azimuth. Intensity is the cosine of the zenith angle
 * clamped at zero, so the sun below the horizon lights nothing and no intensity
 * is invented for `null`.
 */
export function sunLight(sunElevationDeg: number | null): SunLightDescription {
  if (sunElevationDeg === null) {
    return { elevationDeg: null, positionM: null, intensity: 0 };
  }

  const elevationRad = (sunElevationDeg * Math.PI) / 180;
  const azimuthRad = (SUN_AZIMUTH_DEG * Math.PI) / 180;
  const horizontalM = Math.cos(elevationRad) * SUN_DISTANCE_M;

  return {
    elevationDeg: sunElevationDeg,
    positionM: [
      horizontalM * Math.cos(azimuthRad),
      Math.sin(elevationRad) * SUN_DISTANCE_M,
      horizontalM * Math.sin(azimuthRad),
    ],
    intensity: Math.max(0, Math.sin(elevationRad)),
  };
}

/** The reference room (§11): ten anchors, two surfaces, one light, one pose. */
export function createReferenceScene(world: WorldState): ReferenceSceneDescription {
  return {
    anchors: ANCHOR_NAMES.map((name) => ({
      name,
      geometry: ANCHOR_GEOMETRY[name],
      positionM: ANCHOR_POSITIONS_M[name],
    })),
    surfaces: [
      { anchor: 'board.surface', geometry: 'plane', sizeM: 2.4 },
      { anchor: 'earth', geometry: 'sphere', sizeM: 1.2 },
    ],
    light: sunLight(world.light.sunElevationDeg),
    camera: cameraPose(world.camera.framing),
  };
}

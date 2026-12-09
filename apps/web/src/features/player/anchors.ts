/**
 * The ten signed anchor names (docs/TECHNICAL_DESIGN.md §11). This list is the
 * contract with the art pipeline: renaming one is a breaking change, and a cue
 * may only address a name that appears here — never a default position.
 */
export const ANCHOR_NAMES = [
  'sun',
  'earth',
  'earth.axis',
  'earth.patch',
  'teacher.root',
  'teacher.hand.left',
  'teacher.hand.right',
  'teacher.eyes',
  'learner.camera',
  'board.surface',
] as const;

export type AnchorName = (typeof ANCHOR_NAMES)[number];

/** Metres in the scene's right-handed, +Y-up frame. */
export type Vec3M = readonly [number, number, number];

/**
 * Placeholder rig positions in metres; the glTF asset supersedes them in P3.
 * The `sun` anchor is the addressable node only — the directional light's own
 * position is derived from `WorldState.light.sunElevationDeg` every frame.
 */
export const ANCHOR_POSITIONS_M: Record<AnchorName, Vec3M> = {
  sun: [0, 10, 0],
  earth: [0.2, 1.2, 0],
  'earth.axis': [0.2, 1.2, 0],
  'earth.patch': [0.55, 1.45, 0.35],
  'teacher.root': [-1.4, 0, 0.2],
  'teacher.hand.left': [-1.25, 1.25, 0.5],
  'teacher.hand.right': [-1.55, 1.25, -0.1],
  'teacher.eyes': [-1.4, 1.68, 0.2],
  'learner.camera': [0, 1.6, 4.5],
  'board.surface': [0, 1.6, -1.2],
};

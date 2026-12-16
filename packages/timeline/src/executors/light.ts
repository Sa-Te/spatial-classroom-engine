import { REFERENCE_OBJECT_HEIGHT_M, shadowLengthM } from '@sce/scene/physics';
import type { Executor } from '../executor.js';

// The light track's P1 primitive (docs/TECHNICAL_DESIGN.md §9, §10.5, §12.1).
//
// The sun is the key light, so this cue is the only writer of
// `light.sunElevationDeg` other than the sun manipulable. It replaces whatever
// was there, including T28's initial `null`, and derives `shadowLengthM` in the
// same spread from the one pure helper — so the two fields cannot disagree.

export const lightKeyFromSun: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'light.keyFromSun') {
    throw new Error(`lightKeyFromSun received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    light: {
      ...world.light,
      sunElevationDeg: entry.params.sunElevationDeg,
      shadowLengthM: shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, entry.params.sunElevationDeg),
    },
  };
};

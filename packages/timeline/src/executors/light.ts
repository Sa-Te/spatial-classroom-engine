import type { Executor } from '../executor.js';

// The light track's P1 primitive (docs/TECHNICAL_DESIGN.md §9, §10.5).
//
// The sun is the key light, so this cue is the only writer of
// `light.sunElevationDeg`. It replaces whatever was there, including the
// initial `null` T28 starts from: after this cue the world states a real
// elevation, and T36 derives shadow length and object height from it.

export const lightKeyFromSun: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'light.keyFromSun') {
    throw new Error(`lightKeyFromSun received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    light: { sunElevationDeg: entry.params.sunElevationDeg },
  };
};

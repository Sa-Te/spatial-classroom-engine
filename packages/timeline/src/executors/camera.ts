import type { Executor } from '../executor.js';

// The camera track's two P1 primitives (docs/TECHNICAL_DESIGN.md §9, §10.5).
//
// `camera.lockOff` and `camera.cut` do the same thing to the world: they set
// `camera.framing` and nothing else. Cut-versus-interpolate is the player's
// policy (T30/T33), so the executor has one behaviour and no duration;
// `targetAnchor` is left exactly as it was (null in P3, where Q7 defers every
// camera target).

export const cameraLockOff: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'camera.lockOff') {
    throw new Error(`cameraLockOff received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    camera: { ...world.camera, framing: entry.params.framing },
  };
};

export const cameraCut: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'camera.cut') {
    throw new Error(`cameraCut received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    camera: { ...world.camera, framing: entry.params.framing },
  };
};

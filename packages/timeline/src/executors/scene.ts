import type { Executor } from '../executor.js';

// The scene track's two P1 primitives (docs/TECHNICAL_DESIGN.md §9, §10.5).
//
// The parameter value is the simulation state, not an animation the executor
// plays: the renderer follows it (AGENTS.md §1.7.6). AnimateParam is the one
// primitive whose value depends on the frame instant, and it derives that from
// `ctx.nowMs - entry.atMs` — never from a clock read and never from how many
// times it has been called.

export const sceneSetParam: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'scene.setParam') {
    throw new Error(`sceneSetParam received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    scene: {
      ...world.scene,
      params: { ...world.scene.params, [entry.params.parameter]: entry.params.value },
    },
  };
};

export const sceneAnimateParam: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'scene.animateParam') {
    throw new Error(`sceneAnimateParam received ${entry.primitive}`);
  }
  const { parameter, from, to, durationMs } = entry.params;
  const elapsedMs = ctx.nowMs - entry.atMs;
  // Clamped at both ends and exact there: `from` before and at the window's
  // start, `to` at and after its end, linear between. Extrapolating past either
  // end would animate a value the cue never authored (§1.7.6, §10.5).
  const value =
    elapsedMs <= 0
      ? from
      : elapsedMs >= durationMs
        ? to
        : from + (to - from) * (elapsedMs / durationMs);
  return {
    ...world,
    atMs: ctx.nowMs,
    scene: { ...world.scene, params: { ...world.scene.params, [parameter]: value } },
  };
};

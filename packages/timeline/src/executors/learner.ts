import type { Executor } from '../executor.js';

// The learner track's two P1 primitives (docs/TECHNICAL_DESIGN.md §9, §10.5).
//
// `holdSilence` declares when the learner's turn ends. It sets the deadline and
// nothing else: whether the player actually holds the timeline there is T30's
// job, and §10.4's ordering rule that only the camera acts inside the window is
// `checkOrdering`'s. An executor that also enforced the silence would be a
// second place for that policy to disagree.

export const learnerHoldSilence: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'learner.holdSilence') {
    throw new Error(`learnerHoldSilence received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    learner: { ...world.learner, silenceUntilMs: entry.atMs + entry.params.ms },
  };
};

export const learnerEnableGrab: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'learner.enableGrab') {
    throw new Error(`learnerEnableGrab received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    learner: {
      ...world.learner,
      grab: { objectId: entry.params.objectId, parameter: entry.params.parameter },
    },
  };
};

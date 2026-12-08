import type { Executor } from '../executor.js';

// The teacher track's two P1 primitives (docs/TECHNICAL_DESIGN.md §9, §10.5).
//
// A point is a deixis target and the hand that reaches for it, so both fields
// move together: one without the other is a rig with no direction. `lookAt` owns
// the gaze; the ordering rule that the look precedes the point for the same
// target is T12's (`checkOrdering`), not this transform's.

export const teacherLookAt: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'teacher.lookAt') {
    throw new Error(`teacherLookAt received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    teacher: { ...world.teacher, lookTarget: entry.params.target },
  };
};

export const teacherPoint: Executor = (entry, world, ctx) => {
  if (entry.primitive !== 'teacher.point') {
    throw new Error(`teacherPoint received ${entry.primitive}`);
  }
  return {
    ...world,
    atMs: ctx.nowMs,
    teacher: {
      ...world.teacher,
      pointTarget: entry.params.target,
      hand: entry.params.hand,
    },
  };
};

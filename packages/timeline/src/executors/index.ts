import type { ExecutorTable } from '../executor.js';
import { cameraCut, cameraLockOff } from './camera.js';
import { learnerEnableGrab, learnerHoldSilence } from './learner.js';
import { lightKeyFromSun } from './light.js';
import { sceneAnimateParam, sceneSetParam } from './scene.js';
import { teacherLookAt, teacherPoint } from './teacher.js';

/**
 * The real table: exactly one executor for each of the closed nine primitive ids
 * (docs/TECHNICAL_DESIGN.md §9, §10.5). `ExecutorTable` is `Record<PrimitiveId,
 * Executor>`, so a missing id fails `pnpm typecheck` (T29).
 *
 * This module's runtime export surface is `executorTable` alone; the per-track
 * modules own the functions and the package index re-exports only the table.
 */
export const executorTable: ExecutorTable = {
  'camera.lockOff': cameraLockOff,
  'camera.cut': cameraCut,
  'teacher.lookAt': teacherLookAt,
  'teacher.point': teacherPoint,
  'scene.setParam': sceneSetParam,
  'scene.animateParam': sceneAnimateParam,
  'light.keyFromSun': lightKeyFromSun,
  'learner.holdSilence': learnerHoldSilence,
  'learner.enableGrab': learnerEnableGrab,
};

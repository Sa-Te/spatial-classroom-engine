import type { PrimitiveId } from '@sce/contracts';
import type { SceneGraph } from '@sce/scene/graph';
import { executorTable } from './executors/index.js';
import type { TimelineEntry } from './timeline.js';
import type { WorldState } from './world.js';

/**
 * What an executor may read besides the entry and the world (docs/TECHNICAL_DESIGN.md
 * §10.5): the scene graph for anchor and object lookups, and the caller's frame
 * instant. `nowMs` is the frame instant; the world's `atMs` is the instant it
 * represents, so T30 can replay without a clock read here.
 */
export interface ExecutorContext {
  readonly sceneGraph: SceneGraph;
  readonly nowMs: number;
}

/** One pure transform: an entry and the current world become the next world. */
export type Executor = (
  entry: TimelineEntry,
  world: WorldState,
  ctx: ExecutorContext,
) => WorldState;

/**
 * One executor per primitive id. Total by type: every `PrimitiveId` has an
 * executor, so deleting an entry from the real table is a compile error (T29).
 */
export type ExecutorTable = Record<PrimitiveId, Executor>;

/**
 * The typed result of an executor lookup. `EXECUTOR_MISSING` was T28's interim
 * refusal while the table was empty; T29 makes the table total, so the refusal is
 * unreachable at runtime and is kept as the defensive path.
 */
export type ExecutorLookup =
  | { readonly ok: true; readonly executor: Executor }
  | { readonly ok: false; readonly code: 'EXECUTOR_MISSING'; readonly primitive: PrimitiveId };

/**
 * The executor for a primitive, or a typed refusal. Never `undefined`, never a
 * throw, never a silent skip (docs/TECHNICAL_DESIGN.md §10.5).
 *
 * `table` defaults to the real, total `executorTable`, so at runtime every id is
 * found and the refusal is unreachable. The branch stays as the defensive path
 * and is reached only through a disclosed empty-table cast in the test: the
 * lookup reads `table[primitive]` as `Executor | undefined` on purpose, because a
 * caller may pass a partial table the type system did not see.
 */
export function executorFor(
  primitive: PrimitiveId,
  table: ExecutorTable = executorTable,
): ExecutorLookup {
  const executor: Executor | undefined = table[primitive];
  if (executor === undefined) {
    return { ok: false, code: 'EXECUTOR_MISSING', primitive };
  }
  return { ok: true, executor };
}

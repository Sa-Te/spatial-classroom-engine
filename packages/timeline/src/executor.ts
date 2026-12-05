import type { PrimitiveId } from '@sce/contracts';
import type { SceneGraph } from '@sce/scene/graph';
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
 * executor, so a missing id is a compile error once T29 fills it.
 */
export type ExecutorTable = Record<PrimitiveId, Executor>;

/**
 * The typed result of an executor lookup. `EXECUTOR_MISSING` is the interim
 * refusal T28 needs while the table is empty; T29 makes the table total and the
 * refusal becomes unreachable at runtime, kept as the defensive path.
 */
export type ExecutorLookup =
  | { readonly ok: true; readonly executor: Executor }
  | { readonly ok: false; readonly code: 'EXECUTOR_MISSING'; readonly primitive: PrimitiveId };

// T28 ships no executors. T29 replaces the annotation with a total table.
const EXECUTORS: Partial<ExecutorTable> = {};

/**
 * The executor for a primitive, or a typed refusal. Never `undefined`, never a
 * throw, never a silent skip (docs/TECHNICAL_DESIGN.md §10.5).
 */
export function executorFor(primitive: PrimitiveId): ExecutorLookup {
  const executor = EXECUTORS[primitive];
  if (executor === undefined) {
    return { ok: false, code: 'EXECUTOR_MISSING', primitive };
  }
  return { ok: true, executor };
}

// The package's single public surface. Explicit named exports, never `export *`
// (AGENTS.md §1.3): a barrel would let a new internal module become public by
// accident, and it hides the dependency direction.
//
// `@sce/timeline` used to resolve to `timeline.js` — the sorter alone — so a
// consumer importing `resolve` or `entriesDueAt` by bare package name got
// `undefined` at runtime. Everything a consumer may name is listed here.
export { type Clock, ManualClock } from './clock.js';
export {
  computeDrift,
  type DriftCue,
  type DriftReport,
  type DriftResult,
  type DriftSummary,
} from './drift.js';
export {
  placeByFallback,
  wordCountOf,
  type FallbackPlacement,
  type FallbackRefusal,
  type UtteranceMeasurement,
} from './fallback.js';
export { checkOrdering } from './ordering.js';
export {
  approximateEntry,
  exactEntry,
  resolve,
  type ApproximateEntry,
  type ExactEntry,
  type ResolveInput,
} from './resolve.js';
export {
  type ProblemCode,
  type ResolutionProblem,
  type ResolveResult,
  type Result,
} from './result.js';
export { entriesDueAt } from './select.js';
export { sortTimeline, type Timeline, type TimelineEntry } from './timeline.js';
export { applyManipulable, createInitialWorld, type WorldState } from './world.js';
export {
  executorFor,
  type Executor,
  type ExecutorContext,
  type ExecutorLookup,
  type ExecutorTable,
} from './executor.js';
export { executorTable } from './executors/index.js';
export { createPlayer, PlayerError, type Player, type PlayerOptions } from './player.js';
export {
  buildLessonPlaylist,
  LessonInstantError,
  LessonPlaylistError,
  locateLessonInstant,
  type LessonInstantLocation,
  type LessonInstantRefusal,
  type LessonPlaylist,
  type LessonPlaylistScene,
} from './lesson-playlist.js';

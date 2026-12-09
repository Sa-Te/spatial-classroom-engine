import type { Clock } from '@sce/timeline';

// The production clock for the browser. `Clock` from @sce/timeline is exactly
// `{ now(): number }`; only the test/replay clock may move time by hand, so
// nothing exported from this module gains an `advance()` (AGENTS.md §1.2
// invariant 4). ManualClock is re-exported rather than re-implemented so app
// code has one import site for time.
export { ManualClock } from '@sce/timeline';
export type { Clock } from '@sce/timeline';

/**
 * The single monotonic time source under apps/web (docs/TECHNICAL_DESIGN.md
 * §5.1). This is the only monotonic-clock reader in the browser bundle: the
 * frame callback's own timestamp is ignored on purpose, because a frame
 * timestamp and a manual clock would otherwise be two sources of truth.
 */
export class BrowserClock implements Clock {
  now(): number {
    return performance.now();
  }
}

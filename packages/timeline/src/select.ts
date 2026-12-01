import type { Timeline, TimelineEntry } from './timeline.js';

/**
 * The entries due at an instant: every entry whose `atMs` is at or before
 * `atMs`, returned in timeline order. `atMs` is milliseconds from the lesson
 * start.
 *
 * A filter and nothing else. `timeline.entries` is already ordered by the one
 * sorter (§10.2), so a comparator here would be a second ordering of the same
 * timeline and a second place for the two to disagree. Pure: no clock, no I/O,
 * no randomness (AGENTS.md §1.1 invariant 3) — the instant is the caller's.
 *
 * This is the assertion surface frozen decision S1 gives P1 (`docs/ROADMAP.md`):
 * what is due at an instant, never world state. Which entries are *currently
 * running* needs `durationMs` and the player's state and belongs to P3
 * (§10.5).
 */
export function entriesDueAt(timeline: Timeline, atMs: number): ReadonlyArray<TimelineEntry> {
  return timeline.entries.filter((entry) => entry.atMs <= atMs);
}

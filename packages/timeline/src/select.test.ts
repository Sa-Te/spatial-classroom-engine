import { describe, expect, it } from 'vitest';
import { entriesDueAt } from './select.js';
import type { Timeline, TimelineEntry } from './timeline.js';

// A cue's identity and instant are the only fields the selector reads; the rest
// is filled with one fixed primitive so an entry is a real TimelineEntry.

function entry(cueId: string, atMs: number): TimelineEntry {
  return {
    cueId,
    atMs,
    primitive: 'camera.cut',
    params: { framing: 'mediumFront' },
    track: 'camera',
    durationMs: 0,
    approximate: false,
  };
}

function timelineOf(entries: readonly TimelineEntry[]): Timeline {
  return { entries, durationMs: 0, approximateCueIds: [] };
}

describe('entriesDueAt', () => {
  it('returns the entries at or before the instant and none after it', () => {
    const timeline = timelineOf([entry('a', 1_000), entry('b', 2_000), entry('c', 3_000)]);

    expect(entriesDueAt(timeline, 2_500).map((due) => due.cueId)).toEqual(['a', 'b']);
  });

  it('includes a cue at exactly the instant and excludes one a millisecond later', () => {
    const timeline = timelineOf([entry('at-instant', 2_000), entry('one-later', 2_001)]);

    expect(entriesDueAt(timeline, 2_000).map((due) => due.cueId)).toEqual(['at-instant']);
    expect(entriesDueAt(timeline, 2_001).map((due) => due.cueId)).toEqual([
      'at-instant',
      'one-later',
    ]);
  });

  it('returns nothing for an instant before the first entry', () => {
    const timeline = timelineOf([entry('first', 500), entry('second', 1_500)]);

    expect(entriesDueAt(timeline, 0)).toEqual([]);
    // NaN compares false against every atMs, so it selects nothing rather than
    // everything: a non-finite instant is not silently treated as "now".
    expect(entriesDueAt(timeline, Number.NaN)).toEqual([]);
  });

  it('keeps timeline order when several entries share an instant', () => {
    // Timeline order at 2,000 ms is zulu then alpha: an implementation that
    // sorted by cueId, or re-sorted at all, would return [alpha, zulu] here.
    const timeline = timelineOf([
      entry('mike', 1_000),
      entry('zulu', 2_000),
      entry('alpha', 2_000),
    ]);

    expect(entriesDueAt(timeline, 2_000).map((due) => due.cueId)).toEqual([
      'mike',
      'zulu',
      'alpha',
    ]);
  });

  it('returns a new array and leaves the timeline untouched', () => {
    const timeline = timelineOf([entry('a', 1_000), entry('b', 2_000)]);

    const due = entriesDueAt(timeline, 1_000);

    expect(due).not.toBe(timeline.entries);
    expect(timeline.entries.map((timelineEntry) => timelineEntry.cueId)).toEqual(['a', 'b']);
    expect(timeline.durationMs).toBe(0);
  });
});

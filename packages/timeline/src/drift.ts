import type { ResolutionProblem, Result } from './result.js';
import type { Timeline } from './timeline.js';

/**
 * The worst drift of one group of cues, in milliseconds, and how many cues fed
 * it. An empty group is `{ worstCaseDriftMs: 0, cueCount: 0 }`, kept present
 * rather than omitted so a reader cannot mistake "no approximate cue" for a
 * missing measurement.
 */
export interface DriftSummary {
  worstCaseDriftMs: number;
  cueCount: number;
}

/**
 * One cue's resolved position against the position it was meant to have.
 * `driftMs` is absolute: a cue placed early is as wrong as a cue placed late.
 * `approximate` is copied from the timeline, never re-derived.
 */
export interface DriftCue {
  cueId: string;
  atMs: number;
  intendedMs: number;
  driftMs: number;
  approximate: boolean;
}

/**
 * Measurement only (TECHNICAL_DESIGN §10.3). Exact and approximate cues carry
 * separate summaries because they are different kinds of wrong: an approximate
 * cue is a known debt the fallback accepted, an unmarked late cue is a defect.
 * Merging them into one worst case would publish the debt as if it were the
 * defect.
 *
 * There is deliberately no threshold, ceiling or verdict here: the drift ceiling
 * is OPEN-2, unanswered, and a report cannot compare against a number nobody has
 * chosen.
 */
export interface DriftReport {
  exact: DriftSummary;
  approximate: DriftSummary;
  cues: ReadonlyArray<DriftCue>;
}

export type DriftResult = Result<{ report: DriftReport }>;

/**
 * Compares a resolved timeline against the intended instants, in milliseconds.
 * Pure: no clock, no I/O, no randomness, and no sorting — `cues` follows the
 * timeline's entry order so the report reads like the lesson plays.
 *
 * A drift report needs both sides of every cue. A timeline entry with no
 * intended time, or an intended time with no entry, is a typed refusal naming
 * that cue: the alternative is a report that quietly measures a subset and looks
 * complete.
 */
export function computeDrift(
  timeline: Timeline,
  intendedMsByCueId: Record<string, number>,
): DriftResult {
  // One Set for the exact/approximate split, read from the timeline's own list:
  // the entry's `approximate` flag is the same fact, and two sources for it can
  // disagree.
  const approximateCueIds = new Set(timeline.approximateCueIds);
  const problems: ResolutionProblem[] = [];
  const cues: DriftCue[] = [];

  for (const entry of timeline.entries) {
    // Own property only: a cue id such as `toString` would otherwise read
    // Object.prototype's member, look paired, and publish NaN as its drift.
    const intendedMs = Object.hasOwn(intendedMsByCueId, entry.cueId)
      ? intendedMsByCueId[entry.cueId]
      : undefined;
    if (intendedMs === undefined) {
      problems.push({
        cueId: entry.cueId,
        code: 'DRIFT_INTENDED_UNPAIRED',
        detail: `cue ${entry.cueId} resolved at ${entry.atMs}ms but has no intended time to compare against`,
      });
      continue;
    }

    cues.push({
      cueId: entry.cueId,
      atMs: entry.atMs,
      intendedMs,
      driftMs: Math.abs(entry.atMs - intendedMs),
      approximate: approximateCueIds.has(entry.cueId),
    });
  }

  const entryCueIds = new Set(timeline.entries.map((entry) => entry.cueId));
  for (const cueId of Object.keys(intendedMsByCueId)) {
    if (entryCueIds.has(cueId)) continue;
    problems.push({
      cueId,
      code: 'DRIFT_INTENDED_UNPAIRED',
      detail: `an intended time was given for cue ${cueId}, which the resolved timeline does not contain`,
    });
  }

  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    report: {
      exact: summarize(cues.filter((cue) => !cue.approximate)),
      approximate: summarize(cues.filter((cue) => cue.approximate)),
      cues,
    },
  };
}

/** One group's worst drift and size; an empty group's worst is 0, not -Infinity. */
function summarize(cues: readonly DriftCue[]): DriftSummary {
  return {
    worstCaseDriftMs: cues.reduce((worstMs, cue) => Math.max(worstMs, cue.driftMs), 0),
    cueCount: cues.length,
  };
}

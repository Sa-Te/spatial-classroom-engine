import type { Timeline } from './timeline.js';

/**
 * Every way the resolver or the ordering pass can refuse an authored cue sheet.
 * The names live in packages/timeline rather than packages/contracts because
 * they describe this package's behaviour, not a stored shape (T10, T12).
 *
 * `TIMINGS_MISSING` is now narrow (T11): it covers a word-anchored cue whose
 * utterance has neither word timings nor a measured duration, and the case where
 * the script text has no words to count. A measured duration resolves
 * approximately instead, and that path is marked on the entry (TECHNICAL_DESIGN
 * §10.3).
 */
export type ProblemCode =
  | 'WORD_INDEX_OUT_OF_RANGE'
  | 'TIMINGS_MISSING'
  | 'TIMINGS_OUT_OF_ORDER'
  | 'TIMINGS_OVERLAP'
  | 'TRACK_MISMATCH'
  | 'POINT_WITHOUT_LOOKAT'
  | 'POINT_AFTER_WORD'
  | 'SETPARAM_OVERLAP'
  | 'NON_CAMERA_IN_SILENCE'
  // T13's own code: a drift report needs both sides of every cue, so a timeline
  // entry without an intended time, or an intended time without an entry, is a
  // named refusal rather than a silently skipped row.
  | 'DRIFT_INTENDED_UNPAIRED';

/** One refused cue, named. Authoring data is untrusted, so a problem is data, not a throw. */
export interface ResolutionProblem {
  cueId: string;
  code: ProblemCode;
  /** The ordering rule that produced this problem; absent on resolver problems. */
  rule?: string;
  detail: string;
}

/**
 * The one return shape for a pure pass over a timeline: the pass's own payload on
 * success, or every problem found. Never a throw and never undefined — "something
 * went wrong" is not a state a caller can act on.
 *
 * `T` is intersected with `{ ok: true }` rather than nested under a field, so
 * `ResolveResult` stays structurally what it has always been and no caller or
 * test changes. A pass that returns something other than a timeline declares
 * its payload in its own module (`DriftResult` in `drift.ts`); `checkOrdering`
 * keeps `ResolveResult`, because it returns the timeline it was given. This
 * file imports nothing outward.
 */
export type Result<T> =
  ({ ok: true } & T) | { ok: false; problems: ReadonlyArray<ResolutionProblem> };

/** The resolver's result: a timeline, or every problem found. */
export type ResolveResult = Result<{ timeline: Timeline }>;

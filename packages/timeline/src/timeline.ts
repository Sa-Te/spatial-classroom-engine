import type { PrimitiveId, PrimitiveParams, PrimitiveTrack } from '@sce/contracts';

/**
 * One resolved cue for one primitive id (docs/TECHNICAL_DESIGN.md §8.2, §10.5).
 * `primitive` is the literal id and `params` is that id's own parameter shape,
 * so a consumer that narrows `primitive` gets the matching `params` without a
 * cast — the same discriminated-union pattern `Cue` uses (ADR 0016).
 *
 * `atMs` is milliseconds from the lesson start.
 */
export interface TimelineEntryOf<Id extends PrimitiveId> {
  cueId: string;
  atMs: number;
  primitive: Id;
  /** The cue's validated parameters, shaped by `primitive` (T29). */
  params: PrimitiveParams<Id>;
  /** The track the cue acts on; tie-break precedence between tracks is T12's. */
  track: PrimitiveTrack;
  /**
   * How long the cue runs, in milliseconds. Taken from the primitive's own
   * parameter (`scene.animateParam` → `durationMs`, `learner.holdSilence` → `ms`)
   * and 0 for an instantaneous cue.
   */
  durationMs: number;
  /**
   * True when the cue was placed by the fallback path rather than by a word
   * timing. The resolver builds such an entry through a constructor typed
   * `approximate: true`, so an approximate cue cannot be produced unmarked (T11).
   */
  approximate: boolean;
}

/**
 * One resolved cue, positioned on the lesson's single time axis. A discriminated
 * union over the closed nine ids: `primitive` selects the `params` shape, so
 * copying a cue's params into an entry cannot pair one id with another's
 * parameter object (T29).
 */
export type TimelineEntry = { [Id in PrimitiveId]: TimelineEntryOf<Id> }[PrimitiveId];

/** The resolved lesson: ordered entries, the whole thing's length, and the approximate cues. */
export interface Timeline {
  readonly entries: readonly TimelineEntry[];
  readonly durationMs: number;
  /**
   * The cue ids whose `atMs` came from the fallback, in sorted-entry order; `[]`
   * when every cue landed on a measured word. A known debt, kept separate from
   * the entries so T13's drift report can report those cues apart from a late
   * exact cue (TECHNICAL_DESIGN §10.2, §10.3).
   */
  readonly approximateCueIds: readonly string[];
}

/**
 * Returns a new array of the same entries ordered by ascending `atMs`. Sorting
 * a copy keeps the input untouched, and the native sort is stable, so entries
 * sharing an instant keep their input order. No track tie-break is applied:
 * T12's ordering rules reject illegal sequences instead of inventing precedence.
 *
 * Generic in the entry type so a caller holding a narrower entry type (a
 * resolved `ExactEntry`, or one primitive's branch) keeps it; the sort reads
 * only `atMs` and does not narrow anything.
 */
export function sortTimeline<Entry extends TimelineEntry>(
  entries: readonly Entry[],
): readonly Entry[] {
  return [...entries].sort((a, b) => a.atMs - b.atMs);
}

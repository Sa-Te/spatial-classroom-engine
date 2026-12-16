import type { Timeline } from '@sce/timeline';
import type { WorldStore } from './world-store';

/**
 * One fired cue's playback drift, in milliseconds (docs/TECHNICAL_DESIGN.md
 * §5.1, `P3-drift`). `intendedMs` is the resolved entry's `atMs`;
 * `appliedAtMs` is `world.atMs` in the first frame snapshot that shows the cue
 * due; `driftMs` is the difference. Pure data: no clock, no I/O, no component state.
 */
export interface PlaybackDriftCue {
  readonly cueId: string;
  readonly intendedMs: number;
  readonly appliedAtMs: number;
  readonly driftMs: number;
}

export interface PlaybackDriftReport {
  readonly cues: readonly PlaybackDriftCue[];
  readonly worstCaseDriftMs: number;
}

export interface DriftReporter {
  report(): PlaybackDriftReport;
}

export interface DriftReporterOptions {
  readonly timeline: Timeline;
  readonly store: WorldStore;
}

/**
 * Builds the report from its entries. The worst case is derived from `cues`
 * (never a literal) and is `0` when no cue has fired: `Math.max` over an empty
 * list would be `-Infinity`, which is not a measurement.
 */
export function summarizePlaybackDrift(cues: readonly PlaybackDriftCue[]): PlaybackDriftReport {
  return {
    cues: [...cues],
    worstCaseDriftMs: cues.reduce((worstMs, cue) => Math.max(worstMs, cue.driftMs), 0),
  };
}

/**
 * Measures playback drift from the frame stream (docs/TECHNICAL_DESIGN.md
 * §5.1). It subscribes through `store.subscribeFrames`, the subscription that
 * fires on every world write including silent frame ticks — the discrete
 * `subscribe` stays silent by design and cannot see a late frame. Each cue id
 * is recorded once, on the first frame whose world is at or past its `atMs`.
 */
export function createDriftReporter({ timeline, store }: DriftReporterOptions): DriftReporter {
  const cues: PlaybackDriftCue[] = [];
  const recorded = new Set<string>();

  store.subscribeFrames((world) => {
    for (const entry of timeline.entries) {
      if (entry.atMs > world.atMs || recorded.has(entry.cueId)) {
        continue;
      }
      recorded.add(entry.cueId);
      cues.push({
        cueId: entry.cueId,
        intendedMs: entry.atMs,
        appliedAtMs: world.atMs,
        driftMs: world.atMs - entry.atMs,
      });
    }
  });

  return { report: () => summarizePlaybackDrift(cues) };
}

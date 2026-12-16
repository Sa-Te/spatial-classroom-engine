import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Timeline, TimelineEntry, WorldState } from '@sce/timeline';
import { createDriftReporter, summarizePlaybackDrift } from './drift';
import { createWorldStore } from './world-store';

// Playback drift is measured against the frame that actually applied a cue
// (docs/TECHNICAL_DESIGN.md §5.1, `P3-drift`): intended `entry.atMs` against
// `world.atMs` in the first frame snapshot that shows the cue due. The reporter
// subscribes to the frame writes through `subscribeFrames`; the discrete
// `subscribe` stays silent, so this is the only way it can see frames.

const BASE_WORLD: WorldState = {
  atMs: 0,
  camera: { framing: null, targetAnchor: null },
  teacher: { lookTarget: null, pointTarget: null, hand: null },
  scene: { params: { axisTiltDeg: 23.4, orbitSpeed: 0.5 } },
  light: { sunElevationDeg: null, shadowLengthM: null },
  learner: { grab: null, silenceUntilMs: 0 },
};

function worldAt(atMs: number): WorldState {
  return { ...BASE_WORLD, atMs };
}

function cameraTimeline(instants: ReadonlyArray<{ cueId: string; atMs: number }>): Timeline {
  const entries: TimelineEntry[] = instants.map(({ cueId, atMs }) => ({
    cueId,
    atMs,
    primitive: 'camera.lockOff',
    params: { framing: 'wideSideProfile' },
    track: 'camera',
    durationMs: 0,
    approximate: false,
  }));
  const last = instants.at(-1);
  return {
    entries,
    durationMs: last === undefined ? 0 : last.atMs,
    approximateCueIds: [],
  };
}

describe('createDriftReporter', () => {
  it('records each fired cue with intended and applied instants, and derives the worst case', () => {
    const timeline = cameraTimeline([
      { cueId: 'c-look-sun', atMs: 700 },
      { cueId: 'c-cut-july', atMs: 4_500 },
    ]);
    const store = createWorldStore(BASE_WORLD);
    const reporter = createDriftReporter({ timeline, store });

    // Each cue first appears due on a frame 12 ms and 31 ms after its instant.
    store.setWorld(worldAt(712));
    store.setWorld(worldAt(4_531));

    const report = reporter.report();
    expect(report.cues).toEqual([
      { cueId: 'c-look-sun', intendedMs: 700, appliedAtMs: 712, driftMs: 12 },
      { cueId: 'c-cut-july', intendedMs: 4_500, appliedAtMs: 4_531, driftMs: 31 },
    ]);
    expect(report.cues[0]?.driftMs).not.toBe(report.cues[1]?.driftMs);
    expect(report.worstCaseDriftMs).toBe(Math.max(12, 31));
    expect(report.worstCaseDriftMs).toBe(report.cues[1]?.driftMs);
    expect(report.worstCaseDriftMs).not.toBe(report.cues[0]?.driftMs);
  });

  it('derives the worst case from the entries, not from a fixed number', () => {
    const slowStore = createWorldStore(BASE_WORLD);
    const slowReporter = createDriftReporter({
      timeline: cameraTimeline([{ cueId: 'c-look-sun', atMs: 100 }]),
      store: slowStore,
    });
    slowStore.setWorld(worldAt(104));

    const laterStore = createWorldStore(BASE_WORLD);
    const laterReporter = createDriftReporter({
      timeline: cameraTimeline([{ cueId: 'c-look-sun', atMs: 100 }]),
      store: laterStore,
    });
    laterStore.setWorld(worldAt(117));

    expect(slowReporter.report().worstCaseDriftMs).toBe(4);
    expect(laterReporter.report().worstCaseDriftMs).toBe(17);
    expect(laterReporter.report().worstCaseDriftMs).toBe(
      Math.max(...laterReporter.report().cues.map((cue) => cue.driftMs)),
    );
  });

  it('does not double-record a cue across repeated frames at or past its instant', () => {
    const timeline = cameraTimeline([{ cueId: 'c-look-sun', atMs: 700 }]);
    const store = createWorldStore(BASE_WORLD);
    const reporter = createDriftReporter({ timeline, store });

    store.setWorld(worldAt(650)); // not due yet
    store.setWorld(worldAt(712));
    store.setWorld(worldAt(712));
    store.setWorld(worldAt(750));

    const report = reporter.report();
    expect(report.cues).toHaveLength(1);
    expect(report.cues[0]).toEqual({
      cueId: 'c-look-sun',
      intendedMs: 700,
      appliedAtMs: 712,
      driftMs: 12,
    });
    expect(report.worstCaseDriftMs).toBe(12);
  });

  it('reports an empty measurement with worstCaseDriftMs 0 before any cue fires', () => {
    const timeline = cameraTimeline([{ cueId: 'c-look-sun', atMs: 700 }]);
    const store = createWorldStore(BASE_WORLD);
    const reporter = createDriftReporter({ timeline, store });
    store.setWorld(worldAt(699));

    expect(reporter.report()).toEqual({ cues: [], worstCaseDriftMs: 0 });
    expect(summarizePlaybackDrift([])).toEqual({ cues: [], worstCaseDriftMs: 0 });
  });
});

describe('drift.ts is pure live-frame measurement', () => {
  it('subscribes to frame writes and imports no React, renderer, executor, database or network code', () => {
    const source = readFileSync(join(process.cwd(), 'src/features/player/drift.ts'), 'utf8');
    expect(source.length).toBeGreaterThan(0);
    expect(source, 'drift.ts no longer subscribes through subscribeFrames').toContain(
      'subscribeFrames',
    );
    expect(source, 'drift.ts no longer derives the worst case').toContain('Math.max');

    const banned = [
      'react',
      'three',
      '@react-three',
      'executor',
      'drizzle',
      'pg',
      '@/db',
      'server-only',
      'fetch(',
      'requestanimationframe',
      'usestate',
    ] as const;
    const lowered = source.toLowerCase();
    for (const token of banned) {
      expect(lowered.includes(token), `drift.ts contains the banned token "${token}"`).toBe(false);
    }
  });
});

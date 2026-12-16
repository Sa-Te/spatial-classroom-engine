import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  ManualClock,
  PlayerError,
  type PlayerOptions,
  type Timeline,
  type TimelineEntry,
  type WorldState,
} from '@sce/timeline';
import { usePlayer, type FrameScheduler } from './use-player.js';

// The hook that puts the pure player behind the browser clock
// (docs/TECHNICAL_DESIGN.md §5.1). Frames come from an injected scheduler and
// time from an injected clock, so every test here runs deterministically with
// no real timer. React state must change only on play/pause/finish/error.

type Graph = PlayerOptions['graph'];

const initialWorld: WorldState = {
  atMs: 0,
  camera: { framing: null, targetAnchor: null },
  teacher: { lookTarget: null, pointTarget: null, hand: null },
  scene: { params: { axisTiltDeg: 23.4, orbitSpeed: 0.5 } },
  light: { sunElevationDeg: null, shadowLengthM: null },
  learner: { grab: null, silenceUntilMs: 0 },
};

const graph: Graph = { anchors: new Map() };

/** One axis-tilt ramp; at instant t the world holds `90 * t / animateMs`. */
function lessonTimeline(animateMs = 1_000, durationMs = animateMs): Timeline {
  return {
    entries: [
      {
        cueId: 'c-animate',
        atMs: 0,
        primitive: 'scene.animateParam',
        params: { parameter: 'axisTiltDeg', from: 0, to: 90, durationMs: animateMs },
        track: 'scene',
        durationMs: animateMs,
        approximate: false,
      },
    ],
    durationMs,
    approximateCueIds: [],
  };
}

/**
 * A hand-driven frame source. It stores the callback widened to accept a
 * timestamp and hands it a deliberately wrong one, which is how the tests prove
 * the hook reads its clock and not the scheduler's argument.
 */
class FakeScheduler implements FrameScheduler {
  private nextId = 1;
  private readonly pending = new Map<number, (...args: number[]) => void>();
  requestedCount = 0;

  request(callback: () => void): number {
    const id = this.nextId;
    this.nextId += 1;
    this.pending.set(id, callback);
    this.requestedCount += 1;
    return id;
  }

  cancel(id: number): void {
    this.pending.delete(id);
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  runFrame(timestampMs: number): void {
    const first = this.pending.entries().next();
    if (first.done === true) {
      throw new Error('no frame was scheduled');
    }
    const [id, callback] = first.value;
    this.pending.delete(id);
    callback(timestampMs);
  }
}

function mountPlayer(timeline: Timeline = lessonTimeline()) {
  const clock = new ManualClock();
  const scheduler = new FakeScheduler();
  const renders = { count: 0 };
  const rendered = renderHook(() => {
    renders.count += 1;
    return usePlayer({ timeline, graph, initialWorld, scheduler, clock });
  });
  return { clock, scheduler, renders, ...rendered };
}

describe('usePlayer: time comes from the clock, not the frame timestamp', () => {
  it('advances to clock 250 even when the scheduler reports 999999', () => {
    const { clock, scheduler, result } = mountPlayer();

    act(() => {
      result.current.play();
    });
    clock.advance(250);
    act(() => {
      scheduler.runFrame(999_999);
    });

    const tilt = result.current.store.getSnapshot().scene.params.axisTiltDeg;
    expect(tilt).toBe(22.5);
    expect(tilt).not.toBe(90); // what a 999999 ms frame would have clamped to
    expect(tilt).not.toBe(23.4); // the untouched initial world
  });

  it('samples the running interpolation once per frame', () => {
    const { clock, scheduler, result } = mountPlayer();

    act(() => {
      result.current.play();
    });

    const samples: Array<number | undefined> = [];
    for (const stepMs of [250, 250, 250]) {
      clock.advance(stepMs);
      act(() => {
        scheduler.runFrame(0);
      });
      samples.push(result.current.store.getSnapshot().scene.params.axisTiltDeg);
    }

    expect(samples).toEqual([22.5, 45, 67.5]);
  });
});

describe('usePlayer: lesson time is anchored at play and frozen on pause', () => {
  it('starts lesson time at zero even after ten seconds of page uptime', () => {
    const { clock, scheduler, result } = mountPlayer();

    // The page has been open for ten seconds before the learner presses play.
    // A raw page-uptime clock would read 10,250 here and finish on frame one.
    clock.advance(10_000);
    act(() => {
      result.current.play();
    });
    clock.advance(250);
    act(() => {
      scheduler.runFrame(0);
    });

    const tilt = result.current.store.getSnapshot().scene.params.axisTiltDeg;
    expect(tilt).toBe(22.5); // 90 * 250 / 1000, not 90/finished from 10,250 ms
    expect(tilt).not.toBe(90);
    expect(result.current.status).toBe('playing');
    expect(scheduler.pendingCount).toBe(1);
  });

  it('does not count the paused interval as lesson time', () => {
    const { clock, scheduler, result } = mountPlayer();

    act(() => {
      result.current.play();
    });
    clock.advance(250);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(result.current.store.getSnapshot().scene.params.axisTiltDeg).toBe(22.5);

    act(() => {
      result.current.pause();
    });
    // Ten seconds pass while paused. None of it is lesson time.
    clock.advance(10_000);
    act(() => {
      result.current.play();
    });
    act(() => {
      scheduler.runFrame(0);
    });
    // Resume with no lesson advance: still 22.5, not jumped past the ramp.
    expect(result.current.store.getSnapshot().scene.params.axisTiltDeg).toBe(22.5);
    expect(result.current.status).toBe('playing');

    // The next 250 ms of lesson time advances the ramp to 500 ms → 45.
    clock.advance(250);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(result.current.store.getSnapshot().scene.params.axisTiltDeg).toBe(45);
  });
});

describe('usePlayer: subscribers wake only on discrete events', () => {
  it('publishes 120 silent frames to 0 subscribers and notifies once per event', () => {
    const { clock, scheduler, result } = mountPlayer(lessonTimeline(120_000));
    const counts = { play: 0, frame: 0, pause: 0, finish: 0, error: 0 };
    let phase: keyof typeof counts = 'frame';
    result.current.store.subscribe(() => {
      counts[phase] += 1;
    });

    phase = 'play';
    act(() => {
      result.current.play();
    });

    phase = 'frame';
    const silentFrameCount = 120;
    for (let frame = 0; frame < silentFrameCount; frame += 1) {
      clock.advance(1);
      act(() => {
        scheduler.runFrame(0);
      });
    }

    expect(counts.play).toBe(1);
    expect(counts.frame, `${silentFrameCount} silent frames must notify 0 subscribers`).toBe(0);
    expect(result.current.store.getSnapshot().atMs).toBe(silentFrameCount);

    phase = 'pause';
    act(() => {
      result.current.pause();
    });
    expect(counts.pause).toBe(1);
    expect(scheduler.pendingCount).toBe(0);

    phase = 'play';
    act(() => {
      result.current.play();
    });
    expect(counts.play).toBe(2);
    expect(scheduler.pendingCount).toBe(1);

    phase = 'finish';
    clock.advance(120_000);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(counts.finish).toBe(1);
    expect(counts.error).toBe(0);
    expect(counts.play + counts.frame + counts.pause + counts.finish + counts.error).toBe(4);
    expect(result.current.status).toBe('finished');
  });
});

describe('usePlayer: the loop stops', () => {
  it('cancels the pending frame on unmount', () => {
    const { scheduler, result, unmount } = mountPlayer();

    act(() => {
      result.current.play();
    });
    expect(scheduler.pendingCount).toBe(1);

    unmount();
    expect(scheduler.pendingCount).toBe(0);
  });

  it('pauses: cancels the frame and reports paused with one notification', () => {
    const { scheduler, result } = mountPlayer();
    let pauseNotifications = 0;
    result.current.store.subscribe(() => {
      pauseNotifications += 1;
    });

    act(() => {
      result.current.play();
    });
    pauseNotifications = 0;
    expect(scheduler.pendingCount).toBe(1);

    act(() => {
      result.current.pause();
    });

    expect(result.current.status).toBe('paused');
    expect(scheduler.pendingCount).toBe(0);
    expect(pauseNotifications).toBe(1);
  });

  it('finishes at the declared duration and schedules no further frame', () => {
    const { clock, scheduler, result } = mountPlayer(lessonTimeline(1_000));

    act(() => {
      result.current.play();
    });
    clock.advance(1_000);
    act(() => {
      scheduler.runFrame(0);
    });

    expect(result.current.status).toBe('finished');
    expect(scheduler.pendingCount).toBe(0);
    expect(scheduler.requestedCount).toBe(1);
    expect(result.current.store.getSnapshot().scene.params.axisTiltDeg).toBe(90);
  });

  it('turns a thrown PlayerError into status error and stops', () => {
    // Disclosed cast: the closed TimelineEntry union cannot spell an unknown
    // primitive id, and an unknown id is exactly the refusal under test.
    const unknownEntry = {
      cueId: 'c-unknown',
      atMs: 0,
      primitive: 'scene.warp',
      params: {},
      track: 'scene',
      durationMs: 0,
      approximate: false,
    } as unknown as TimelineEntry;
    const timeline: Timeline = {
      entries: [unknownEntry],
      durationMs: 1_000,
      approximateCueIds: [],
    };
    const { scheduler, result } = mountPlayer(timeline);
    const counts = { play: 0, error: 0 };
    // The subscribe callback runs once per notification; the phase names which.
    let phase: keyof typeof counts = 'play';
    result.current.store.subscribe(() => {
      counts[phase] += 1;
    });
    phase = 'play';

    act(() => {
      result.current.play();
    });
    expect(scheduler.requestedCount).toBe(1);

    phase = 'error';
    act(() => {
      scheduler.runFrame(0);
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBeInstanceOf(PlayerError);
    expect(result.current.error?.cueId).toBe('c-unknown');
    expect(result.current.error?.primitive).toBe('scene.warp');
    expect(counts.error).toBe(1);
    expect(scheduler.pendingCount).toBe(0);
    expect(scheduler.requestedCount).toBe(1);
  });
});

describe('usePlayer: React state frequency', () => {
  it('keeps one handle across 120 frames and renders once per state change only', () => {
    const { clock, scheduler, renders, result } = mountPlayer(lessonTimeline(120_000));

    act(() => {
      result.current.play();
    });
    const handle = result.current;
    const rendersAfterPlay = renders.count;

    for (let frame = 0; frame < 120; frame += 1) {
      clock.advance(1);
      act(() => {
        scheduler.runFrame(0);
      });
    }

    expect(result.current).toBe(handle);
    expect(renders.count).toBe(rendersAfterPlay);
    expect(result.current.store.getSnapshot().atMs).toBe(120);
  });

  it('moves status through playing, paused, playing and finished', () => {
    const { clock, scheduler, result } = mountPlayer(lessonTimeline(1_000));
    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBeNull();

    act(() => {
      result.current.play();
    });
    expect(result.current.status).toBe('playing');

    act(() => {
      result.current.pause();
    });
    expect(result.current.status).toBe('paused');

    act(() => {
      result.current.play();
    });
    expect(result.current.status).toBe('playing');
    expect(scheduler.pendingCount).toBe(1);

    clock.advance(1_000);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(result.current.status).toBe('finished');
  });
});

describe('use-player source scans', () => {
  // vitest runs with the package root (apps/web) as its working directory, so
  // `src` here is apps/web/src on every invocation.
  const srcDir = join(process.cwd(), 'src');
  const playerDir = join(srcDir, 'features', 'player');

  function collectSources(directory: string): string[] {
    const found: string[] = [];
    for (const name of readdirSync(directory)) {
      const full = join(directory, name);
      if (statSync(full).isDirectory()) {
        found.push(...collectSources(full));
        continue;
      }
      if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
        found.push(full);
      }
    }
    return found;
  }

  function readSource(path: string): string {
    return readFileSync(path, 'utf8');
  }

  function relativePath(path: string): string {
    return relative(srcDir, path).split(sep).join('/');
  }

  const allSources = collectSources(srcDir);

  it('is not a vacuous scan: non-test web sources were actually read', () => {
    expect(allSources.length).toBeGreaterThan(3);
    for (const name of ['clock.ts', 'world-store.ts', 'use-player.ts']) {
      expect(allSources).toContain(join(playerDir, name));
    }
  });

  it('reads performance.now exactly once under apps/web/src, in clock.ts', () => {
    const hits = allSources.flatMap((file) =>
      readSource(file)
        .split('\n')
        .map((line, index) => ({ line, number: index + 1 }))
        .filter(({ line }) => line.includes('performance.now'))
        .map(({ number }) => `${relativePath(file)}:${number}`),
    );

    expect(hits).toHaveLength(1);
    expect(hits[0]?.split(':')[0]).toBe('features/player/clock.ts');
  });

  it('reads no Date.now anywhere under apps/web/src', () => {
    const offenders = allSources.filter((file) => readSource(file).includes('Date.now'));
    expect(offenders).toEqual([]);
  });

  it('uses no frame API inside the hook: the scheduler is injected', () => {
    const hookSource = readSource(join(playerDir, 'use-player.ts'));
    expect(hookSource.length).toBeGreaterThan(0);
    expect(hookSource).not.toContain('requestAnimationFrame');
    expect(hookSource).not.toContain('cancelAnimationFrame');
    expect(hookSource).not.toContain('setTimeout');
    expect(hookSource).not.toContain('setInterval');
  });

  it('carries no renderer, physics or DOM global in the three new sources', () => {
    const forbidden = ['three', '@react-three', 'cannon', 'rapier', 'document', 'window'];
    for (const name of ['clock.ts', 'world-store.ts', 'use-player.ts']) {
      const source = readSource(join(playerDir, name));
      expect(source.length, `${name} must be non-empty`).toBeGreaterThan(0);
      for (const token of forbidden) {
        expect(source, `${name} must not mention "${token}"`).not.toContain(token);
      }
    }
  });

  it('builds the player with createPlayer and never resolves a timeline itself', () => {
    const hookSource = readSource(join(playerDir, 'use-player.ts'));
    expect(hookSource).toContain('createPlayer');
    expect(hookSource).toContain("from '@sce/timeline'");
    expect(hookSource).not.toContain('resolve');
    expect(hookSource).not.toContain('sortTimeline');
    expect(hookSource).not.toContain('executorFor');
  });
});

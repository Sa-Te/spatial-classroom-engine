'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPlayer, PlayerError } from '@sce/timeline';
import type { Player, Timeline, WorldState } from '@sce/timeline';
import { BrowserClock, type Clock } from './clock';
import { createWorldStore, type WorldStore } from './world-store';

export type PlayerStatus = 'idle' | 'playing' | 'paused' | 'finished' | 'error';

/**
 * The frame source, injected so the hook holds no global timer. The browser
 * adapter supplies its own request/cancel pair (T32); tests supply a fake and
 * run frames by hand, so no real timer is ever involved.
 */
export interface FrameScheduler {
  request(callback: () => void): number;
  cancel(id: number): void;
}

export interface UsePlayerOptions {
  readonly timeline: Timeline;
  /**
   * The scene graph the player reads anchors from. Typed from `createPlayer` so
   * apps/web never imports @sce/scene (AGENTS.md §1.3).
   */
  readonly graph: Parameters<typeof createPlayer>[0]['graph'];
  readonly initialWorld: WorldState;
  readonly scheduler: FrameScheduler;
  /** Defaults to a BrowserClock; tests inject a ManualClock. */
  readonly clock?: Clock;
  /**
   * A scene-local instant to start at (T84, reported extension). Present makes
   * the initial status `paused` with the world advanced once to that instant;
   * absent keeps the idle zero state. One hook instance still owns one timeline.
   */
  readonly atMs?: number;
}

export interface PlayerHandle {
  readonly status: PlayerStatus;
  readonly error: PlayerError | null;
  readonly store: WorldStore;
  play(): void;
  pause(): void;
}

/**
 * Turns the injected source clock into lesson time (docs/TECHNICAL_DESIGN.md
 * §5.1). The source clock is page uptime: `BrowserClock` returns the browser's
 * monotonic uptime, which keeps growing while the page is open. Lesson time
 * must start at zero on the first `play()`, stop on `pause()`, and resume
 * without counting the paused interval. Read raw, page uptime would make a page
 * older than the lesson finish on its first frame and fire every cue, and a
 * pause would let the resumed loop fire every cue due in the paused gap.
 *
 * `now()` is the lesson instant the player and the finish check read: 0 before
 * the first `play()`, the frozen instant while paused, and `source.now() -
 * originMs` while running. Only `start()` and `pause()` move the origin or the
 * freeze, so a source clock that starts at 10,000 and a pause of any length
 * both leave lesson time unchanged.
 */
class LessonClock implements Clock {
  private readonly source: Clock;
  private started = false;
  private originMs = 0;
  /** The lesson instant held while paused; null while running or before start. */
  private frozenMs: number | null = null;

  constructor(source: Clock) {
    this.source = source;
  }

  /** First `play()` anchors lesson zero to the source clock; a resume rebases it. */
  start(): void {
    if (!this.started) {
      this.started = true;
      this.originMs = this.source.now();
      this.frozenMs = null;
      return;
    }
    if (this.frozenMs !== null) {
      // Resume: shift the origin by the frozen instant so the paused interval
      // is not counted as lesson time.
      this.originMs = this.source.now() - this.frozenMs;
      this.frozenMs = null;
    }
  }

  /** Freezes the current lesson instant; later source time is not lesson time. */
  pause(): void {
    if (this.started && this.frozenMs === null) {
      this.frozenMs = this.source.now() - this.originMs;
    }
  }

  /** Starts frozen at an explicit scene-local instant (T84 resume at atMs). */
  seek(atMs: number): void {
    this.started = true;
    this.originMs = 0;
    this.frozenMs = atMs;
  }

  now(): number {
    if (!this.started) {
      return 0;
    }
    if (this.frozenMs !== null) {
      return this.frozenMs;
    }
    return this.source.now() - this.originMs;
  }
}

/** How the runtime reports a discrete state change back to React. */
interface StatusSink {
  readonly setStatus: (status: PlayerStatus) => void;
  readonly setError: (error: PlayerError | null) => void;
}

/**
 * Everything the loop owns: one player, one store, one clock, at most one
 * pending frame (docs/TECHNICAL_DESIGN.md §5.1). It is a plain class so the
 * frame loop and its stop conditions are testable without a component, and so
 * the hook itself stays boring (AGENTS.md §1.5).
 */
class PlayerRuntime {
  private readonly player: Player;
  private readonly store: WorldStore;
  private readonly clock: LessonClock;
  private readonly scheduler: FrameScheduler;
  /** The lesson's whole length in milliseconds; finishing is `now >= this`. */
  private readonly durationMs: number;
  private readonly sink: StatusSink;
  private pendingFrame: number | null = null;

  constructor(options: UsePlayerOptions, sink: StatusSink) {
    this.clock = new LessonClock(options.clock ?? new BrowserClock());
    this.player = createPlayer({
      timeline: options.timeline,
      clock: this.clock,
      graph: options.graph,
      initialWorld: options.initialWorld,
    });
    this.store = createWorldStore(options.initialWorld);
    if (options.atMs !== undefined) {
      this.clock.seek(options.atMs);
      this.player.advance();
      this.store.setWorld(this.player.world());
    }
    this.scheduler = options.scheduler;
    this.durationMs = options.timeline.durationMs;
    this.sink = sink;
  }

  get worldStore(): WorldStore {
    return this.store;
  }

  play(): void {
    this.clock.start();
    this.sink.setError(null);
    this.sink.setStatus('playing');
    this.store.setWorld(this.player.world(), 'play');
    // Exactly one frame in flight: a second play while one is pending must not
    // double the tick rate.
    this.schedule();
  }

  pause(): void {
    this.clock.pause();
    this.cancelPending();
    this.sink.setStatus('paused');
    this.store.setWorld(this.player.world(), 'pause');
  }

  /** Stops the loop; called when the component unmounts. */
  dispose(): void {
    this.cancelPending();
  }

  private schedule(): void {
    if (this.pendingFrame !== null) {
      return;
    }
    this.pendingFrame = this.scheduler.request(this.frame);
  }

  private cancelPending(): void {
    if (this.pendingFrame !== null) {
      this.scheduler.cancel(this.pendingFrame);
      this.pendingFrame = null;
    }
  }

  /** One frame: advance, publish silently, then finish or request the next one. */
  private readonly frame = (): void => {
    this.pendingFrame = null;
    try {
      this.player.advance();
    } catch (thrown) {
      // A refusal other than the player's own typed one is a defect, not a
      // lesson state: it propagates instead of being reported as a play error.
      if (!(thrown instanceof PlayerError)) {
        throw thrown;
      }
      this.sink.setError(thrown);
      this.sink.setStatus('error');
      this.store.setWorld(this.player.world(), 'error');
      return;
    }
    // Silent per-frame write: the world moves at frame rate, React does not.
    this.store.setWorld(this.player.world());
    if (this.clock.now() >= this.durationMs) {
      this.sink.setStatus('finished');
      this.store.setWorld(this.player.world(), 'finish');
      return;
    }
    this.schedule();
  };
}

/**
 * Drives the pure player from a browser-owned clock, one `advance()` per frame.
 * React state changes only on play, pause, finish and error; the world moves on
 * every frame and is published to the mutable store without a re-render
 * (docs/TECHNICAL_DESIGN.md §5.1).
 */
export function usePlayer(options: UsePlayerOptions): PlayerHandle {
  const [status, setStatus] = useState<PlayerStatus>(
    options.atMs === undefined ? 'idle' : 'paused',
  );
  const [error, setError] = useState<PlayerError | null>(null);
  // Player, store and clock are created once per hook instance; a re-render must
  // never rebuild the simulation. The setters are stable, so capturing them here
  // is safe for the instance's lifetime.
  const [runtime] = useState(() => new PlayerRuntime(options, { setStatus, setError }));

  const play = useCallback(() => {
    runtime.play();
  }, [runtime]);

  const pause = useCallback(() => {
    runtime.pause();
  }, [runtime]);

  // Unmount stops the loop: a cancelled frame id is never run by the scheduler.
  useEffect(() => () => runtime.dispose(), [runtime]);

  return useMemo(
    () => ({ status, error, store: runtime.worldStore, play, pause }),
    [status, error, runtime, play, pause],
  );
}

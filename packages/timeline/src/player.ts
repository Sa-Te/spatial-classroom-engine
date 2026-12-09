import type { PrimitiveId } from '@sce/contracts';
import type { SceneGraph } from '@sce/scene/graph';
import type { Clock } from './clock.js';
import { executorFor, type ExecutorContext } from './executor.js';
import type { Timeline, TimelineEntry } from './timeline.js';
import type { WorldState } from './world.js';

/**
 * The typed refusal a player throws when an entry names a primitive with no
 * executor (docs/TECHNICAL_DESIGN.md §10.5, T30). It carries the offending cue
 * and primitive so the failure names what could not be played. T29's table is
 * total, so this is reachable only through an unknown primitive id that slipped
 * past validation; the player refuses rather than skipping or falling back.
 */
export class PlayerError extends Error {
  readonly cueId: string;
  readonly primitive: PrimitiveId;

  constructor(cueId: string, primitive: PrimitiveId) {
    super(`no executor for primitive "${primitive}" (cue "${cueId}")`);
    this.name = 'PlayerError';
    this.cueId = cueId;
    this.primitive = primitive;
  }
}

/** What a player is built from: all four are supplied, none is read from a clock or a module. */
export interface PlayerOptions {
  readonly timeline: Timeline;
  readonly clock: Clock;
  readonly graph: SceneGraph;
  readonly initialWorld: WorldState;
}

/**
 * The deterministic player: one `advance()` per frame, reading the injected
 * clock, applying resolved entries to an immutable world. It owns no time of
 * its own (AGENTS.md §1.2 invariants 2–4).
 */
export interface Player {
  /** Applies one tick's worth of entries at `clock.now()`; reads the clock exactly once. */
  advance(): void;
  /** The current world. */
  world(): WorldState;
  /** The cue ids that have fired, in firing order. */
  firedCueIds(): readonly string[];
}

/**
 * Builds a player over a resolved timeline, a clock and a scene graph
 * (docs/TECHNICAL_DESIGN.md §10.5). Each tick applies two sets in
 * `timeline.entries` order: first the DUE entries (`atMs <= now`, not yet fired,
 * each once), then the RUNNING entries — an active interval re-applies every
 * tick so `scene.animateParam` is sampled frame by frame, and its end instant is
 * applied once more and then closed. Every core executor is an absolute setter,
 * so a due-and-active entry applied twice on its due tick yields the same world.
 *
 * Silence and camera transition policy are NOT here: `NON_CAMERA_IN_SILENCE`
 * (T12) owns silence and T33 owns cut-invalidates-interpolation.
 */
export function createPlayer({ timeline, clock, graph, initialWorld }: PlayerOptions): Player {
  let world = initialWorld;
  let firedCueIds: readonly string[] = [];
  let fired = new Set<string>();
  let closed = new Set<string>();
  // A refusal latches: once an entry cannot be played, every later advance
  // rethrows the same refusal instead of continuing from a half-built world.
  let stuck: PlayerError | null = null;

  function apply(entry: TimelineEntry, targetWorld: WorldState, nowMs: number): WorldState {
    const lookup = executorFor(entry.primitive);
    if (!lookup.ok) {
      throw new PlayerError(entry.cueId, entry.primitive);
    }
    const ctx: ExecutorContext = { sceneGraph: graph, nowMs };
    return lookup.executor(entry, targetWorld, ctx);
  }

  function advance(): void {
    if (stuck !== null) {
      throw stuck;
    }
    // Exactly one clock read per tick; nothing below computes time on its own.
    const nowMs = clock.now();

    // Candidate state, committed only if the whole tick succeeds. A refusal mid
    // tick therefore leaves world, fired and closed exactly as they were.
    let nextWorld = world;
    const nextFiredCueIds = [...firedCueIds];
    const nextFired = new Set(fired);
    const nextClosed = new Set(closed);

    try {
      // DUE: an entry whose atMs has passed and that has not fired, applied once.
      for (const entry of timeline.entries) {
        if (entry.atMs <= nowMs && !nextFired.has(entry.cueId)) {
          nextWorld = apply(entry, nextWorld, nowMs);
          nextFiredCueIds.push(entry.cueId);
          nextFired.add(entry.cueId);
        }
      }

      // RUNNING: re-apply while the interval is active, close once at its end.
      for (const entry of timeline.entries) {
        const endMs = entry.atMs + entry.durationMs;
        if (entry.durationMs > 0 && entry.atMs <= nowMs && nowMs < endMs) {
          nextWorld = apply(entry, nextWorld, nowMs);
        } else if (entry.durationMs > 0 && nowMs >= endMs && !nextClosed.has(entry.cueId)) {
          nextWorld = apply(entry, nextWorld, nowMs);
          nextClosed.add(entry.cueId);
        }
      }
    } catch (error) {
      if (error instanceof PlayerError) {
        stuck = error;
      }
      throw error;
    }

    world = nextWorld;
    firedCueIds = nextFiredCueIds;
    fired = nextFired;
    closed = nextClosed;
  }

  return {
    advance,
    world: () => world,
    firedCueIds: () => firedCueIds,
  };
}

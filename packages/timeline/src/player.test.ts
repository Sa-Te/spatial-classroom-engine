import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { type PrimitiveId } from '@sce/contracts';
import type { AnchorRef, SceneGraph } from '@sce/scene/graph';
import { ManualClock, type Clock } from './clock.js';
import { executorFor } from './executor.js';
import { createPlayer, PlayerError } from './player.js';
import type { Timeline, TimelineEntry } from './timeline.js';
import type { WorldState } from './world.js';

// The player is clock-injected and pure over its inputs (docs/TECHNICAL_DESIGN.md
// §10.5, AGENTS.md §1.2 invariants 2–4). These tests drive it with a ManualClock
// and assert world state at exact instants; no renderer, no DOM, no clock read.

// Read-only views: nothing here may mutate the graph a context holds. The player
// only ever builds `{ sceneGraph: graph, nowMs }`, never a live `Map` for an
// executor (T29's low observation).
const anchors: ReadonlyMap<string, AnchorRef> = new Map<string, AnchorRef>();
const graph: SceneGraph = { anchors };

// A literal initial world keeps the player tests independent of the scene spec
// schema; it is exactly `createInitialWorld`'s shape with two parameters seeded.
function initialWorld(): WorldState {
  return {
    atMs: 0,
    camera: { framing: null, targetAnchor: null },
    teacher: { lookTarget: null, pointTarget: null, hand: null },
    scene: { params: { axisTiltDeg: 23.4, orbitSpeed: 0.5 } },
    light: { sunElevationDeg: null, shadowLengthM: null },
    learner: { grab: null, silenceUntilMs: 0 },
  };
}

function timelineOf(...entries: TimelineEntry[]): Timeline {
  const durationMs = entries.reduce(
    (max, entry) => Math.max(max, entry.atMs + entry.durationMs),
    0,
  );
  return { entries, durationMs, approximateCueIds: [] };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function animateAxisTilt(
  atMs: number,
  from: number,
  to: number,
  durationMs: number,
): TimelineEntry {
  return {
    cueId: 'c-animate',
    atMs,
    primitive: 'scene.animateParam',
    params: { parameter: 'axisTiltDeg', from, to, durationMs },
    track: 'scene',
    durationMs,
    approximate: false,
  };
}

describe('the activate/reapply regression for scene.animateParam', () => {
  it('samples every tick of the interval, so the midpoint is 45 and neither 0 nor 90', () => {
    const clock = new ManualClock();
    const player = createPlayer({
      timeline: timelineOf(animateAxisTilt(0, 0, 90, 1_000)),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    player.advance(); // now = 0
    const atStart = player.world().scene.params.axisTiltDeg;

    clock.advance(250);
    player.advance();
    const quarter = player.world().scene.params.axisTiltDeg;

    clock.advance(250);
    player.advance();
    const midpoint = player.world().scene.params.axisTiltDeg;

    clock.advance(500);
    player.advance(); // now = 1_000, the end instant
    const end = player.world().scene.params.axisTiltDeg;

    expect([atStart, quarter, midpoint, end]).toEqual([0, 22.5, 45, 90]);
    expect(midpoint).toBe(45);
    expect(midpoint).not.toBe(0);
    expect(midpoint).not.toBe(90);
  });
});

describe('due versus running entries', () => {
  it('applies a due entry exactly once and never runs a zero-length interval', () => {
    const clock = new ManualClock();
    // A zero-duration animateParam is due once and never active: if the player
    // re-applied it every tick it would jump from `from` to `to` on the next tick.
    const entry = animateAxisTilt(100, 0, 90, 0);
    const player = createPlayer({
      timeline: timelineOf(entry),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    clock.advance(50);
    player.advance();
    expect(player.world().scene.params.axisTiltDeg).toBe(23.4); // not due yet
    expect(player.firedCueIds()).toEqual([]);

    clock.advance(50);
    player.advance(); // now = 100
    expect(player.world().scene.params.axisTiltDeg).toBe(0); // exactly `from`
    expect(player.firedCueIds()).toEqual(['c-animate']);

    clock.advance(100);
    player.advance(); // now = 200
    expect(player.world().scene.params.axisTiltDeg).toBe(0); // never re-run to 90
    expect(player.firedCueIds()).toEqual(['c-animate']);
  });

  it('reports fired cue ids in timeline order', () => {
    const clock = new ManualClock();
    const early: TimelineEntry = {
      cueId: 'c-early',
      atMs: 100,
      primitive: 'teacher.lookAt',
      params: { target: 'earth.patch' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    };
    const mid: TimelineEntry = {
      cueId: 'c-mid',
      atMs: 200,
      primitive: 'scene.setParam',
      params: { parameter: 'axisTiltDeg', value: 40 },
      track: 'scene',
      durationMs: 0,
      approximate: false,
    };
    const late: TimelineEntry = {
      cueId: 'c-late',
      atMs: 300,
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    };
    const player = createPlayer({
      timeline: timelineOf(early, mid, late),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    clock.advance(300);
    player.advance();

    expect(player.firedCueIds()).toEqual(['c-early', 'c-mid', 'c-late']);
  });
});

describe('closing an interval', () => {
  it('closes at the end instant and leaves the world unchanged on later ticks', () => {
    const clock = new ManualClock();
    const player = createPlayer({
      timeline: timelineOf(animateAxisTilt(0, 0, 90, 1_000)),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    clock.advance(1_000); // the end instant
    player.advance();
    expect(player.world().scene.params.axisTiltDeg).toBe(90);

    const atClose = structuredClone(player.world());
    clock.advance(500);
    player.advance();
    clock.advance(1_000);
    player.advance();

    expect(player.world()).toEqual(atClose);
    expect(player.world().scene.params.axisTiltDeg).toBe(90);
  });

  it('closes when a single tick jumps past the end', () => {
    const clock = new ManualClock();
    const player = createPlayer({
      timeline: timelineOf(animateAxisTilt(0, 0, 90, 1_000)),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    clock.advance(10_000); // one tick, far past the end
    player.advance();
    expect(player.world().scene.params.axisTiltDeg).toBe(90);

    const atClose = structuredClone(player.world());
    clock.advance(1_000);
    player.advance();
    expect(player.world()).toEqual(atClose);
  });
});

// Applying one entry twice at the same instant must not change the world. The
// player may do exactly that on a due-and-active tick; this is why it is safe.
// One case per executor, so a future additive executor cannot hide behind
// another's idempotence.
const idempotentEntries: ReadonlyArray<{ primitive: PrimitiveId; entry: TimelineEntry }> = [
  {
    primitive: 'camera.lockOff',
    entry: {
      cueId: 'c-lock',
      atMs: 0,
      primitive: 'camera.lockOff',
      params: { framing: 'mediumFront' },
      track: 'camera',
      durationMs: 0,
      approximate: false,
    },
  },
  {
    primitive: 'camera.cut',
    entry: {
      cueId: 'c-cut',
      atMs: 0,
      primitive: 'camera.cut',
      params: { framing: 'wideSideProfile' },
      track: 'camera',
      durationMs: 0,
      approximate: false,
    },
  },
  {
    primitive: 'teacher.lookAt',
    entry: {
      cueId: 'c-look',
      atMs: 0,
      primitive: 'teacher.lookAt',
      params: { target: 'earth.patch' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    },
  },
  {
    primitive: 'teacher.point',
    entry: {
      cueId: 'c-point',
      atMs: 0,
      primitive: 'teacher.point',
      params: { hand: 'left', target: 'earth.axis' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    },
  },
  {
    primitive: 'scene.setParam',
    entry: {
      cueId: 'c-set',
      atMs: 0,
      primitive: 'scene.setParam',
      params: { parameter: 'axisTiltDeg', value: 40 },
      track: 'scene',
      durationMs: 0,
      approximate: false,
    },
  },
  {
    primitive: 'scene.animateParam',
    entry: {
      cueId: 'c-anim',
      atMs: 0,
      primitive: 'scene.animateParam',
      params: { parameter: 'orbitSpeed', from: 0, to: 2, durationMs: 2_000 },
      track: 'scene',
      durationMs: 2_000,
      approximate: false,
    },
  },
  {
    primitive: 'light.keyFromSun',
    entry: {
      cueId: 'c-light',
      atMs: 0,
      primitive: 'light.keyFromSun',
      params: { sunElevationDeg: 35 },
      track: 'light',
      durationMs: 0,
      approximate: false,
    },
  },
  {
    primitive: 'learner.holdSilence',
    entry: {
      cueId: 'c-hold',
      atMs: 0,
      primitive: 'learner.holdSilence',
      params: { ms: 1_500 },
      track: 'learner',
      durationMs: 1_500,
      approximate: false,
    },
  },
  {
    primitive: 'learner.enableGrab',
    entry: {
      cueId: 'c-grab',
      atMs: 0,
      primitive: 'learner.enableGrab',
      params: { objectId: 'earth', parameter: 'axisTiltDeg' },
      track: 'learner',
      durationMs: 0,
      approximate: false,
    },
  },
];

describe('executor idempotence under reapplication', () => {
  it.each(idempotentEntries)('$primitive yields a deep-equal world when applied twice', (item) => {
    const nowMs = 12_400;
    const lookup = executorFor(item.entry.primitive);
    if (!lookup.ok) throw new Error(`no executor for ${item.entry.primitive}`);

    const once = lookup.executor(item.entry, initialWorld(), { sceneGraph: graph, nowMs });
    const twice = lookup.executor(item.entry, once, { sceneGraph: graph, nowMs });

    expect(twice).toEqual(once);
  });
});

describe('determinism', () => {
  it('two players fed one script produce deep-equal full world histories', () => {
    const animate = animateAxisTilt(0, 0, 90, 1_000);
    const setMid: TimelineEntry = {
      cueId: 'c-set',
      atMs: 250,
      primitive: 'scene.setParam',
      params: { parameter: 'orbitSpeed', value: 3 },
      track: 'scene',
      durationMs: 0,
      approximate: false,
    };
    const cut: TimelineEntry = {
      cueId: 'c-cut',
      atMs: 100,
      primitive: 'camera.cut',
      params: { framing: 'closeUpFace' },
      track: 'camera',
      durationMs: 0,
      approximate: false,
    };
    const point: TimelineEntry = {
      cueId: 'c-point',
      atMs: 300,
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    };
    const timeline = timelineOf(animate, cut, setMid, point);

    const runPlayer = (): WorldState[] => {
      const clock = new ManualClock();
      const player = createPlayer({ timeline, clock, graph, initialWorld: initialWorld() });
      const history: WorldState[] = [];
      for (const deltaMs of [0, 100, 150, 250, 500, 500, 500]) {
        clock.advance(deltaMs);
        player.advance();
        history.push(structuredClone(player.world()));
      }
      return history;
    };

    const first = runPlayer();
    const second = runPlayer();

    expect(first.length).toBeGreaterThan(0);
    expect(first).toEqual(second);
  });
});

describe('input immutability', () => {
  it('does not mutate a deeply frozen timeline or initial world', () => {
    const timeline = deepFreeze(
      timelineOf(animateAxisTilt(0, 0, 90, 1_000), {
        cueId: 'c-set',
        atMs: 250,
        primitive: 'scene.setParam',
        params: { parameter: 'axisTiltDeg', value: 41 },
        track: 'scene',
        durationMs: 0,
        approximate: false,
      }),
    );
    const world = deepFreeze(initialWorld());
    const timelineBefore = structuredClone(timeline);
    const worldBefore = structuredClone(world);

    const clock = new ManualClock();
    const player = createPlayer({ timeline, clock, graph, initialWorld: world });

    expect(() => {
      clock.advance(500);
      player.advance();
      clock.advance(1_000);
      player.advance();
    }).not.toThrow();

    expect(timeline).toEqual(timelineBefore);
    expect(world).toEqual(worldBefore);
  });
});

describe('playback refusal', () => {
  it('throws PlayerError naming the cue and primitive, and applies no later entry', () => {
    const clock = new ManualClock();
    const before: TimelineEntry = {
      cueId: 'c-before',
      atMs: 0,
      primitive: 'scene.setParam',
      params: { parameter: 'axisTiltDeg', value: 10 },
      track: 'scene',
      durationMs: 0,
      approximate: false,
    };
    // T29's table is total, so an unknown primitive is unreachable through the
    // types. This disclosed cast is the only way to reach the refusal, exactly
    // as T10/T15/T29 did. 'teacher.wave' is not one of the closed nine.
    const refusing = {
      cueId: 'c-bad',
      atMs: 0,
      primitive: 'teacher.wave' as PrimitiveId,
      params: { hand: 'right', target: 'earth.patch' },
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    } as unknown as TimelineEntry;
    const after: TimelineEntry = {
      cueId: 'c-after',
      atMs: 0,
      primitive: 'scene.setParam',
      params: { parameter: 'orbitSpeed', value: 5 },
      track: 'scene',
      durationMs: 0,
      approximate: false,
    };
    const player = createPlayer({
      timeline: timelineOf(before, refusing, after),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    let caught: unknown;
    expect(() => player.advance()).toThrow(PlayerError);
    try {
      player.advance();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PlayerError);
    if (!(caught instanceof PlayerError)) throw new Error('expected a PlayerError');
    expect(caught.name).toBe('PlayerError');
    expect(caught.cueId).toBe('c-bad');
    expect(caught.primitive).toBe('teacher.wave');

    // Atomic: neither the earlier nor the later valid entry reached the world.
    const untouched = initialWorld();
    expect(player.world()).toEqual(untouched);
    expect(player.firedCueIds()).toEqual([]);
  });

  it('rethrows the same refusal on every later advance instead of continuing', () => {
    const clock = new ManualClock();
    const refusing = {
      cueId: 'c-bad',
      atMs: 0,
      primitive: 'teacher.wave' as PrimitiveId,
      params: {},
      track: 'teacher',
      durationMs: 0,
      approximate: false,
    } as unknown as TimelineEntry;
    const player = createPlayer({
      timeline: timelineOf(refusing),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    const firstError = (() => {
      try {
        player.advance();
      } catch (error) {
        return error;
      }
      throw new Error('the first advance did not refuse');
    })();

    expect(() => player.advance()).toThrow(PlayerError);
    try {
      player.advance();
    } catch (error) {
      expect(error).toBeInstanceOf(PlayerError);
      if (error instanceof PlayerError) {
        expect(error.cueId).toBe('c-bad');
        expect(error.primitive).toBe('teacher.wave');
      }
    }
    expect(firstError).toBeInstanceOf(PlayerError);
  });
});

describe('silence is not enforced here', () => {
  it('applies a non-camera entry inside a declared silence; T12 owns that rule', () => {
    const clock = new ManualClock();
    const hold: TimelineEntry = {
      cueId: 'c-hold',
      atMs: 0,
      primitive: 'learner.holdSilence',
      params: { ms: 500 },
      track: 'learner',
      durationMs: 500,
      approximate: false,
    };
    const inside: TimelineEntry = {
      cueId: 'c-inside',
      atMs: 100,
      primitive: 'scene.setParam',
      params: { parameter: 'axisTiltDeg', value: 40 },
      track: 'scene',
      durationMs: 0,
      approximate: false,
    };
    const player = createPlayer({
      timeline: timelineOf(hold, inside),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    clock.advance(100);
    player.advance();

    expect(player.world().scene.params.axisTiltDeg).toBe(40);
    expect(player.world().learner.silenceUntilMs).toBe(500);
  });
});

describe('the clock is read exactly once per tick', () => {
  it('calls now() exactly once per advance and never elsewhere', () => {
    class CountingClock implements Clock {
      private currentMs = 0;
      calls = 0;
      now(): number {
        this.calls += 1;
        return this.currentMs;
      }
      advance(deltaMs: number): number {
        this.currentMs += deltaMs;
        return this.currentMs;
      }
    }

    const clock = new CountingClock();
    const player = createPlayer({
      timeline: timelineOf(animateAxisTilt(0, 0, 90, 1_000)),
      clock,
      graph,
      initialWorld: initialWorld(),
    });

    expect(clock.calls).toBe(0);
    player.advance();
    expect(clock.calls).toBe(1);
    clock.advance(250);
    player.advance();
    expect(clock.calls).toBe(2);
  });
});

describe('player contract shape', () => {
  it('pins advance() to void, world() to WorldState and firedCueIds() to string ids', () => {
    type Player = ReturnType<typeof createPlayer>;
    expectTypeOf<ReturnType<Player['advance']>>().toEqualTypeOf<void>();
    expectTypeOf<ReturnType<Player['world']>>().toEqualTypeOf<WorldState>();
    expectTypeOf<ReturnType<Player['firedCueIds']>>().toEqualTypeOf<readonly string[]>();
  });
});

// A separate, non-vacuous scan of player.ts. This is not a second I/O purity
// test: purity.test.ts already forbids clocks, fetch and fs across src. It checks
// the player itself carries no renderer, database, scene validator or browser
// global.
const PLAYER_SOURCE = readFileSync(new URL('player.ts', import.meta.url), 'utf8');

function importsOf(source: string): string[] {
  const specifiers: string[] = [];
  const pattern = /\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier !== undefined) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

function isForbiddenImport(specifier: string): boolean {
  const cleaned = specifier.trim();
  return (
    cleaned === 'three' ||
    cleaned.startsWith('@react-three/') ||
    cleaned === 'react' ||
    cleaned === 'drizzle-orm' ||
    cleaned === 'pg' ||
    cleaned === 'postgres' ||
    cleaned === '@sce/scene/validate' ||
    cleaned.split('/').includes('db')
  );
}

describe('player.ts source scan', () => {
  it('reads player.ts, so the scan cannot pass vacuously', () => {
    expect(PLAYER_SOURCE.length).toBeGreaterThan(0);
    expect(PLAYER_SOURCE).toContain('export function createPlayer');
    expect(importsOf(PLAYER_SOURCE).length).toBeGreaterThan(0);
  });

  it('imports no renderer, database, react or scene validator', () => {
    const bad = importsOf(PLAYER_SOURCE).filter(isForbiddenImport);
    expect(bad).toEqual([]);
  });

  it('uses no browser global, wall clock or scene graph builder', () => {
    const forbidden = [
      'requestAnimationFrame',
      'window',
      'document',
      'performance.now',
      'Date.now',
      'buildSceneGraph',
      'resolveAnchor',
    ];
    const hits = forbidden.filter((token) => PLAYER_SOURCE.includes(token));
    expect(hits).toEqual([]);
  });
});

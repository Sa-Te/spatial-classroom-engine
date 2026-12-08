import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { PrimitiveIdSchema, type PrimitiveId, type SceneSpec } from '@sce/contracts';
import type { AnchorRef, SceneGraph } from '@sce/scene/graph';
import {
  executorFor,
  type Executor,
  type ExecutorContext,
  type ExecutorLookup,
  type ExecutorTable,
} from './executor.js';
import type { TimelineEntry } from './timeline.js';
import { createInitialWorld, type WorldState } from './world.js';

// Read-only view: a test that needs to add an anchor must build a new map, and
// nothing here can mutate the graph a context is holding (T28's judge finding).
const anchors: ReadonlyMap<string, AnchorRef> = new Map<string, AnchorRef>();
const sceneGraph: SceneGraph = { anchors };

function entry(): TimelineEntry {
  return {
    cueId: 'c1',
    atMs: 0,
    primitive: 'teacher.point',
    params: { hand: 'right', target: 'earth.patch' },
    track: 'teacher',
    durationMs: 0,
    approximate: false,
  };
}

function spec(): SceneSpec {
  return {
    schemaVersion: 1,
    sceneId: 'solar-system',
    anchors: ['earth.patch'],
    objects: [],
    lights: [{ id: 'sun', kind: 'sun' }],
    manipulables: [
      { parameter: 'axisTiltDeg', min: 0, max: 90, default: 23.4, unit: 'deg', affordance: 'grab' },
    ],
  };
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

describe('executor contract shapes', () => {
  it('pins ExecutorContext to exactly sceneGraph and nowMs', () => {
    expectTypeOf<keyof ExecutorContext>().toEqualTypeOf<'sceneGraph' | 'nowMs'>();
    expectTypeOf<ExecutorContext['nowMs']>().toEqualTypeOf<number>();
    expectTypeOf<ExecutorContext['sceneGraph']>().toEqualTypeOf<SceneGraph>();
  });

  it('pins ExecutorTable to a total Record<PrimitiveId, Executor>', () => {
    expectTypeOf<ExecutorTable>().toEqualTypeOf<Record<PrimitiveId, Executor>>();
  });

  it('pins the lookup union arms', () => {
    type Found = Extract<ExecutorLookup, { ok: true }>;
    type Missing = Extract<ExecutorLookup, { ok: false }>;

    expectTypeOf<keyof Found>().toEqualTypeOf<'ok' | 'executor'>();
    expectTypeOf<keyof Missing>().toEqualTypeOf<'ok' | 'code' | 'primitive'>();
    expectTypeOf<Missing['code']>().toEqualTypeOf<'EXECUTOR_MISSING'>();
    expectTypeOf<Missing['primitive']>().toEqualTypeOf<PrimitiveId>();
  });
});

describe('executorFor', () => {
  it('finds an executor for every one of the nine ids, because the table is total', () => {
    expect(PrimitiveIdSchema.options).toHaveLength(9);
    for (const primitive of PrimitiveIdSchema.options) {
      const lookup = executorFor(primitive);

      expect(lookup.ok, `executorFor(${primitive}).ok`).toBe(true);
      if (!lookup.ok) {
        throw new Error(`executorFor(${primitive}) returned ${lookup.code}`);
      }
      expect(typeof lookup.executor, `${primitive} executor`).toBe('function');
    }
  });
});

describe('Executor immutability', () => {
  const ctx: ExecutorContext = { sceneGraph, nowMs: 12_400 };

  it('returns a new world without mutating a deeply frozen input', () => {
    const frozen = deepFreeze(createInitialWorld(spec()));
    const before = structuredClone(frozen);
    const stub: Executor = (_entry, world, execCtx) => ({
      ...world,
      atMs: execCtx.nowMs,
      teacher: { ...world.teacher, pointTarget: 'earth.patch' },
    });

    let result: WorldState | undefined;
    expect(() => {
      result = stub(entry(), frozen, ctx);
    }).not.toThrow();

    expect(frozen).toEqual(before);
    expect(result).not.toBe(frozen);
    expect(result?.atMs).toBe(12_400);
    expect(result?.teacher.pointTarget).toBe('earth.patch');
  });

  it('throws when an implementation mutates the frozen world', () => {
    const frozen = deepFreeze(createInitialWorld(spec()));
    const mutator: Executor = (_entry, world) => {
      (world as { atMs: number }).atMs = 1;
      return world;
    };

    expect(() => mutator(entry(), frozen, ctx)).toThrow();
    expect(frozen.atMs).toBe(0);
  });
});

// A separate, non-vacuous scan of the two new sources. This is not a second I/O
// purity test: purity.test.ts already forbids clocks, fetch and fs across src.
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

function isForbidden(specifier: string): boolean {
  const cleaned = specifier.trim();
  return (
    cleaned === 'three' ||
    cleaned.startsWith('@react-three/') ||
    cleaned === 'react' ||
    cleaned === 'drizzle-orm' ||
    cleaned === 'pg' ||
    cleaned === 'postgres' ||
    cleaned.split('/').includes('db')
  );
}

describe('world.ts and executor.ts source import scan', () => {
  const base = new URL('.', import.meta.url);
  const sources: ReadonlyArray<readonly [string, string]> = [
    ['world.ts', readFileSync(new URL('world.ts', base), 'utf8')],
    ['executor.ts', readFileSync(new URL('executor.ts', base), 'utf8')],
  ];

  it('reads both sources, so a vacuous scan cannot pass', () => {
    for (const [name, source] of sources) {
      expect(source.length, `${name} was read`).toBeGreaterThan(0);
      expect(source, `${name} exports a symbol`).toContain('export');
    }
  });

  it('imports no three, react, drizzle, pg, postgres or db path', () => {
    for (const [name, source] of sources) {
      const bad = importsOf(source).filter(isForbidden);
      expect(bad, `${name} imports ${bad.join(', ')}`).toEqual([]);
    }
  });
});

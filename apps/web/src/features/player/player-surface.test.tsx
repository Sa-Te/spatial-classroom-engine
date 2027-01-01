import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createInitialWorld, type WorldState } from '@sce/timeline';
import { referenceSceneSpec } from '../../../../../packages/timeline/fixtures/reference-scene';
import {
  narrationTextAt,
  parseInstantAt,
  parseInstantAtValue,
  resolvePlayerWorld,
} from './player-surface';

// The /player route mounts the reference cue sheet without a network call or a
// database (docs/TECHNICAL_DESIGN.md §19, `P3-instant-mode`). These tests prove
// the deterministic instant helper as pure data; the renderer itself is never
// mounted in jsdom (no WebGL mock, `P3-render-test`).

function sourceOf(path: string): string {
  const source = readFileSync(join(process.cwd(), path), 'utf8');
  expect(source.length, `${path} read as empty`).toBeGreaterThan(0);
  return source;
}

describe('/player deterministic instant worlds', () => {
  it('resolves the same ?at twice to deep-equal worlds with the framing T33 asserts', () => {
    const first = resolvePlayerWorld(1_000);
    const second = resolvePlayerWorld(1_000);

    expect(first).toEqual(second);
    expect(first.atMs).toBe(1_000);
    expect(first.camera.framing).toBe('wideSideProfile');

    const july = resolvePlayerWorld(4_600);
    expect(july).toEqual(resolvePlayerWorld(4_600));
    expect(july.atMs).toBe(4_600);
    expect(july.camera.framing).toBe('closeUpFace');

    // Two framings, so a constant world cannot satisfy both instants.
    expect(july.camera.framing).not.toBe(first.camera.framing);
  });

  it('yields a non-null initial world when no ?at is present', () => {
    const world: WorldState = resolvePlayerWorld();

    expect(world).not.toBeNull();
    expect(world).toEqual(createInitialWorld(referenceSceneSpec));
    expect(world.atMs).toBe(0);
    expect(world.camera.framing).toBeNull();
  });
});

describe('parseInstantAt', () => {
  it('parses a finite non-negative at query value and keeps the first when repeated', () => {
    expect(parseInstantAt('?at=1000')).toBe(1_000);
    expect(parseInstantAt('at=4600')).toBe(4_600);
    expect(parseInstantAt('?at=0')).toBe(0);
    expect(parseInstantAt('?at=1000&at=4600')).toBe(1_000);
    expect(parseInstantAtValue('4600')).toBe(4_600);
  });

  it('returns null for an absent or malformed at query value', () => {
    expect(parseInstantAt('')).toBeNull();
    expect(parseInstantAt('?foo=1')).toBeNull();
    expect(parseInstantAt('?at=')).toBeNull();
    expect(parseInstantAt('?at=abc')).toBeNull();
    expect(parseInstantAt('?at=NaN')).toBeNull();
    expect(parseInstantAt('?at=Infinity')).toBeNull();
    expect(parseInstantAt('?at=-1')).toBeNull();
    expect(parseInstantAtValue(undefined)).toBeNull();
    expect(parseInstantAtValue('')).toBeNull();
    expect(parseInstantAtValue('-5')).toBeNull();
  });
});

describe('narration text follows the reference utterances', () => {
  it('shows u1 at 1,000 ms and u2 at 4,600 ms', () => {
    expect(narrationTextAt(1_000)).toContain('The sun is low in winter');
    expect(narrationTextAt(4_600)).toContain('In July the sun climbs higher');
    expect(narrationTextAt(1_000)).not.toBe(narrationTextAt(4_600));
  });
});

const SOURCE_SCAN = ['src/app/player/page.tsx', 'src/features/player/player-surface.tsx'] as const;

const BANNED_TOKENS = [
  'drizzle',
  '@/db',
  'server-only',
  'fetch(',
  '/api/',
  'executortable',
  'executorfor',
  'executors/',
] as const;

describe('the /player route and surface stay offline and call no executor', () => {
  it.each(SOURCE_SCAN)('%s imports no database, network or executor code', (path) => {
    const source = sourceOf(path);
    const lowered = source.toLowerCase();

    expect(source, `${path} no longer mounts PlayerSurface`).toContain('PlayerSurface');

    for (const token of BANNED_TOKENS) {
      expect(lowered.includes(token), `${path} contains the banned token "${token}"`).toBe(false);
    }
    expect(/\bfrom\s+['"]pg['"]/.test(source), `${path} imports pg`).toBe(false);
    expect(/from\s+['"][^'"]*executor/i.test(source), `${path} imports an executor`).toBe(false);
  });

  it('page.tsx passes the raw at query to the client surface and calls no client-module export on the server', () => {
    const page = sourceOf('src/app/player/page.tsx');
    const surface = sourceOf('src/features/player/player-surface.tsx');

    // Non-vacuous: the server route renders the client component with the raw
    // query prop, never a parser imported from the `'use client'` module.
    expect(page).toMatch(
      /import\s*\{\s*PlayerSurface\s*\}\s*from\s*['"]@\/features\/player\/player-surface['"]/,
    );
    expect(page).toContain('searchParams');
    expect(page).toContain('<PlayerSurface at={rawAt}');
    expect(page).not.toContain('parseInstantAt');
    expect(page).not.toContain('parseInstantAtValue');

    // The client surface owns the parse and the instant -> live handover.
    expect(surface).toContain('parseInstantAtValue(at)');
    expect(surface).toContain('setStarted(true)');
    expect(surface).toContain('<LivePlayer />');
  });

  it('player-surface.tsx mounts the shared store and subscribes to frame writes for drift', () => {
    const source = sourceOf('src/features/player/player-surface.tsx');

    expect(source).toContain('ReferenceScene');
    // The reference surface is the one component that supplies the signed
    // anchor map; the renderer takes it as a prop (P6W-stored-layout-renderer).
    expect(source).toContain("import { ANCHOR_POSITIONS_M } from './anchors'");
    expect(source).toContain('anchorPositionsM={ANCHOR_POSITIONS_M}');
    expect(source).toContain('DomFallback');
    expect(source).toContain('createDriftReporter');
    expect(source).toContain('subscribeFrames');
    expect(source).toContain('__scePlayer');
    expect(source).toContain('createWorldStore');
    expect(source).not.toContain("from '@sce/scene");
    expect(source).not.toContain('from "@sce/scene');
  });
});

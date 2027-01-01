import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SceneObject, SceneSpec } from '@sce/contracts';
import { ANCHOR_NAMES, ANCHOR_POSITIONS_M, type Vec3M } from './anchors';
import { buildStoredSceneLayout, requireAnchorPositionM } from './stored-layout';

// The stored-scene layout is a pure lookup table (docs/TECHNICAL_DESIGN.md §11):
// the ten signed anchors always exist at their reference positions, declared
// extras get deterministic slots, and declared objects get one each. No renderer
// runs here — these are plain values under node (AGENTS.md §1.10.4).

const PLAYER_DIR = join(process.cwd(), 'src/features/player');

const UNSIGNED_ANCHORS = ['custom.gamma', 'custom.alpha', 'custom.beta'] as const;

function specWith(anchors: readonly string[], objects: readonly SceneObject[] = []): SceneSpec {
  return {
    schemaVersion: 1,
    sceneId: 'stored-layout-test',
    anchors: [...anchors],
    objects: [...objects],
    lights: [],
    manipulables: [],
  };
}

function keyOf(positionM: Vec3M): string {
  return JSON.stringify(positionM);
}

function sortedNames(names: readonly string[]): string[] {
  return [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

describe('buildStoredSceneLayout signed anchors', () => {
  it('returns all ten signed anchors at their reference positions when the spec declares none of them', () => {
    const layout = buildStoredSceneLayout(specWith(['custom.alpha', 'custom.beta']));

    for (const name of ANCHOR_NAMES) {
      const positionM = layout.anchorPositionsM[name];
      expect(positionM, `${name} is missing from the layout anchor map`).toBeDefined();
      expect(positionM).toEqual(ANCHOR_POSITIONS_M[name]);
      expect(keyOf(positionM ?? [Number.NaN, Number.NaN, Number.NaN])).toBe(
        keyOf(ANCHOR_POSITIONS_M[name]),
      );
    }

    // The arbitrary declarations must not replace or shadow a signed anchor.
    expect(layout.anchorPositionsM['custom.alpha']).not.toEqual(ANCHOR_POSITIONS_M.sun);
    expect(layout.anchorPositionsM['custom.beta']).not.toEqual(ANCHOR_POSITIONS_M.sun);
  });

  it('maps a declared signed anchor byte-for-byte to its reference position', () => {
    const layout = buildStoredSceneLayout(specWith(['sun', 'custom.gamma']));

    expect(layout.anchorPositionsM.sun).toEqual(ANCHOR_POSITIONS_M.sun);
    expect(keyOf(layout.anchorPositionsM.sun ?? [Number.NaN, Number.NaN, Number.NaN])).toBe(
      keyOf(ANCHOR_POSITIONS_M.sun),
    );
  });

  it('has the complete map length: ten signed anchors plus every distinct declared anchor', () => {
    const layout = buildStoredSceneLayout(specWith(['sun', ...UNSIGNED_ANCHORS]));

    expect(Object.keys(layout.anchorPositionsM)).toHaveLength(ANCHOR_NAMES.length + 3);
  });

  it('deduplicates a repeated declared anchor into one slot', () => {
    const layout = buildStoredSceneLayout(
      specWith(['custom.alpha', 'custom.alpha', 'custom.beta']),
    );

    expect(Object.keys(layout.anchorPositionsM)).toHaveLength(ANCHOR_NAMES.length + 2);
  });
});

describe('buildStoredSceneLayout unsigned anchor slots', () => {
  it('orders non-signed anchors by sorted name with fixed spacing clear of the signed ten', () => {
    const layout = buildStoredSceneLayout(specWith(UNSIGNED_ANCHORS));
    const sorted = sortedNames(UNSIGNED_ANCHORS);
    const slots = sorted.map((name) => requireAnchorPositionM(layout.anchorPositionsM, name));

    for (const slot of slots) {
      expect([...slot]).toHaveLength(3);
      for (const axisM of slot) {
        expect(Number.isFinite(axisM), 'a non-signed slot carries a non-finite coordinate').toBe(
          true,
        );
      }
    }

    // Fixed spacing: every consecutive pair of sorted names is separated by the
    // same non-zero offset vector.
    const firstDelta = slots.slice(1).map((slot, index) => {
      const previous = slots[index];
      if (previous === undefined) {
        throw new Error('expected a previous slot');
      }
      return [slot[0] - previous[0], slot[1] - previous[1], slot[2] - previous[2]] as const;
    });
    expect(firstDelta).toHaveLength(sorted.length - 1);
    for (const delta of firstDelta) {
      expect(delta).toEqual(firstDelta[0]);
    }
    expect(keyOf(firstDelta[0] ?? [0, 0, 0])).not.toBe(keyOf([0, 0, 0]));

    // Distinct from each other and from every position the signed ten occupy.
    const slotKeys = slots.map(keyOf);
    expect(new Set(slotKeys).size).toBe(slots.length);
    const signedKeys = new Set(ANCHOR_NAMES.map((name) => keyOf(ANCHOR_POSITIONS_M[name])));
    for (const name of sorted) {
      const slot = requireAnchorPositionM(layout.anchorPositionsM, name);
      expect(signedKeys.has(keyOf(slot)), `${name} collides with a signed anchor`).toBe(false);
    }
  });

  it('is deep-equal across two calls and when anchor declarations are reversed', () => {
    const objects: readonly SceneObject[] = [
      { id: 'z', kind: 'sphere' },
      { id: 'a', kind: 'label' },
    ];
    const anchors = ['sun', 'custom.gamma', 'custom.alpha', 'custom.beta'];
    const forward = buildStoredSceneLayout(specWith(anchors, objects));
    const again = buildStoredSceneLayout(specWith(anchors, objects));
    const reversed = buildStoredSceneLayout(
      specWith([...anchors].reverse(), [...objects].reverse()),
    );

    expect(again).toEqual(forward);
    expect(reversed).toEqual(forward);
    expect(keyOf(Object.values(reversed.anchorPositionsM)[0] ?? [0, 0, 0])).toBe(
      keyOf(Object.values(forward.anchorPositionsM)[0] ?? [0, 0, 0]),
    );
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });
});

describe('buildStoredSceneLayout object placeholders', () => {
  const OBJECTS: readonly SceneObject[] = [
    { id: 'z', kind: 'sphere' },
    { id: 'a', kind: 'label' },
    { id: 'm', kind: 'line' },
    { id: 'b', kind: 'sphere' },
  ];

  it('orders objects by kind then id with finite distinct deterministic positions', () => {
    const layout = buildStoredSceneLayout(specWith(['custom.alpha'], OBJECTS));

    expect(layout.objectPositions.map(({ kind, id }) => `${kind}:${id}`)).toEqual([
      'label:a',
      'line:m',
      'sphere:b',
      'sphere:z',
    ]);

    const keys = layout.objectPositions.map(({ positionM }) => keyOf(positionM));
    for (const object of layout.objectPositions) {
      for (const axisM of object.positionM) {
        expect(Number.isFinite(axisM), `${object.id} carries a non-finite coordinate`).toBe(true);
      }
    }
    expect(new Set(keys).size).toBe(layout.objectPositions.length);

    const anchorKeys = new Set(Object.values(layout.anchorPositionsM).map(keyOf));
    for (const object of layout.objectPositions) {
      expect(anchorKeys.has(keyOf(object.positionM)), `${object.id} sits on an anchor`).toBe(false);
    }
  });

  it('is deep-equal across two calls and when object declarations are reversed', () => {
    const forward = buildStoredSceneLayout(specWith(['custom.alpha'], OBJECTS));
    const again = buildStoredSceneLayout(specWith(['custom.alpha'], OBJECTS));
    const reversed = buildStoredSceneLayout(specWith(['custom.alpha'], [...OBJECTS].reverse()));

    expect(again).toEqual(forward);
    expect(reversed).toEqual(forward);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });
});

describe('buildStoredSceneLayout exhaustive invariants', () => {
  it('enumerates every anchor and object position with no non-finite coordinate or duplicate slot', () => {
    const declaredAnchors = ['sun', ...UNSIGNED_ANCHORS];
    const objects: readonly SceneObject[] = [
      { id: 'earth', kind: 'sphere' },
      { id: 'patch-label', kind: 'label' },
      { id: 'axis-line', kind: 'line' },
    ];
    const layout = buildStoredSceneLayout(specWith(declaredAnchors, objects));

    const anchors = Object.entries(layout.anchorPositionsM);
    expect(anchors).toHaveLength(ANCHOR_NAMES.length + UNSIGNED_ANCHORS.length);
    for (const [name, positionM] of anchors) {
      expect([...positionM], `${name} is not a 3-vector`).toHaveLength(3);
      for (const axisM of positionM) {
        expect(Number.isFinite(axisM), `${name} is non-finite`).toBe(true);
      }
    }
    for (const object of layout.objectPositions) {
      for (const axisM of object.positionM) {
        expect(Number.isFinite(axisM), `${object.id} is non-finite`).toBe(true);
      }
    }

    // The reference map itself pinpoints earth and earth.axis at one shared spot
    // (both are the planet root/axis origin), so the ten signed anchors occupy
    // nine unique positions. That documented pair is the only coincidence: every
    // unsigned anchor and every object must occupy its own slot.
    const signedKeys = ANCHOR_NAMES.map((name) => keyOf(ANCHOR_POSITIONS_M[name]));
    expect(new Set(signedKeys).size).toBe(ANCHOR_NAMES.length - 1);
    expect(keyOf(ANCHOR_POSITIONS_M.earth)).toBe(keyOf(ANCHOR_POSITIONS_M['earth.axis']));

    const unsignedKeys = UNSIGNED_ANCHORS.map((name) =>
      keyOf(requireAnchorPositionM(layout.anchorPositionsM, name)),
    );
    const objectKeys = layout.objectPositions.map(({ positionM }) => keyOf(positionM));
    const all = [...new Set(signedKeys), ...unsignedKeys, ...objectKeys];
    const expectedDistinct = new Set(signedKeys).size + unsignedKeys.length + objectKeys.length;

    expect(all).toHaveLength(expectedDistinct);
    expect(new Set(all).size).toBe(expectedDistinct);
  });
});

describe('requireAnchorPositionM', () => {
  it('returns the stored position for a declared anchor', () => {
    const layout = buildStoredSceneLayout(specWith(['custom.alpha']));
    const expected = layout.anchorPositionsM['custom.alpha'];
    expect(expected).toBeDefined();
    expect(requireAnchorPositionM(layout.anchorPositionsM, 'custom.alpha')).toBe(expected);
  });

  it('throws for an anchor the layout does not carry instead of inventing a position', () => {
    const layout = buildStoredSceneLayout(specWith(['custom.alpha']));

    expect(() => requireAnchorPositionM(layout.anchorPositionsM, 'never.declared')).toThrow(
      /never\.declared/,
    );
  });
});

describe('stored-layout.ts purity', () => {
  const BANNED_TOKENS = [
    'Math.random',
    'Date',
    'performance',
    'document',
    'window',
    'three',
    'react',
    'fetch(',
    'setTimeout',
  ] as const;

  it('is a pure module: no clock, randomness, DOM or renderer token', () => {
    const source = readFileSync(join(PLAYER_DIR, 'stored-layout.ts'), 'utf8');

    // Non-vacuity: the scan must read the real layout module.
    expect(source.length).toBeGreaterThan(0);
    expect(source).toContain('export function buildStoredSceneLayout');
    expect(source).toContain('anchorPositionsM');

    for (const token of BANNED_TOKENS) {
      expect(source.includes(token), `stored-layout.ts contains the banned token "${token}"`).toBe(
        false,
      );
    }
  });
});

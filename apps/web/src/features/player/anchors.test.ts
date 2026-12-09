import { describe, expect, it } from 'vitest';
import { ANCHOR_NAMES, ANCHOR_POSITIONS_M, type AnchorName } from './anchors.js';

// The ten signed anchor names are a contract with the art pipeline
// (docs/TECHNICAL_DESIGN.md §11): renaming one is a breaking change, and a cue
// that names a missing anchor must fail rather than fall back to a default.

const SIGNED_ANCHORS = [
  'sun',
  'earth',
  'earth.axis',
  'earth.patch',
  'teacher.root',
  'teacher.hand.left',
  'teacher.hand.right',
  'teacher.eyes',
  'learner.camera',
  'board.surface',
] as const;

describe('ANCHOR_NAMES', () => {
  it('is exactly the ten signed anchor names, in contract order', () => {
    expect([...ANCHOR_NAMES]).toEqual([...SIGNED_ANCHORS]);
    // A duplicate would survive the array comparison only if it replaced a
    // missing name; the set size catches the other direction.
    expect(new Set(ANCHOR_NAMES).size).toBe(SIGNED_ANCHORS.length);
  });

  it('gives every anchor a finite position in metres', () => {
    for (const name of SIGNED_ANCHORS) {
      const positionM = ANCHOR_POSITIONS_M[name];
      expect(positionM, `ANCHOR_POSITIONS_M is missing ${name}`).toBeDefined();
      expect([...positionM]).toHaveLength(3);
      for (const axisM of positionM) {
        expect(Number.isFinite(axisM), `${name} carries a non-finite coordinate`).toBe(true);
      }
    }
  });

  it('rejects a name outside the signed set at compile time', () => {
    // @ts-expect-error 'teacher.hand.middle' is not a signed anchor name.
    const rejected: AnchorName = 'teacher.hand.middle';
    expect(ANCHOR_NAMES.includes(rejected)).toBe(false);
  });
});

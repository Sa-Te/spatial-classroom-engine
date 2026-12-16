import { describe, expect, expectTypeOf, it } from 'vitest';
import type { WorldState } from '@sce/timeline';
import type { Vec3M } from './anchors.js';
import { aimFrom, type AimResult } from './aim.js';

// The aim is pure data (docs/TECHNICAL_DESIGN.md §11). These cases use simple
// metre positions in the ADR 0007 frame so every angle is exact, with no
// renderer, no jsdom canvas and no clock.

/**
 * The fixture positions in metres: eyes and the default right hand at the
 * origin, the left hand at (2, 0, 0). The two look targets and two point
 * targets are chosen so yaw, pitch and each unit direction land exactly.
 */
const POSITIONS: Readonly<Record<string, Vec3M>> = {
  'teacher.eyes': [0, 0, 0],
  'teacher.hand.right': [0, 0, 0],
  'teacher.hand.left': [2, 0, 0],
  'board.surface': [0, 4, -4],
  'earth.patch': [0, 3, 4],
  earth: [-3, 0, -3],
  'earth.axis': [2, 4, 0],
};

function worldOf(teacher: WorldState['teacher']): WorldState {
  return {
    atMs: 0,
    camera: { framing: null, targetAnchor: null },
    teacher,
    scene: { params: {} },
    light: { sunElevationDeg: null, shadowLengthM: null },
    learner: { grab: null, silenceUntilMs: 0 },
  };
}

function successful(result: AimResult): Extract<AimResult, { ok: true }> {
  if (!result.ok) {
    throw new Error(`expected a resolved aim, got refusal ${result.code} at ${result.anchor}`);
  }
  return result;
}

describe('aimFrom geometry', () => {
  it('aims the head and the default right hand at two exact targets', () => {
    const result = aimFrom(
      worldOf({ lookTarget: 'board.surface', pointTarget: 'earth.patch', hand: null }),
      POSITIONS,
    );

    // Eyes (0,0,0) to board.surface (0,4,-4): yaw atan2(0, 4) = 0 degrees,
    // pitch atan2(4, sqrt(0 + 16)) = 45 degrees. The right hand (0,0,0) to
    // earth.patch (0,3,4): (0,3,4) / 5 = a unit direction.
    expect(result).toEqual({
      ok: true,
      aim: {
        head: { yawDeg: 0, pitchDeg: 45 },
        arm: { direction: { x: 0, y: 0.6, z: 0.8 } },
      },
    });
  });

  it('uses the left hand when the world selects it and aims at a second distinct target', () => {
    const result = aimFrom(
      worldOf({ lookTarget: 'earth', pointTarget: 'earth.axis', hand: 'left' }),
      POSITIONS,
    );

    // Eyes (0,0,0) to earth (-3,0,-3): yaw atan2(-3, 3) = -45 degrees, pitch 0.
    // The left hand (2,0,0) to earth.axis (2,4,0): (0,4,0) / 4 = +Y.
    expect(result).toEqual({
      ok: true,
      aim: {
        head: { yawDeg: -45, pitchDeg: 0 },
        arm: { direction: { x: 0, y: 1, z: 0 } },
      },
    });
  });
});

describe('aimFrom null targets', () => {
  it('leaves the head null when only the gaze is unset, keeping the arm', () => {
    const result = successful(
      aimFrom(worldOf({ lookTarget: null, pointTarget: 'earth.patch', hand: null }), POSITIONS),
    );

    expect(result.aim.head).toBeNull();
    expect(result.aim.arm).toEqual({ direction: { x: 0, y: 0.6, z: 0.8 } });
  });

  it('leaves the arm null when only the point is unset, keeping the head', () => {
    const result = successful(
      aimFrom(worldOf({ lookTarget: 'board.surface', pointTarget: null, hand: null }), POSITIONS),
    );

    expect(result.aim.head).toEqual({ yawDeg: 0, pitchDeg: 45 });
    expect(result.aim.arm).toBeNull();
  });

  it('leaves both null for a world that has not aimed, with no refusal invented', () => {
    expect(
      aimFrom(worldOf({ lookTarget: null, pointTarget: null, hand: null }), POSITIONS),
    ).toEqual({
      ok: true,
      aim: { head: null, arm: null },
    });
  });
});

describe('aimFrom refusals', () => {
  it('refuses a look at a missing anchor, carrying its name and no aim payload', () => {
    const result = aimFrom(
      worldOf({ lookTarget: 'sun', pointTarget: null, hand: null }),
      POSITIONS,
    );

    expect(result).toEqual({ ok: false, code: 'ANCHOR_NOT_FOUND', anchor: 'sun' });
    const keys = Object.keys(result);
    expect(keys).not.toContain('aim');
    expect(keys).not.toContain('head');
    expect(keys).not.toContain('arm');
    expect([...keys].sort()).toEqual(['anchor', 'code', 'ok']);
  });

  it('refuses a point from a hand anchor the scene graph does not have', () => {
    const withoutLeftHand: Readonly<Record<string, Vec3M>> = {
      'teacher.eyes': [0, 0, 0],
      'earth.patch': [0, 3, 4],
    };

    expect(
      aimFrom(
        worldOf({ lookTarget: null, pointTarget: 'earth.patch', hand: 'left' }),
        withoutLeftHand,
      ),
    ).toEqual({ ok: false, code: 'ANCHOR_NOT_FOUND', anchor: 'teacher.hand.left' });
  });

  it('refuses coincident eyes and target as a zero-length aim, never a zero or NaN angle', () => {
    const coincident: Readonly<Record<string, Vec3M>> = {
      'teacher.eyes': [0, 0, 0],
      'board.surface': [0, 0, 0],
    };

    const result = aimFrom(
      worldOf({ lookTarget: 'board.surface', pointTarget: null, hand: null }),
      coincident,
    );

    expect(result).toEqual({ ok: false, code: 'ZERO_LENGTH_AIM', anchor: 'board.surface' });
  });

  it('refuses coincident hand and target as a zero-length aim, never a zero direction', () => {
    const coincident: Readonly<Record<string, Vec3M>> = {
      'teacher.hand.right': [0, 0, 0],
      'earth.patch': [0, 0, 0],
    };

    const result = aimFrom(
      worldOf({ lookTarget: null, pointTarget: 'earth.patch', hand: null }),
      coincident,
    );

    expect(result).toEqual({ ok: false, code: 'ZERO_LENGTH_AIM', anchor: 'earth.patch' });
    expect(JSON.stringify(result)).not.toContain('direction');
  });
});

describe('the AimResult type', () => {
  it('pins the whole result so no Three.js type can enter the signature (T18 style)', () => {
    expectTypeOf<AimResult>().toEqualTypeOf<
      | {
          ok: true;
          aim: {
            head: { yawDeg: number; pitchDeg: number } | null;
            arm: { direction: { x: number; y: number; z: number } } | null;
          };
        }
      | { ok: false; code: 'ANCHOR_NOT_FOUND' | 'ZERO_LENGTH_AIM'; anchor: string }
    >();
  });
});

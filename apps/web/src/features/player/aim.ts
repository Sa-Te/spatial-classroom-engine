import type { WorldState } from '@sce/timeline';
import type { Vec3M } from './anchors.js';

/**
 * Teacher deixis as pure data (docs/TECHNICAL_DESIGN.md §11). The geometry lives
 * here and nowhere else: the renderer only applies the result. Right-handed,
 * +Y up, -Z forward, metres (ADR 0007).
 */

export type AimRefusalCode = 'ANCHOR_NOT_FOUND' | 'ZERO_LENGTH_AIM';

export interface HeadAim {
  /** Degrees about the scene's up axis, `atan2(dx, -dz)`. */
  yawDeg: number;
  /** Degrees above the horizon, `atan2(dy, horizontal)`. */
  pitchDeg: number;
}

export interface ArmAim {
  /** Unit vector in metres per metre from the hand anchor toward the point target. */
  direction: { x: number; y: number; z: number };
}

export interface TeacherAim {
  /** `null` when the world names no gaze; never inferred from the arm. */
  head: HeadAim | null;
  /** `null` when the world names no point; never inferred from the head. */
  arm: ArmAim | null;
}

export type AimResult =
  { ok: true; aim: TeacherAim } | { ok: false; code: AimRefusalCode; anchor: string };

const EYES_ANCHOR = 'teacher.eyes';
const LEFT_HAND_ANCHOR = 'teacher.hand.left';
const RIGHT_HAND_ANCHOR = 'teacher.hand.right';

/**
 * The aim for one world. A refusal is `ok: false` with the offending anchor and
 * no aim payload at all: a missing anchor never falls back to a position, and a
 * coincident pair is never turned into a zero vector (GOTCHAS §5.4).
 */
export function aimFrom(
  world: WorldState,
  anchorPositions: Readonly<Record<string, Vec3M>>,
): AimResult {
  let head: HeadAim | null = null;
  if (world.teacher.lookTarget !== null) {
    const eyes = anchorAt(anchorPositions, EYES_ANCHOR);
    if (eyes === null) {
      return refusal('ANCHOR_NOT_FOUND', EYES_ANCHOR);
    }
    const look = anchorAt(anchorPositions, world.teacher.lookTarget);
    if (look === null) {
      return refusal('ANCHOR_NOT_FOUND', world.teacher.lookTarget);
    }
    head = headAimFrom(eyes, look);
    if (head === null) {
      return refusal('ZERO_LENGTH_AIM', world.teacher.lookTarget);
    }
  }

  let arm: ArmAim | null = null;
  if (world.teacher.pointTarget !== null) {
    const handAnchor = world.teacher.hand === 'left' ? LEFT_HAND_ANCHOR : RIGHT_HAND_ANCHOR;
    const hand = anchorAt(anchorPositions, handAnchor);
    if (hand === null) {
      return refusal('ANCHOR_NOT_FOUND', handAnchor);
    }
    const point = anchorAt(anchorPositions, world.teacher.pointTarget);
    if (point === null) {
      return refusal('ANCHOR_NOT_FOUND', world.teacher.pointTarget);
    }
    const direction = unitDirection(hand, point);
    if (direction === null) {
      return refusal('ZERO_LENGTH_AIM', world.teacher.pointTarget);
    }
    arm = { direction };
  }

  return { ok: true, aim: { head, arm } };
}

/** `null` for a name the scene graph does not carry. Never a default position. */
function anchorAt(anchorPositions: Readonly<Record<string, Vec3M>>, name: string): Vec3M | null {
  if (!Object.hasOwn(anchorPositions, name)) {
    return null;
  }
  return anchorPositions[name] ?? null;
}

function refusal(code: AimRefusalCode, anchor: string): AimResult {
  return { ok: false, code, anchor };
}

function headAimFrom(eyes: Vec3M, target: Vec3M): HeadAim | null {
  const dx = target[0] - eyes[0];
  const dy = target[1] - eyes[1];
  const dz = target[2] - eyes[2];

  if (dx === 0 && dy === 0 && dz === 0) {
    return null;
  }

  return {
    yawDeg: (Math.atan2(dx, -dz) * 180) / Math.PI,
    pitchDeg: (Math.atan2(dy, Math.sqrt(dx * dx + dz * dz)) * 180) / Math.PI,
  };
}

function unitDirection(from: Vec3M, to: Vec3M): ArmAim['direction'] | null {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const lengthM = Math.sqrt(dx * dx + dy * dy + dz * dz);

  if (lengthM === 0) {
    return null;
  }

  return { x: dx / lengthM, y: dy / lengthM, z: dz / lengthM };
}

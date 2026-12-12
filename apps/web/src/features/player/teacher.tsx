'use client';

import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { Group, Object3D } from 'three';
import type { WorldState } from '@sce/timeline';
import { ANCHOR_POSITIONS_M, type Vec3M } from './anchors.js';
import { aimFrom, type AimRefusalCode, type ArmAim, type HeadAim } from './aim.js';
import type { WorldStore } from './world-store.js';

/**
 * The aim the rig receives for one world, resolved once per frame from the pure
 * module (docs/TECHNICAL_DESIGN.md §11). A refusal leaves both nodes neutral:
 * `head` and `arm` are `null` and the code says why, so a pose is never invented.
 */
export interface TeacherAimProps {
  readonly head: HeadAim | null;
  readonly arm: ArmAim | null;
  readonly refusal: { readonly code: AimRefusalCode; readonly anchor: string } | null;
}

const DEGREES_TO_RADIANS = Math.PI / 180;

/**
 * Yaw turns the head before pitch tilts it, so the Euler order is `'YXZ'`; the
 * default `'XYZ'` would pitch first and aim the head along the wrong arc.
 */
const HEAD_EULER_ORDER = 'YXZ' as const;

/** The head Euler angles in radians, in `Object3D.rotation.set` argument order. */
export type HeadRotationRad = readonly [
  pitchRad: number,
  yawRad: number,
  rollRad: number,
  order: typeof HEAD_EULER_ORDER,
];

/**
 * Converts a head aim into the rig's Euler rotation. `aimFrom`'s yaw is
 * `atan2(dx, -dz)`: positive toward +X, while a positive rotation about +Y turns
 * -Z toward -X in the ADR 0007 frame. The yaw is therefore negated here, once,
 * or the head turns away from its target. No trig: this file converts units only.
 */
export function headRotationRad(aim: HeadAim | null): HeadRotationRad {
  if (aim === null) {
    return [0, 0, 0, HEAD_EULER_ORDER];
  }
  return [
    aim.pitchDeg * DEGREES_TO_RADIANS,
    -(aim.yawDeg * DEGREES_TO_RADIANS),
    0,
    HEAD_EULER_ORDER,
  ];
}

/** The hand node position: the left anchor only when the world selects it. */
export function selectedHandPositionM(
  hand: WorldState['teacher']['hand'],
  leftHandPositionM: Vec3M,
  rightHandPositionM: Vec3M,
): Vec3M {
  return hand === 'left' ? leftHandPositionM : rightHandPositionM;
}

/** Plain data for the component tree. All geometry is `aimFrom`'s. */
export function teacherAimProps(
  world: WorldState,
  anchorPositions: Readonly<Record<string, Vec3M>>,
): TeacherAimProps {
  const result = aimFrom(world, anchorPositions);
  if (!result.ok) {
    return {
      head: null,
      arm: null,
      refusal: { code: result.code, anchor: result.anchor },
    };
  }
  return { head: result.aim.head, arm: result.aim.arm, refusal: null };
}

export interface TeacherProps {
  readonly store: WorldStore;
  /** `teacher.eyes`: the point the head aim was measured from, passed by the scene. */
  readonly headPositionM: Vec3M;
  /** `teacher.hand.left`. */
  readonly leftHandPositionM: Vec3M;
  /** `teacher.hand.right`, the default hand. */
  readonly rightHandPositionM: Vec3M;
}

/**
 * Applies the aim to the rig each frame. The world is read through the store and
 * written into the Three.js objects directly, so no React state is involved and
 * a new gaze cue needs no remount (AGENTS.md §1.11, §5.1). The scene passes the
 * positions `aimFrom` measures from; a node left at the origin would aim from a
 * point that is not on the rig.
 */
export function Teacher({
  store,
  headPositionM,
  leftHandPositionM,
  rightHandPositionM,
}: TeacherProps) {
  const headRef = useRef<Group | null>(null);
  const handRef = useRef<Object3D | null>(null);

  // One aim map for both the rig placement and `aimFrom`: the props are the
  // authority on the three teacher anchors, so `teacher.eyes` cannot differ
  // between the head mesh and the point the gaze is measured from.
  const aimAnchorPositions = useMemo(
    () => ({
      ...ANCHOR_POSITIONS_M,
      'teacher.eyes': headPositionM,
      'teacher.hand.left': leftHandPositionM,
      'teacher.hand.right': rightHandPositionM,
    }),
    [headPositionM, leftHandPositionM, rightHandPositionM],
  );

  useFrame(() => {
    const world = store.getSnapshot();
    const aimProps = teacherAimProps(world, aimAnchorPositions);

    const head = headRef.current;
    if (head !== null) {
      head.rotation.set(...headRotationRad(aimProps.head));
    }

    const hand = handRef.current;
    if (hand !== null) {
      const handPositionM = selectedHandPositionM(
        world.teacher.hand,
        leftHandPositionM,
        rightHandPositionM,
      );
      hand.position.set(handPositionM[0], handPositionM[1], handPositionM[2]);

      if (aimProps.arm === null) {
        hand.rotation.set(0, 0, 0);
      } else {
        // The direction is already a unit vector; Three's own look-at aims the
        // node along it, so this file computes no angle and no anchor.
        hand.lookAt(
          handPositionM[0] + aimProps.arm.direction.x,
          handPositionM[1] + aimProps.arm.direction.y,
          handPositionM[2] + aimProps.arm.direction.z,
        );
      }
    }
  });

  return (
    <>
      <group
        ref={headRef}
        name="teacher.head"
        position={[headPositionM[0], headPositionM[1], headPositionM[2]]}
      />
      <object3D ref={handRef} name="teacher.hand" />
    </>
  );
}

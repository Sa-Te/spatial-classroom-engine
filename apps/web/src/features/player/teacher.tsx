'use client';

import { useRef } from 'react';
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

/**
 * Applies the aim to the rig each frame. The world is read through the store and
 * written into the Three.js objects directly, so no React state is involved and
 * a new gaze cue needs no remount (AGENTS.md §1.11, §5.1). Placement is the
 * glTF asset's; these nodes exist so the aim has something to turn.
 */
export function Teacher({ store }: { readonly store: WorldStore }) {
  const headRef = useRef<Group | null>(null);
  const handRef = useRef<Object3D | null>(null);

  useFrame(() => {
    const aimProps = teacherAimProps(store.getSnapshot(), ANCHOR_POSITIONS_M);

    const head = headRef.current;
    if (head !== null) {
      if (aimProps.head === null) {
        head.rotation.set(0, 0, 0);
      } else {
        head.rotation.set(
          aimProps.head.pitchDeg * DEGREES_TO_RADIANS,
          aimProps.head.yawDeg * DEGREES_TO_RADIANS,
          0,
        );
      }
    }

    const hand = handRef.current;
    if (hand !== null) {
      if (aimProps.arm === null) {
        hand.rotation.set(0, 0, 0);
      } else {
        // The direction is already a unit vector; Three's own look-at aims the
        // node along it, so this file computes no angle and no anchor.
        hand.lookAt(
          hand.position.x + aimProps.arm.direction.x,
          hand.position.y + aimProps.arm.direction.y,
          hand.position.z + aimProps.arm.direction.z,
        );
      }
    }
  });

  return (
    <>
      <group ref={headRef} name="teacher.head" />
      <object3D ref={handRef} name="teacher.hand" />
    </>
  );
}

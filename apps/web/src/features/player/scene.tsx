'use client';

import { useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PerspectiveCamera } from 'three';
import type { DirectionalLight } from 'three';
import { ANCHOR_POSITIONS_M, type Vec3M } from './anchors.js';
import { cameraPose } from './scene-description.js';
import {
  createReferenceScene,
  sunLight,
  type ReferenceSceneDescription,
  type SurfaceDescription,
} from './reference-scene.js';
import { Teacher } from './teacher.js';
import type { WorldStore } from './world-store.js';

// A directional light carries a direction, not a distance, and a world with no
// light cue is mounted at intensity 0. This position is therefore never lit; the
// first frame overwrites it with the derived sun position.
const UNLIT_LIGHT_POSITION_M: Vec3M = [0, 1, 0];

/**
 * The 3D canvas is presentational (docs/TECHNICAL_DESIGN.md §19): every
 * essential action lives in the DOM (T37) and the pixels are T38's. The
 * component reads the world store once per frame and writes into the Three.js
 * objects directly, so React renders at UI frequency only (AGENTS.md §1.11).
 */
export function ReferenceScene({ store }: { readonly store: WorldStore }) {
  const description = useMemo(() => createReferenceScene(store.getSnapshot()), [store]);

  return (
    <Canvas>
      <SceneContents store={store} description={description} />
    </Canvas>
  );
}

function SceneContents({
  store,
  description,
}: {
  readonly store: WorldStore;
  readonly description: ReferenceSceneDescription;
}) {
  const lightRef = useRef<DirectionalLight | null>(null);
  // `get` reads the renderer's own mutable scene root once per frame; the camera
  // is an engine object, not React state, and a per-frame read allocates nothing.
  const getSceneRoot = useThree((state) => state.get);

  useFrame(() => {
    const world = store.getSnapshot();

    const light = lightRef.current;
    if (light !== null) {
      const sun = sunLight(world.light.sunElevationDeg);
      light.intensity = sun.intensity;
      if (sun.positionM !== null) {
        light.position.set(...sun.positionM);
      }
    }

    const pose = cameraPose(world.camera.framing);
    if (pose !== null) {
      const camera = getSceneRoot().camera;
      camera.position.set(...pose.positionM);
      if (camera instanceof PerspectiveCamera) {
        camera.fov = pose.fovDeg;
        camera.updateProjectionMatrix();
      }
      const targetM = ANCHOR_POSITIONS_M[pose.target];
      camera.lookAt(targetM[0], targetM[1], targetM[2]);
    }
  });

  return (
    <>
      {description.anchors.map((anchor) => (
        <object3D key={anchor.name} name={anchor.name} position={anchor.positionM} />
      ))}
      {description.surfaces.map((surface) => (
        <Surface key={surface.anchor} surface={surface} />
      ))}
      <Teacher
        store={store}
        headPositionM={ANCHOR_POSITIONS_M['teacher.eyes']}
        leftHandPositionM={ANCHOR_POSITIONS_M['teacher.hand.left']}
        rightHandPositionM={ANCHOR_POSITIONS_M['teacher.hand.right']}
      />
      <directionalLight
        ref={lightRef}
        intensity={description.light.intensity}
        position={description.light.positionM ?? UNLIT_LIGHT_POSITION_M}
      />
    </>
  );
}

function Surface({ surface }: { readonly surface: SurfaceDescription }) {
  const positionM = ANCHOR_POSITIONS_M[surface.anchor];

  return (
    <mesh position={positionM}>
      {surface.geometry === 'sphere' ? (
        <sphereGeometry args={[surface.sizeM / 2, 32, 16]} />
      ) : (
        <planeGeometry args={[surface.sizeM, surface.sizeM]} />
      )}
      <meshStandardMaterial />
    </mesh>
  );
}

'use client';

import { useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PerspectiveCamera } from 'three';
import type { DirectionalLight } from 'three';
import type { Vec3M } from './anchors';
import { cameraPose } from './scene-description';
import {
  createReferenceScene,
  sunLight,
  type ReferenceSceneDescription,
  type SurfaceDescription,
} from './reference-scene';
import { requireAnchorPositionM, type AnchorPositionMap } from './stored-layout';
import { Teacher } from './teacher';
import type { WorldStore } from './world-store';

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
export function ReferenceScene({
  store,
  anchorPositionsM,
}: {
  readonly store: WorldStore;
  readonly anchorPositionsM: AnchorPositionMap;
}) {
  const description = useMemo(() => createReferenceScene(store.getSnapshot()), [store]);

  return (
    <Canvas>
      <SceneContents store={store} description={description} anchorPositionsM={anchorPositionsM} />
    </Canvas>
  );
}

function SceneContents({
  store,
  description,
  anchorPositionsM,
}: {
  readonly store: WorldStore;
  readonly description: ReferenceSceneDescription;
  readonly anchorPositionsM: AnchorPositionMap;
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
      const targetM = requireAnchorPositionM(anchorPositionsM, pose.target);
      camera.lookAt(targetM[0], targetM[1], targetM[2]);
    }
  });

  return (
    <>
      {description.anchors.map((anchor) => (
        <object3D
          key={anchor.name}
          name={anchor.name}
          position={requireAnchorPositionM(anchorPositionsM, anchor.name)}
        />
      ))}
      {description.surfaces.map((surface) => (
        <Surface
          key={surface.anchor}
          surface={surface}
          positionM={requireAnchorPositionM(anchorPositionsM, surface.anchor)}
        />
      ))}
      <Teacher store={store} anchorPositionsM={anchorPositionsM} />
      <directionalLight
        ref={lightRef}
        intensity={description.light.intensity}
        position={description.light.positionM ?? UNLIT_LIGHT_POSITION_M}
      />
    </>
  );
}

function Surface({
  surface,
  positionM,
}: {
  readonly surface: SurfaceDescription;
  readonly positionM: Vec3M;
}) {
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

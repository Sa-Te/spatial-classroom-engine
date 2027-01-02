import type { SceneSpec } from '@sce/contracts';
import type { WorldState } from '@sce/timeline';
import { sunLight } from './reference-scene';
import type { SceneRenderDescription } from './scene';
import { requireAnchorPositionM, type StoredSceneLayout } from './stored-layout';

// The stored-scene description adapter (T84, docs/TECHNICAL_DESIGN.md §11): a
// pure function from a stored SceneSpec, the T83 layout and a world to the one
// renderer's plain description data. It builds no renderer and reads no clock:
// declared anchors come from the spec at their layout positions, a sphere object
// becomes a surface at its layout slot, and the light is the derived sun. P8
// owns appearance; these are slots, not art.

const OBJECT_SPHERE_DIAMETER_M = 1;

/**
 * Describes what `scene.tsx` draws for one stored scene. Only the spec's
 * declared anchors are drawn (the layout map keeps all ten signed anchors as a
 * lookup table, not a draw list, `P6W-stored-layout-map`). A missing declared
 * anchor throws through `requireAnchorPositionM` rather than inventing a spot.
 */
export function createStoredSceneDescription(
  sceneSpec: SceneSpec,
  layout: StoredSceneLayout,
  world: WorldState,
): SceneRenderDescription {
  const anchors = [...new Set(sceneSpec.anchors)].map((name) => ({
    name,
    positionM: requireAnchorPositionM(layout.anchorPositionsM, name),
  }));

  // The reference draw path has two surface geometries only; sphere objects get
  // the sphere placeholder, and the remaining kinds stay undrawn placeholders
  // until P8 owns appearance.
  const surfaces = layout.objectPositions
    .filter((object) => object.kind === 'sphere')
    .map((object) => ({
      anchor: object.id,
      geometry: 'sphere' as const,
      sizeM: OBJECT_SPHERE_DIAMETER_M,
      positionM: object.positionM,
    }));

  return {
    anchors,
    surfaces,
    light: sunLight(world.light.sunElevationDeg),
  };
}

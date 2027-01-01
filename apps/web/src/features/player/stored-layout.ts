import type { SceneObject, SceneSpec } from '@sce/contracts';
import { ANCHOR_NAMES, ANCHOR_POSITIONS_M, type Vec3M } from './anchors';

/**
 * The deterministic stored-scene layout (docs/TECHNICAL_DESIGN.md §11): a pure
 * function from a stored SceneSpec to placeholder anchor and object positions.
 * It imports no renderer, no DOM, no clock and no randomness. Visual appearance
 * belongs to P8; these are slots, not art.
 */

/** A position map the renderer reads by anchor name. */
export type AnchorPositionMap = Readonly<Record<string, Vec3M>>;

/** One declared object's placeholder: its id and kind, and where it sits. */
export interface StoredObjectPlacement {
  readonly id: string;
  readonly kind: SceneObject['kind'];
  readonly positionM: Vec3M;
}

/** The complete placeholder layout for one stored scene. */
export interface StoredSceneLayout {
  /**
   * All ten signed anchors at their reference positions, plus every anchor the
   * spec declares. This is a lookup table, not a draw list: a signed anchor the
   * spec does not declare is still present because the camera poses and the
   * teacher aim read it, but it is not drawn as scene art.
   */
  readonly anchorPositionsM: AnchorPositionMap;
  /** One placement per distinct declared object id, ordered by kind then id. */
  readonly objectPositions: readonly StoredObjectPlacement[];
}

const SIGNED_ANCHOR_SET: ReadonlySet<string> = new Set(ANCHOR_NAMES);

/** Fixed slot spacing in metres, shared by unsigned anchors and objects. */
const SLOT_SPACING_M = 1.5;

// Both slot lines start clear of every signed reference coordinate: the signed
// anchors have x in [-1.55, 0.2] and z in [-1.2, 4.5], so x <= -6 at z = -4
// (unsigned anchors) and z = -8 (objects) never collides however many exist.
const ANCHOR_SLOT_ORIGIN_M: Vec3M = [-6, 0, -4];
const OBJECT_SLOT_ORIGIN_M: Vec3M = [-6, 0, -8];

/** Code-unit order, the same on every machine: no locale is consulted. */
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareObjects(left: SceneObject, right: SceneObject): number {
  const byKind = compareText(left.kind, right.kind);
  return byKind !== 0 ? byKind : compareText(left.id, right.id);
}

function slotPositionM(originM: Vec3M, index: number): Vec3M {
  const [originXM, originYM, originZM] = originM;
  return [originXM - index * SLOT_SPACING_M, originYM, originZM];
}

/**
 * Builds the layout. Signed names always reuse their reference position
 * byte-for-byte; every other declared anchor gets a slot ordered by sorted name
 * and every declared object one ordered by kind then id. Reversing the spec's
 * declaration order returns an identical layout.
 */
export function buildStoredSceneLayout(sceneSpec: SceneSpec): StoredSceneLayout {
  const anchorPositionsM: Record<string, Vec3M> = {};
  for (const name of ANCHOR_NAMES) {
    anchorPositionsM[name] = ANCHOR_POSITIONS_M[name];
  }

  const unsignedAnchorNames = [...new Set(sceneSpec.anchors)]
    .filter((name) => !SIGNED_ANCHOR_SET.has(name))
    .sort(compareText);
  unsignedAnchorNames.forEach((name, index) => {
    anchorPositionsM[name] = slotPositionM(ANCHOR_SLOT_ORIGIN_M, index);
  });

  const seenObjectIds = new Set<string>();
  const orderedObjects = [...sceneSpec.objects].sort(compareObjects).filter((object) => {
    if (seenObjectIds.has(object.id)) {
      return false;
    }
    seenObjectIds.add(object.id);
    return true;
  });

  return {
    anchorPositionsM,
    objectPositions: orderedObjects.map((object, index) => ({
      id: object.id,
      kind: object.kind,
      positionM: slotPositionM(OBJECT_SLOT_ORIGIN_M, index),
    })),
  };
}

/**
 * Looks up an anchor position in a supplied layout map. A missing anchor is a
 * hard error: the renderer never falls back to a default position (§1.7.3).
 */
export function requireAnchorPositionM(anchorPositionsM: AnchorPositionMap, anchor: string): Vec3M {
  const positionM = anchorPositionsM[anchor];
  if (positionM === undefined) {
    throw new Error(`the scene layout has no position for anchor "${anchor}"`);
  }
  return positionM;
}

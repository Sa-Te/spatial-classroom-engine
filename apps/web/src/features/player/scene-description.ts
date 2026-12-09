import type { CameraFraming } from '@sce/contracts';
import type { AnchorName, Vec3M } from './anchors.js';

export interface CameraPose {
  readonly positionM: Vec3M;
  readonly target: AnchorName;
  readonly fovDeg: number;
}

/**
 * One pose per framing (docs/TECHNICAL_DESIGN.md §9, §11). The five are distinct
 * by construction — the type is total, so adding a `CameraFraming` without a
 * pose is a compile error rather than a silent default.
 *
 * `overShoulderBoard` aims at `board.surface`, not `earth`: the framing names
 * what the shot follows, and a pose that ignores its own name is a lie.
 */
export const CAMERA_POSES: Record<CameraFraming, CameraPose> = {
  wideSideProfile: { positionM: [-4.2, 1.9, 2.6], target: 'teacher.root', fovDeg: 38 },
  mediumFront: { positionM: [0, 1.7, 3.2], target: 'earth', fovDeg: 42 },
  closeUpFace: { positionM: [-1.0, 1.68, 1.1], target: 'teacher.eyes', fovDeg: 28 },
  wideHighAngle: { positionM: [3.6, 3.4, 3.0], target: 'earth', fovDeg: 46 },
  overShoulderBoard: { positionM: [2.6, 1.9, 1.4], target: 'board.surface', fovDeg: 34 },
};

/**
 * The pose for the world's current framing. `null` means no camera cue has run,
 * and then this returns `null`: the renderer leaves the camera alone rather than
 * inventing a default framing the lesson never asked for (AGENTS.md §1.7.4).
 */
export function cameraPose(framing: CameraFraming | null): CameraPose | null {
  return framing === null ? null : CAMERA_POSES[framing];
}

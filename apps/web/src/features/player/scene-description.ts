import type { CameraFraming } from '@sce/contracts';
import type { AnchorName, Vec3M } from './anchors';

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
 *
 * Each pose also keeps the 2.4 m board plane and 1.2 m Earth sphere inside the
 * 16:9 frame; `camera frame fit` in scene-description.test.ts projects both
 * into NDC to prove it, so a pose that frames only its target anchor fails.
 */
export const CAMERA_POSES: Record<CameraFraming, CameraPose> = {
  wideSideProfile: { positionM: [-4.2, 1.9, 2.6], target: 'teacher.eyes', fovDeg: 38 },
  mediumFront: { positionM: [0, 1.7, 4.2], target: 'earth', fovDeg: 42 },
  closeUpFace: { positionM: [-3.4, 1.8, 2.8], target: 'teacher.eyes', fovDeg: 38 },
  wideHighAngle: { positionM: [3.6, 3.4, 3.0], target: 'earth', fovDeg: 46 },
  overShoulderBoard: { positionM: [3, 1.9, 2.6], target: 'board.surface', fovDeg: 42 },
};

/**
 * The pose for the world's current framing. `null` means no camera cue has run,
 * and then this returns `null`: the renderer leaves the camera alone rather than
 * inventing a default framing the lesson never asked for (AGENTS.md §1.7.4).
 */
export function cameraPose(framing: CameraFraming | null): CameraPose | null {
  return framing === null ? null : CAMERA_POSES[framing];
}

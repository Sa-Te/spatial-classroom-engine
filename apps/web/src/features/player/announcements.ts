import type { AxisParameter } from '@sce/contracts';
import type { PlayerError, WorldState } from '@sce/timeline';
import type { PlayerStatus } from './use-player.js';

/**
 * The frame snapshot the announcer receives (docs/TECHNICAL_DESIGN.md §19,
 * `P3-a11y-announce`). Only four discrete fields may ever produce an
 * announcement: `status`, `error`, `sceneId` and `teacher`. The per-frame fields
 * (`atMs`, animated `scene.params`, `light`, `camera`) are carried because the
 * caller holds one frame state, and are deliberately never compared: they move
 * every frame and announcing them would flood the live region.
 */
export interface AnnouncementInput {
  readonly status: PlayerStatus;
  readonly error: PlayerError | null;
  /** The loaded scene's key; a change means the scene was swapped. */
  readonly sceneId: string;
  readonly teacher: WorldState['teacher'];
  readonly atMs: number;
  readonly scene: { readonly params: Readonly<Partial<Record<AxisParameter, number>>> };
  readonly light: WorldState['light'];
  readonly camera: WorldState['camera'];
}

function errorMessage(error: PlayerError | null): string {
  if (error === null) {
    return 'Playback failed';
  }
  return `Playback failed at cue ${error.cueId} (${error.primitive})`;
}

function sameTeacher(previous: WorldState['teacher'], next: WorldState['teacher']): boolean {
  return (
    previous.lookTarget === next.lookTarget &&
    previous.pointTarget === next.pointTarget &&
    previous.hand === next.hand
  );
}

function teacherMessage(teacher: WorldState['teacher']): string {
  return `Teacher action: look ${teacher.lookTarget ?? 'none'}, point ${
    teacher.pointTarget ?? 'none'
  }, hand ${teacher.hand ?? 'none'}`;
}

/**
 * One pure diff between two frame snapshots. Returns at most one message per
 * call, and only for a discrete change: status (play, resume, pause, finish,
 * error), the scene key, or the teacher tuple. Precedence is status/error, then
 * scene, then teacher; per-frame fields never produce a message.
 */
export function announce(previous: AnnouncementInput, next: AnnouncementInput): string | null {
  if (next.status !== previous.status) {
    if (next.status === 'error') {
      return errorMessage(next.error);
    }
    if (next.status === 'playing') {
      return previous.status === 'paused' ? 'Resumed' : 'Playing';
    }
    if (next.status === 'paused') {
      return 'Paused';
    }
    if (next.status === 'finished') {
      return 'Lesson finished';
    }
    return null;
  }
  if (next.sceneId !== previous.sceneId) {
    return `Scene changed to ${next.sceneId}`;
  }
  if (!sameTeacher(previous.teacher, next.teacher)) {
    return teacherMessage(next.teacher);
  }
  return null;
}

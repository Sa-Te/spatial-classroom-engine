import type { CueSheet, LessonSceneView, LessonView, SceneSpec } from '@sce/contracts';
import type { UtteranceMeasurement } from './fallback.js';
import { resolve } from './resolve.js';
import type { ProblemCode, ResolutionProblem } from './result.js';
import type { Timeline } from './timeline.js';

// The sequenced lesson axis (docs/TECHNICAL_DESIGN.md §10.6, ADR 0022, T80).
// A stored lesson's scenes are laid end to end at cumulative offsets, each scene
// resolved on its own axis by the one resolver. Pure: no clock, no I/O, no
// randomness, and the playlist is plain data a player can hold without a DOM.

/** One scene on the lesson axis. Offsets are milliseconds from the lesson start. */
export interface LessonPlaylistScene {
  /** Position in the ordered playlist, 0..n-1. */
  readonly index: number;
  /** The authored scene id (`sceneSpec.sceneId`), not the stored row uuid. */
  readonly sceneId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly timeline: Timeline;
  readonly cueSheet: CueSheet;
  readonly sceneSpec: SceneSpec;
  /** Utterance measurements keyed by utteranceId; the script text is dropped. */
  readonly utterances: Record<string, UtteranceMeasurement>;
}

/** The whole sequenced lesson: ordered scenes, contiguous offsets and the total. */
export interface LessonPlaylist {
  readonly scenes: readonly LessonPlaylistScene[];
  /** The sum of every scene's `timeline.durationMs`. */
  readonly durationMs: number;
}

/** Where a global lesson instant sits: the scene and its millisecond offset inside it. */
export interface LessonInstantLocation {
  readonly sceneIndex: number;
  readonly localMs: number;
}

/**
 * A scene whose cue sheet the resolver refused. The playlist has no skip/default
 * arm: a lesson with one unplayable scene cannot be sequenced, so this is thrown
 * naming the lesson, the scene and every problem code.
 */
export class LessonPlaylistError extends Error {
  readonly lessonId: string;
  readonly sceneId: string;
  readonly codes: readonly ProblemCode[];
  readonly problems: readonly ResolutionProblem[];

  constructor(lessonId: string, sceneId: string, problems: readonly ResolutionProblem[]) {
    const codes = problems.map((problem) => problem.code);
    super(`lesson ${lessonId} scene '${sceneId}' cannot be played: ${codes.join(', ')}`);
    this.name = 'LessonPlaylistError';
    this.lessonId = lessonId;
    this.sceneId = sceneId;
    this.codes = codes;
    this.problems = problems;
  }
}

/** Why `locateLessonInstant` refused an instant. */
export type LessonInstantRefusal = 'NOT_AN_INTEGER' | 'OUT_OF_RANGE' | 'EMPTY_PLAYLIST';

/** A named refusal for an instant outside the lesson bound; never a silent clamp. */
export class LessonInstantError extends Error {
  readonly atMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly refusal: LessonInstantRefusal;

  constructor(atMs: number, minMs: number, maxMs: number, refusal: LessonInstantRefusal) {
    super(instantRefusalMessage(atMs, minMs, maxMs, refusal));
    this.name = 'LessonInstantError';
    this.atMs = atMs;
    this.minMs = minMs;
    this.maxMs = maxMs;
    this.refusal = refusal;
  }
}

function instantRefusalMessage(
  atMs: number,
  minMs: number,
  maxMs: number,
  refusal: LessonInstantRefusal,
): string {
  switch (refusal) {
    case 'EMPTY_PLAYLIST':
      return `lesson instant atMs=${atMs} has no scene: the playlist is empty; the bound is [0, 0]`;
    case 'NOT_AN_INTEGER':
      return `lesson instant atMs=${String(atMs)} is not a finite integer millisecond; the bound is [${minMs}, ${maxMs}]`;
    case 'OUT_OF_RANGE':
      return `lesson instant atMs=${atMs} is outside the lesson bound [${minMs}, ${maxMs}]`;
  }
}

/** The stored utterances of one scene as the resolver's one measurement table. */
function utterancesOf(scene: LessonSceneView): Record<string, UtteranceMeasurement> {
  const measurements: Record<string, UtteranceMeasurement> = {};
  for (const utterance of scene.utterances) {
    measurements[utterance.utteranceId] = {
      startMs: utterance.startMs,
      durationMs: utterance.durationMs,
      wordTimings: utterance.wordTimings,
    };
  }
  return measurements;
}

/**
 * Builds the sequenced playlist from a stored lesson view. Scenes are ordered by
 * their stored `index` and laid end to end: scene *n* starts where scene *n-1*
 * ended. Each scene's cue sheet goes through the one resolver; a refusal throws
 * `LessonPlaylistError` rather than skipping the scene.
 */
export function buildLessonPlaylist(lesson: LessonView): LessonPlaylist {
  const ordered = [...lesson.scenes].sort((a, b) => a.index - b.index);
  const scenes: LessonPlaylistScene[] = [];
  let elapsedMs = 0;

  for (const scene of ordered) {
    const utterances = utterancesOf(scene);
    const resolution = resolve({ cueSheet: scene.cueSheet, utterances });
    if (!resolution.ok) {
      throw new LessonPlaylistError(lesson.id, scene.sceneSpec.sceneId, resolution.problems);
    }

    const durationMs = resolution.timeline.durationMs;
    scenes.push({
      index: scenes.length,
      sceneId: scene.sceneSpec.sceneId,
      startMs: elapsedMs,
      endMs: elapsedMs + durationMs,
      durationMs,
      timeline: resolution.timeline,
      cueSheet: scene.cueSheet,
      sceneSpec: scene.sceneSpec,
      utterances,
    });
    elapsedMs += durationMs;
  }

  return { scenes, durationMs: elapsedMs };
}

/**
 * Maps a global lesson instant to its scene and scene-local millisecond offset.
 *
 * Boundaries are defined, not emergent: each scene owns the half-open interval
 * `[startMs, endMs)`, so an exact internal boundary belongs to the NEXT scene at
 * localMs 0. `atMs === playlist.durationMs` is the one closed point and belongs
 * to the last scene with localMs equal to that scene's durationMs. A negative,
 * beyond-total, non-finite or fractional instant — or any instant on an empty
 * playlist — throws `LessonInstantError` naming the instant and the bound.
 */
export function locateLessonInstant(playlist: LessonPlaylist, atMs: number): LessonInstantLocation {
  const totalMs = playlist.durationMs;
  const last = playlist.scenes.at(-1);
  if (last === undefined) {
    throw new LessonInstantError(atMs, 0, 0, 'EMPTY_PLAYLIST');
  }
  if (!Number.isFinite(atMs) || !Number.isInteger(atMs)) {
    throw new LessonInstantError(atMs, 0, totalMs, 'NOT_AN_INTEGER');
  }
  if (atMs < 0 || atMs > totalMs) {
    throw new LessonInstantError(atMs, 0, totalMs, 'OUT_OF_RANGE');
  }
  if (atMs === totalMs) {
    return { sceneIndex: last.index, localMs: last.durationMs };
  }

  for (const scene of playlist.scenes) {
    if (atMs >= scene.startMs && atMs < scene.endMs) {
      return { sceneIndex: scene.index, localMs: atMs - scene.startMs };
    }
  }

  // Unreachable for a playlist from buildLessonPlaylist: the half-open intervals
  // cover [0, durationMs) with no gap. Kept as a refusal, never a clamp.
  throw new LessonInstantError(atMs, 0, totalMs, 'OUT_OF_RANGE');
}

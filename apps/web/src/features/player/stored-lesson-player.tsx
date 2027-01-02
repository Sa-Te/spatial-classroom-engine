'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import type { LessonView, SceneSpec } from '@sce/contracts';
import {
  buildLessonPlaylist,
  createInitialWorld,
  locateLessonInstant,
  type Clock,
  type LessonPlaylistScene,
} from '@sce/timeline';
import { DomFallback } from './dom-fallback';
import { ReferenceScene } from './scene';
import { createStoredSceneDescription } from './stored-scene-description';
import { buildStoredSceneLayout } from './stored-layout';
import { usePlayer, type FrameScheduler } from './use-player';
import type { WorldStore } from './world-store';

// The stored-lesson player (T84, docs/TECHNICAL_DESIGN.md §11, §19). It takes
// the LessonView, derives the sequenced playlist itself, runs one active scene
// at a time through its own usePlayer timeline/world/store, and switches at
// the exact half-open boundary: scene n owns localMs < durationMs. The renderer
// is scene.tsx behind an injectable boundary; the controls are DomFallback.

export interface StoredSceneBoundaryProps {
  readonly store: WorldStore;
  readonly sceneSpec: SceneSpec;
}

export type StoredSceneBoundary = ComponentType<StoredSceneBoundaryProps>;

export interface StoredLessonPlayerProps {
  readonly lesson: LessonView;
  /** A global lesson instant to resume at; absent starts at global 0. */
  readonly atMs?: number;
  /** Injectable scene boundary; defaults to the stored 3D scene. */
  readonly scene?: StoredSceneBoundary;
  /** Frame source; production defaults to requestAnimationFrame, tests inject a fake. */
  readonly scheduler?: FrameScheduler;
  /** Time source; defaults to BrowserClock, tests inject a ManualClock. */
  readonly clock?: Clock;
}

type PlayerGraph = Parameters<typeof usePlayer>[0]['graph'];

interface PlayerPosition {
  readonly sceneIndex: number;
  readonly entryLocalMs: number;
  /** Scene-local instant handed to usePlayer; absent means the idle zero state. */
  readonly startLocalMs?: number;
  readonly runKey: number;
}

const RAF_SCHEDULER: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id),
};

/** The default boundary: the existing renderer, described from the stored scene. */
function StoredScene({ store, sceneSpec }: StoredSceneBoundaryProps) {
  const layout = useMemo(() => buildStoredSceneLayout(sceneSpec), [sceneSpec]);
  const description = useMemo(
    () => createStoredSceneDescription(sceneSpec, layout, store.getSnapshot()),
    [sceneSpec, layout, store],
  );
  return (
    <ReferenceScene
      store={store}
      anchorPositionsM={layout.anchorPositionsM}
      description={description}
    />
  );
}

function graphOf(sceneSpec: SceneSpec): PlayerGraph {
  return { anchors: new Map(sceneSpec.anchors.map((name) => [name, { name }])) };
}

/** Every utterance text of each scene, in stored scene order (playlist drops text). */
function narrationLinesOf(lesson: LessonView): readonly string[] {
  return [...lesson.scenes]
    .sort((left, right) => left.index - right.index)
    .map((scene) => scene.utterances.map((utterance) => utterance.text).join(' '));
}

interface SceneSessionProps {
  readonly scene: LessonPlaylistScene;
  readonly last: boolean;
  readonly startLocalMs?: number;
  readonly autoPlay: boolean;
  readonly narration: string;
  readonly sceneIndicator: ReactNode;
  readonly boundary: StoredSceneBoundary;
  readonly scheduler: FrameScheduler;
  readonly clock?: Clock;
  readonly onPlayingChange: (playing: boolean) => void;
  readonly onSceneEnd: () => void;
  readonly onRestart: () => void;
}

function SceneSession({
  scene,
  last,
  startLocalMs,
  autoPlay,
  narration,
  sceneIndicator,
  boundary: Boundary,
  scheduler,
  clock,
  onPlayingChange,
  onSceneEnd,
  onRestart,
}: SceneSessionProps) {
  const player = usePlayer({
    timeline: scene.timeline,
    graph: graphOf(scene.sceneSpec),
    initialWorld: createInitialWorld(scene.sceneSpec),
    scheduler,
    clock,
    atMs: startLocalMs,
  });
  const { status, error, store, play, pause } = player;

  // Only an intermediate scene's finished status ends the scene; the final
  // scene derives its finished announcement on the status itself (no effect).
  useEffect(() => {
    if (status === 'finished' && !last) {
      onSceneEnd();
    }
  }, [status, last, onSceneEnd]);

  // A boundary entered while playing resumes the next scene without a click.
  useEffect(() => {
    if (autoPlay && status === 'paused') {
      play();
    }
  }, [autoPlay, status, play]);

  // The intermediate scene's finished status is the boundary signal, never
  // rendered: only the final scene reaches the finished control state.
  const shownStatus = status === 'finished' && !last ? 'playing' : status;
  const announcement = last && status === 'finished' ? 'Lesson finished' : null;

  return (
    <>
      <Boundary store={store} sceneSpec={scene.sceneSpec} />
      <DomFallback
        status={shownStatus}
        error={error}
        narrationText={narration}
        manipulables={scene.sceneSpec.manipulables}
        sceneIndicator={sceneIndicator}
        store={store}
        announcement={announcement}
        onPlay={() => {
          onPlayingChange(true);
          play();
        }}
        onPause={() => {
          onPlayingChange(false);
          pause();
        }}
        onRestart={onRestart}
      />
    </>
  );
}

/**
 * A lesson is fixed for one mounted player: a new lesson id or version keys a
 * fresh body, so position, playing and the active SceneSession never carry over.
 */
export function StoredLessonPlayer(props: StoredLessonPlayerProps) {
  return <LessonPlayerBody key={`${props.lesson.id}:${props.lesson.version}`} {...props} />;
}

function LessonPlayerBody({
  lesson,
  atMs,
  scene: SceneBoundary = StoredScene,
  scheduler = RAF_SCHEDULER,
  clock,
}: StoredLessonPlayerProps) {
  const playlist = useMemo(() => buildLessonPlaylist(lesson), [lesson]);
  const narrationLines = useMemo(() => narrationLinesOf(lesson), [lesson]);
  const [position, setPosition] = useState<PlayerPosition>(() => {
    if (atMs === undefined) {
      return { sceneIndex: 0, entryLocalMs: 0, runKey: 0 };
    }
    const location = locateLessonInstant(playlist, atMs);
    return {
      sceneIndex: location.sceneIndex,
      entryLocalMs: location.localMs,
      startLocalMs: location.localMs,
      runKey: 0,
    };
  });
  const [playing, setPlaying] = useState(false);
  const total = playlist.scenes.length;

  const onSceneEnd = useCallback(() => {
    setPosition((current) => {
      if (current.sceneIndex >= playlist.scenes.length - 1) {
        return current;
      }
      return {
        sceneIndex: current.sceneIndex + 1,
        entryLocalMs: 0,
        startLocalMs: 0,
        runKey: current.runKey,
      };
    });
  }, [playlist]);

  const onRestart = useCallback(() => {
    setPlaying(false);
    setPosition((current) => ({
      sceneIndex: 0,
      entryLocalMs: 0,
      runKey: current.runKey + 1,
    }));
  }, []);

  const activeScene = playlist.scenes[position.sceneIndex];
  if (activeScene === undefined) {
    throw new Error(`the lesson playlist has no scene at index ${position.sceneIndex}`);
  }

  const sceneIndicator = (
    <p data-scene-index={position.sceneIndex} data-local-ms-at-entry={position.entryLocalMs}>
      Scene {position.sceneIndex + 1} of {total}
    </p>
  );

  return (
    <SceneSession
      key={`${position.runKey}-${position.sceneIndex}`}
      scene={activeScene}
      last={position.sceneIndex === total - 1}
      startLocalMs={position.startLocalMs}
      autoPlay={playing}
      narration={narrationLines[position.sceneIndex] ?? ''}
      sceneIndicator={sceneIndicator}
      boundary={SceneBoundary}
      scheduler={scheduler}
      clock={clock}
      onPlayingChange={setPlaying}
      onSceneEnd={onSceneEnd}
      onRestart={onRestart}
    />
  );
}

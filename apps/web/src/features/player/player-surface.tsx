'use client';

import { useEffect, useRef, useState } from 'react';
import { CueSheetSchema, type Manipulable } from '@sce/contracts';
import {
  createInitialWorld,
  createPlayer,
  ManualClock,
  resolve,
  type PlayerError,
  type Timeline,
  type WorldState,
} from '@sce/timeline';
import cueSheetJson from '../../../../../packages/timeline/fixtures/reference-cue-sheet.json';
import {
  referenceSceneSpec,
  referenceUtterances,
} from '../../../../../packages/timeline/fixtures/reference-scene';
import styles from '@/app/player/player.module.css';
import { ANCHOR_POSITIONS_M } from './anchors';
import { announce, type AnnouncementInput } from './announcements';
import { DomFallback } from './dom-fallback';
import { createDriftReporter, summarizePlaybackDrift, type PlaybackDriftReport } from './drift';
import { ReferenceScene } from './scene';
import {
  usePlayer,
  type FrameScheduler,
  type PlayerStatus,
  type UsePlayerOptions,
} from './use-player';
import { createWorldStore, type WorldStore } from './world-store';

// The mounted /player surface (docs/TECHNICAL_DESIGN.md §19). It loads the T16
// reference lesson from local fixture files — no network request and no
// database connection — and shares one WorldStore between the renderer, the
// pure player and the semantic DOM fallback. With no `atMs` it runs live on the
// browser's real animation frame; with `atMs` it renders the world frozen at
// that instant through a ManualClock and schedules no animation frame at all.

const cueSheet = CueSheetSchema.parse(cueSheetJson);

function referenceTimeline(): Timeline {
  const resolution = resolve({ cueSheet, utterances: referenceUtterances });
  if (!resolution.ok) {
    throw new Error(
      `the reference cue sheet did not resolve: ${JSON.stringify(resolution.problems)}`,
    );
  }
  return resolution.timeline;
}

const TIMELINE = referenceTimeline();

const GRAPH: UsePlayerOptions['graph'] = {
  anchors: new Map(referenceSceneSpec.anchors.map((name) => [name, { name }])),
};

const INITIAL_WORLD = createInitialWorld(referenceSceneSpec);

function referenceManipulable(): Manipulable {
  const manipulable = referenceSceneSpec.manipulables.find(
    (candidate) => candidate.parameter === 'sunElevationDeg',
  );
  if (manipulable === undefined) {
    throw new Error('the reference scene declares no sunElevationDeg manipulable');
  }
  return manipulable;
}

const SUN_MANIPULABLE = referenceManipulable();

interface NarrationSegment {
  readonly startMs: number;
  readonly text: string;
}

function narrationSegments(): readonly NarrationSegment[] {
  const segments = cueSheet.utterances.map((utterance) => {
    const measurement = referenceUtterances[utterance.id];
    if (measurement === undefined) {
      throw new Error(`the reference utterance "${utterance.id}" has no measured speech`);
    }
    return { startMs: measurement.startMs, text: utterance.text };
  });
  if (segments.length === 0) {
    throw new Error('the reference cue sheet declares no utterances');
  }
  return segments.sort((left, right) => left.startMs - right.startMs);
}

const NARRATION_SEGMENTS = narrationSegments();

/** The current utterance text at a lesson instant: u1 before 4,500 ms, u2 after. */
export function narrationTextAt(atMs: number): string {
  const first = NARRATION_SEGMENTS[0];
  if (first === undefined) {
    // Unreachable: narrationSegments refuses an empty sheet at module load.
    throw new Error('the reference cue sheet declares no utterances');
  }
  let current = first;
  for (const segment of NARRATION_SEGMENTS) {
    if (segment.startMs <= atMs) {
      current = segment;
    }
  }
  return current.text;
}

/** One query value as an instant in milliseconds, or null when absent or invalid. */
export function parseInstantAtValue(raw: string | undefined): number | null {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

/** Reads `?at=<ms>` from a search string; null means live playback. */
export function parseInstantAt(search: string): number | null {
  const query = search.startsWith('?') ? search.slice(1) : search;
  return parseInstantAtValue(new URLSearchParams(query).get('at') ?? undefined);
}

/**
 * The deterministic instant world: a ManualClock set to `atMs`, the pure player
 * advanced once, and no animation frame. With no `atMs` this is the initial
 * world the live player starts from, never null (`P3-instant-mode`).
 */
export function resolvePlayerWorld(atMs?: number): WorldState {
  if (atMs === undefined) {
    return INITIAL_WORLD;
  }
  if (!Number.isFinite(atMs) || atMs < 0) {
    throw new Error(`instant atMs must be finite and non-negative, got ${atMs}`);
  }
  const clock = new ManualClock();
  clock.advance(atMs);
  const player = createPlayer({
    timeline: TIMELINE,
    clock,
    graph: GRAPH,
    initialWorld: INITIAL_WORLD,
  });
  player.advance();
  return player.world();
}

export interface PlayerDebugHandle {
  readonly store: WorldStore;
  readonly mode: 'live' | 'instant';
  drift(): PlaybackDriftReport;
}

declare global {
  interface Window {
    __scePlayer?: PlayerDebugHandle;
  }
}

export interface PlayerSurfaceProps {
  /** The raw `?at=` query value, parsed inside this client component. */
  readonly at?: string;
}

const RAF_SCHEDULER: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (id) => cancelAnimationFrame(id),
};

function announcementInput(
  status: PlayerStatus,
  error: PlayerError | null,
  world: WorldState,
): AnnouncementInput {
  return {
    status,
    error,
    sceneId: referenceSceneSpec.sceneId,
    teacher: world.teacher,
    atMs: world.atMs,
    scene: world.scene,
    light: world.light,
    camera: world.camera,
  };
}

/**
 * The route's component. No `at` (or a malformed one) is live playback on the
 * real animation frame; a valid `at` is the frozen instant rendered on a
 * ManualClock until a playback control hands over to live playback.
 */
export function PlayerSurface({ at }: PlayerSurfaceProps) {
  const atMs = parseInstantAtValue(at);
  if (atMs !== null) {
    return <InstantPlayer key={atMs} atMs={atMs} />;
  }
  return <LivePlayer />;
}

function LivePlayer() {
  const [sessionKey, setSessionKey] = useState(0);
  return (
    <LiveSession
      key={sessionKey}
      onRestart={() => {
        setSessionKey((current) => current + 1);
      }}
    />
  );
}

function LiveSession({ onRestart }: { readonly onRestart: () => void }) {
  const player = usePlayer({
    timeline: TIMELINE,
    graph: GRAPH,
    initialWorld: INITIAL_WORLD,
    scheduler: RAF_SCHEDULER,
  });
  const { store, status, error } = player;
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [narrationText, setNarrationText] = useState(() =>
    narrationTextAt(store.getSnapshot().atMs),
  );
  const previousAnnouncement = useRef<AnnouncementInput | null>(null);
  const narrationRef = useRef(narrationText);

  // The live region and the narration text change only on discrete moments:
  // frame writes feed this observer, which calls setState only when `announce`
  // or the utterance actually changes, so per-frame updates render nothing.
  useEffect(() => {
    const observe = (world: WorldState): void => {
      const next = announcementInput(status, error, world);
      const previous = previousAnnouncement.current;
      previousAnnouncement.current = next;
      if (previous !== null) {
        const message = announce(previous, next);
        if (message !== null) {
          setAnnouncement(message);
        }
      }

      const nextNarration = narrationTextAt(world.atMs);
      if (nextNarration !== narrationRef.current) {
        narrationRef.current = nextNarration;
        setNarrationText(nextNarration);
      }
    };

    observe(store.getSnapshot());
    return store.subscribeFrames(observe);
  }, [store, status, error]);

  // T38B reads the shared store and the drift report from this typed handle;
  // it is removed when the surface unmounts.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const reporter = createDriftReporter({ timeline: TIMELINE, store });
    const handle: PlayerDebugHandle = {
      store,
      mode: 'live',
      drift: () => reporter.report(),
    };
    window.__scePlayer = handle;
    return () => {
      if (window.__scePlayer === handle) {
        delete window.__scePlayer;
      }
    };
  }, [store]);

  return (
    <>
      <div className={styles.stage}>
        <ReferenceScene store={store} anchorPositionsM={ANCHOR_POSITIONS_M} />
      </div>
      <div className={styles.controls}>
        <DomFallback
          status={status}
          error={error}
          narrationText={narrationText}
          manipulable={SUN_MANIPULABLE}
          store={store}
          announcement={announcement}
          onPlay={player.play}
          onPause={player.pause}
          onRestart={onRestart}
        />
      </div>
    </>
  );
}

function InstantPlayer({ atMs }: { readonly atMs: number }) {
  const [started, setStarted] = useState(false);
  const [store] = useState<WorldStore>(() => createWorldStore(resolvePlayerWorld(atMs)));

  useEffect(() => {
    if (started || typeof window === 'undefined') {
      return;
    }
    const handle: PlayerDebugHandle = {
      store,
      mode: 'instant',
      // No frame ran and no frame subscription wrote, so playback drift is
      // unmeasured in instant mode; the empty report is by design.
      drift: () => summarizePlaybackDrift([]),
    };
    window.__scePlayer = handle;
    return () => {
      if (window.__scePlayer === handle) {
        delete window.__scePlayer;
      }
    };
  }, [store, started]);

  if (started) {
    return <LivePlayer />;
  }

  // The frozen snapshot's Resume and Restart controls hand over to live
  // playback instead of being dead controls. No animation frame is scheduled
  // until one of them is activated.
  const handOverToLive = (): void => {
    setStarted(true);
  };

  return (
    <>
      <div className={styles.stage}>
        <ReferenceScene store={store} anchorPositionsM={ANCHOR_POSITIONS_M} />
      </div>
      <div className={styles.controls}>
        <DomFallback
          status="paused"
          error={null}
          narrationText={narrationTextAt(atMs)}
          manipulable={SUN_MANIPULABLE}
          store={store}
          announcement={null}
          onPlay={handOverToLive}
          onPause={handOverToLive}
          onRestart={handOverToLive}
        />
      </div>
    </>
  );
}

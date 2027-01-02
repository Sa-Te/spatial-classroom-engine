'use client';

import type { LessonView } from '@sce/contracts';
import type { Clock } from '@sce/timeline';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  StoredLessonPlayer,
  type StoredLessonPlayerControl,
  type StoredSceneBoundary,
} from '@/features/player/stored-lesson-player';
import type { FrameScheduler } from '@/features/player/use-player';
import { AskPanel } from './ask-panel';
import { BuildPanel } from './build-panel';
import { GENERIC_LESSON_ERROR, getLesson as apiGetLesson, type LessonOutcome } from './learner-api';
import { ModerationControls } from './moderation-controls';
import { NotesView } from './notes-view';
import styles from './session.module.css';

// The session wrapper (T85, docs/TECHNICAL_DESIGN.md §14, §19). The thin
// server page awaits the route params and hands this client component the
// session id and the parsed ?atMs= seed. The wrapper owns the getLesson probe
// and renders exactly one of four states: loading, error, not-built, ready.
// The player control ref is read at submit time only, never as React state.

type WrapperState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly code: string | null; readonly message: string }
  | { readonly kind: 'not-built' }
  | { readonly kind: 'ready'; readonly lesson: LessonView };

export interface SessionWrapperProps {
  readonly sessionId: string;
  readonly atMs: number;
  /** Test seams forwarded to StoredLessonPlayer; production passes none. */
  readonly playerScene?: StoredSceneBoundary;
  readonly playerScheduler?: FrameScheduler;
  readonly playerClock?: Clock;
}

type LessonProbe = (sessionId: string) => Promise<LessonOutcome>;

function stateOfOutcome(outcome: LessonOutcome): WrapperState {
  if (outcome.ok) {
    return { kind: 'ready', lesson: outcome.lesson };
  }
  if (outcome.code === 'LESSON_NOT_READY') {
    return { kind: 'not-built' };
  }
  return { kind: 'error', code: outcome.code, message: outcome.message };
}

/** What the wrapper already knows about a not-built session, with no network. */
const CACHED_NOT_BUILT: LessonOutcome = {
  ok: false,
  code: 'LESSON_NOT_READY',
  message: 'The lesson is not ready yet.',
};

export function SessionWrapper({
  sessionId,
  atMs,
  playerScene,
  playerScheduler,
  playerClock,
}: SessionWrapperProps) {
  const [state, setState] = useState<WrapperState>({ kind: 'loading' });
  // Monotonic token: a reply from a superseded probe or after unmount is ignored.
  const probeTokenRef = useRef(0);
  const controlRef = useRef<StoredLessonPlayerControl | null>(null);

  const startProbe = useCallback(() => {
    const token = probeTokenRef.current + 1;
    probeTokenRef.current = token;
    void apiGetLesson(sessionId)
      .then((outcome) => {
        if (probeTokenRef.current !== token) return;
        setState(stateOfOutcome(outcome));
      })
      .catch(() => {
        if (probeTokenRef.current !== token) return;
        setState({ kind: 'error', code: null, message: GENERIC_LESSON_ERROR });
      });
  }, [sessionId]);

  // The first probe runs on mount; the initial state is already loading, so the
  // effect itself sets no state synchronously.
  useEffect(() => {
    startProbe();
    return () => {
      probeTokenRef.current += 1;
    };
  }, [startProbe]);

  // BuildPanel takes this cached outcome instead of probing the network again;
  // the wrapper is the one owner of the getLesson probe (P6W-build-to-ready).
  const cachedProbe = useCallback<LessonProbe>(() => Promise.resolve(CACHED_NOT_BUILT), []);
  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    startProbe();
  }, [startProbe]);
  const handleReady = useCallback(() => {
    setState({ kind: 'loading' });
    startProbe();
  }, [startProbe]);

  const readAtMs = useCallback(() => controlRef.current?.getGlobalAtMs() ?? atMs, [atMs]);
  const pauseLesson = useCallback(() => {
    controlRef.current?.pause();
  }, []);
  const resumeLesson = useCallback(() => {
    controlRef.current?.resume();
  }, []);

  if (state.kind === 'loading') {
    return (
      <section className={styles.panel} aria-label="Lesson">
        <div className={styles.status} role="status" aria-live="polite">
          Loading the lesson…
        </div>
      </section>
    );
  }

  if (state.kind === 'error') {
    return (
      <section className={styles.panel} aria-label="Lesson">
        <p className={styles.alert} role="alert">
          {state.code === null ? state.message : `${state.code}: ${state.message}`}
        </p>
        <button className={styles.button} type="button" onClick={retry}>
          Retry
        </button>
      </section>
    );
  }

  if (state.kind === 'not-built') {
    // Only the build panel: asking or generating notes without a lesson can
    // only fail, so neither panel is mounted here.
    return <BuildPanel sessionId={sessionId} getLesson={cachedProbe} onReady={handleReady} />;
  }

  return (
    <>
      <StoredLessonPlayer
        lesson={state.lesson}
        atMs={atMs}
        controlRef={controlRef}
        scene={playerScene}
        scheduler={playerScheduler}
        clock={playerClock}
      />
      <AskPanel sessionId={sessionId} atMs={atMs} readAtMs={readAtMs} />
      <NotesView sessionId={sessionId} />
      <ModerationControls
        sessionId={sessionId}
        onPauseLesson={pauseLesson}
        onResumeLesson={resumeLesson}
      />
    </>
  );
}

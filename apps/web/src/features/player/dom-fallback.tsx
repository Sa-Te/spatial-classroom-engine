'use client';

import type { Manipulable } from '@sce/contracts';
import type { ReactNode } from 'react';
import type { PlayerError } from '@sce/timeline';
import { ManipulableControl } from './manipulable';
import type { PlayerStatus } from './use-player';
import type { WorldStore } from './world-store';

// The semantic DOM fallback (docs/TECHNICAL_DESIGN.md §19): every essential
// action is a real labelled element with no renderer. Presentational on purpose
// — the handlers are injected, so T38 mounts it with the real player handle and
// the restart wiring. It adopts T36's ManipulableControl as-is (no second
// control) and carries no CSS motion and no inline styles.

export interface DomFallbackProps {
  readonly status: PlayerStatus;
  readonly error: PlayerError | null;
  readonly narrationText: string;
  /** One reusable parameter control; the reference surface still passes one. */
  readonly manipulable?: Manipulable;
  /**
   * The active scene's whole list, one control each (T84). Wins over
   * `manipulable` when both are supplied; absent and empty both render none.
   */
  readonly manipulables?: readonly Manipulable[];
  /** Optional scene position text rendered at the top of the Lesson player landmark (T84). */
  readonly sceneIndicator?: ReactNode;
  readonly store: WorldStore;
  readonly announcement: string | null;
  readonly onPlay: () => void;
  readonly onPause: () => void;
  readonly onRestart: () => void;
}

function playLabel(status: PlayerStatus): string {
  if (status === 'playing') {
    return 'Pause';
  }
  if (status === 'paused') {
    return 'Resume';
  }
  return 'Play';
}

export function DomFallback({
  status,
  error,
  narrationText,
  manipulable,
  manipulables,
  sceneIndicator,
  store,
  announcement,
  onPlay,
  onPause,
  onRestart,
}: DomFallbackProps) {
  const playing = status === 'playing';
  const controls = manipulables ?? (manipulable === undefined ? [] : [manipulable]);

  return (
    <section aria-label="Lesson player">
      {sceneIndicator}
      <button type="button" data-status={status} onClick={playing ? onPause : onPlay}>
        {playLabel(status)}
      </button>
      <button type="button" onClick={onRestart}>
        Restart
      </button>
      {controls.map((control) => (
        <ManipulableControl key={control.parameter} manipulable={control} store={store} />
      ))}
      <p>{narrationText}</p>
      {error !== null ? <p>Playback error: {error.message}</p> : null}
      <div role="status" aria-live="polite">
        {announcement ?? ''}
      </div>
    </section>
  );
}

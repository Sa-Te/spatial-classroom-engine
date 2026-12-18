'use client';

import type { ModerationAction } from '@sce/contracts';
import { useState, type FormEvent } from 'react';
import { postSignal } from './learner-api';
import { detectModeration } from './moderation-detector';
import styles from './session.module.css';

// The moderation controls (docs/TECHNICAL_DESIGN.md §14, §19, P4-mod-controls).
// Pause lesson and Resume lesson are reversible and honest about scope: they
// only call the injected clock callbacks, never the server, and never change
// the recorded moderation state (P4-ladder-monotone). No de-escalation exists.

function noop(): void {}

type ModerationState = ModerationAction | 'clear';

interface ControlError {
  readonly code: string | null;
  readonly message: string;
}

export interface ModerationControlsProps {
  readonly sessionId: string;
  readonly onPauseLesson?: () => void;
  readonly onResumeLesson?: () => void;
}

export function ModerationControls({
  sessionId,
  onPauseLesson,
  onResumeLesson,
}: ModerationControlsProps) {
  const [reportText, setReportText] = useState('');
  const [moderationState, setModerationState] = useState<ModerationState>('clear');
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState<ControlError | null>(null);
  const pauseLesson = onPauseLesson ?? noop;
  const resumeLesson = onResumeLesson ?? noop;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setStatusMessage('');
    const signal = detectModeration({ text: reportText });
    if (signal === null) {
      setStatusMessage('Nothing detected in that report. No report was sent.');
      return;
    }
    const outcome = await postSignal(sessionId, signal);
    if (!outcome.ok) {
      setError({ code: outcome.code, message: outcome.message });
      return;
    }
    setModerationState(outcome.decision.action);
    if (outcome.decision.action === 'pause') {
      pauseLesson();
    }
  }

  return (
    <section className={styles.panel} aria-label="Moderation controls">
      <h2>Moderation</h2>
      <form className={styles.form} onSubmit={handleSubmit}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="moderation-report">
            Report text
          </label>
          <textarea
            className={styles.control}
            id="moderation-report"
            value={reportText}
            onChange={(event) => setReportText(event.target.value)}
          />
        </div>
        <button className={styles.submit} type="submit">
          Report
        </button>
      </form>

      <div className={styles.state} role="group" aria-label="Moderation state">
        Moderation state: {moderationState}
      </div>

      <div className={styles.status} role="status" aria-live="polite">
        {statusMessage}
      </div>

      {error !== null ? (
        <p className={styles.alert} role="alert">
          {error.code !== null ? `${error.code}: ` : ''}
          {error.message}
        </p>
      ) : null}

      <div className={styles.actions}>
        <button className={styles.button} type="button" onClick={pauseLesson}>
          Pause lesson
        </button>
        <button className={styles.button} type="button" onClick={resumeLesson}>
          Resume lesson
        </button>
      </div>
    </section>
  );
}

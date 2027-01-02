'use client';

import type { TutorAnswer } from '@sce/contracts';
import { useState, type FormEvent } from 'react';
import { askTutor } from './learner-api';
import styles from './session.module.css';

// The session ask panel (docs/TECHNICAL_DESIGN.md §14, §19, P4-web-ask-*).
// The transcript is client state only: no fetch on mount and no history read.
// The resume link carries session identity and the global lesson instant, so
// the session page resumes the stored player there (P6W-resume-href).

interface TranscriptEntry {
  readonly question: string;
  readonly answer: TutorAnswer;
}

interface AskError {
  readonly code: string | null;
  readonly message: string;
}

export interface AskPanelProps {
  readonly sessionId: string;
  /** The ?atMs= seed, used when no live reader is supplied. */
  readonly atMs: number;
  /**
   * Reads the live player instant at submit time only (T85, P6W-ask-live-atms);
   * never per-frame React state. Absent falls back to the numeric atMs seed.
   */
  readonly readAtMs?: () => number;
}

export function AskPanel({ sessionId, atMs, readAtMs }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [transcript, setTranscript] = useState<readonly TranscriptEntry[]>([]);
  const [error, setError] = useState<AskError | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const questionEmpty = question.trim() === '';

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (questionEmpty) {
      return;
    }
    setError(null);
    const submittedAtMs = readAtMs === undefined ? atMs : readAtMs();
    const outcome = await askTutor(sessionId, { text: question, atMs: submittedAtMs });
    if (!outcome.ok) {
      setError({ code: outcome.code, message: outcome.message });
      return;
    }
    setTranscript((current) => [...current, { question, answer: outcome.answer }]);
    setQuestion('');
    setAnnouncement(`New answer ${outcome.answer.id}: ${outcome.answer.answer}`);
  }

  return (
    <section className={styles.panel}>
      <form className={styles.form} onSubmit={handleSubmit} aria-label="Ask about this lesson">
        <div className={styles.field}>
          <label className={styles.label} htmlFor="ask-question">
            Question
          </label>
          <textarea
            className={styles.control}
            id="ask-question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </div>
        <button className={styles.submit} type="submit" disabled={questionEmpty}>
          Ask
        </button>
      </form>

      <div className={styles.status} role="status" aria-live="polite">
        {announcement}
      </div>

      {error !== null ? (
        <p className={styles.alert} role="alert">
          {error.code !== null ? `${error.code}: ` : ''}
          {error.message}
        </p>
      ) : null}

      <h2>Transcript</h2>
      <ol className={styles.transcript} aria-label="Transcript">
        {transcript.map((entry) => (
          <li key={entry.answer.id} className={styles.transcriptEntry}>
            <p>Question: {entry.question}</p>
            <p>Answer: {entry.answer.answer}</p>
            <p>Claims: {entry.answer.groundedClaimIds.join(', ')}</p>
            <a
              className={styles.link}
              href={`/sessions/${sessionId}?atMs=${entry.answer.resume.atMs}`}
            >
              Resume lesson at {entry.answer.resume.atMs} ms
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

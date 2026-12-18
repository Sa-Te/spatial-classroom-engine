'use client';

import { AudienceProfileSchema, type AudienceProfile, type SessionView } from '@sce/contracts';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { AgeGate } from './age-gate';
import {
  AGE_BAND,
  DEFAULT_TEACHER_ID,
  FALLBACK_TEACHERS,
  createSession,
  fetchTeachers,
  type TeacherOption,
} from './learner-api';
import styles from './learner-entry.module.css';

// The learner entry form (docs/TECHNICAL_DESIGN.md §14, §19, P4-entry-*). Native
// labelled controls only. The checkbox gate is convenience; the submit handler
// refuses an unchecked submit so a programmatic form submit cannot reach the API,
// and the POST body always carries the literal attestation for T45's server gate.

const READING_LEVEL_OPTIONS = AudienceProfileSchema.shape.readingLevel.options;
const PRIOR_KNOWLEDGE_OPTIONS = AudienceProfileSchema.shape.priorKnowledge.options;
const PACE_OPTIONS = AudienceProfileSchema.shape.pace.options;

type ReadingLevel = AudienceProfile['readingLevel'];
type PriorKnowledge = AudienceProfile['priorKnowledge'];
type Pace = AudienceProfile['pace'];

interface SubmitError {
  readonly code: string | null;
  readonly message: string;
}

function firstOption<T>(options: readonly T[], field: string): T {
  const first = options[0];
  if (first === undefined) {
    throw new Error(`AudienceProfileSchema.${field} declares no options`);
  }
  return first;
}

function selectHandler<T extends string>(
  options: readonly T[],
  setValue: (value: T) => void,
): (event: ChangeEvent<HTMLSelectElement>) => void {
  return (event) => {
    const next = options.find((option) => option === event.target.value);
    if (next !== undefined) {
      setValue(next);
    }
  };
}

export function LearnerEntry() {
  const [topic, setTopic] = useState('');
  const [readingLevel, setReadingLevel] = useState<ReadingLevel>(() =>
    firstOption(READING_LEVEL_OPTIONS, 'readingLevel'),
  );
  const [priorKnowledge, setPriorKnowledge] = useState<PriorKnowledge>(() =>
    firstOption(PRIOR_KNOWLEDGE_OPTIONS, 'priorKnowledge'),
  );
  const [pace, setPace] = useState<Pace>(() => firstOption(PACE_OPTIONS, 'pace'));
  const [teachers, setTeachers] = useState<readonly TeacherOption[]>(FALLBACK_TEACHERS);
  const [teacherId, setTeacherId] = useState(DEFAULT_TEACHER_ID);
  const [gateAccepted, setGateAccepted] = useState(false);
  const [session, setSession] = useState<SessionView | null>(null);
  const [submitError, setSubmitError] = useState<SubmitError | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadTeachers(): Promise<void> {
      const options = await fetchTeachers();
      if (!cancelled) {
        setTeachers(options);
      }
    }
    void loadTeachers();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!gateAccepted) {
      return;
    }
    setSubmitError(null);
    setSession(null);
    const outcome = await createSession({
      topic,
      audience: { readingLevel, priorKnowledge, pace },
      teacherId: teacherId === '' ? undefined : teacherId,
    });
    if (outcome.ok) {
      setSession(outcome.session);
      return;
    }
    setSubmitError({ code: outcome.code, message: outcome.message });
  }

  return (
    <div className={styles.entry}>
      <form className={styles.form} onSubmit={handleSubmit} aria-label="Learner entry">
        <div className={styles.field}>
          <label className={styles.label} htmlFor="entry-topic">
            Topic
          </label>
          <input
            className={styles.control}
            id="entry-topic"
            type="text"
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
          />
        </div>

        <fieldset className={styles.group}>
          <legend className={styles.legend}>Audience</legend>
          <p
            className={styles.statement}
          >{`Age band: ${AGE_BAND}. This service is for learners aged ${AGE_BAND} only.`}</p>
          <div className={styles.fieldGrid}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="entry-reading-level">
                Reading level
              </label>
              <select
                className={styles.control}
                id="entry-reading-level"
                value={readingLevel}
                onChange={selectHandler(READING_LEVEL_OPTIONS, setReadingLevel)}
              >
                {READING_LEVEL_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="entry-prior-knowledge">
                Prior knowledge
              </label>
              <select
                className={styles.control}
                id="entry-prior-knowledge"
                value={priorKnowledge}
                onChange={selectHandler(PRIOR_KNOWLEDGE_OPTIONS, setPriorKnowledge)}
              >
                {PRIOR_KNOWLEDGE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="entry-pace">
                Pace
              </label>
              <select
                className={styles.control}
                id="entry-pace"
                value={pace}
                onChange={selectHandler(PACE_OPTIONS, setPace)}
              >
                {PACE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </fieldset>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="entry-teacher">
            Teacher (optional)
          </label>
          <select
            className={styles.control}
            id="entry-teacher"
            value={teacherId}
            onChange={(event) => setTeacherId(event.target.value)}
          >
            <option value="">Server default</option>
            {teachers.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className={styles.gate}>
          <AgeGate accepted={gateAccepted} onChange={setGateAccepted} />
        </div>

        <button className={styles.submit} type="submit" disabled={!gateAccepted}>
          Start session
        </button>
      </form>

      <div className={styles.status} role="status" aria-live="polite">
        {session === null ? (
          ''
        ) : (
          <>
            {`Session ${session.id} (state: ${session.state})`}{' '}
            <a href={`/sessions/${session.id}`}>Open session</a>
          </>
        )}
      </div>

      {submitError !== null ? (
        <p className={styles.alert} role="alert">
          {submitError.code !== null ? `${submitError.code}: ` : ''}
          {submitError.message}
        </p>
      ) : null}
    </div>
  );
}

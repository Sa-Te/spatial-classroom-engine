'use client';

import { BUILD_EVENT_STATES } from '@sce/contracts';
import { useEffect, useRef, useState } from 'react';
import {
  INITIAL_BUILD_PROGRESS,
  applyBuildEvent,
  isTerminalBuildState,
  parseBuildEventFrame,
  type BuildProgress,
} from './build-events';
import {
  API_BASE,
  GENERIC_LESSON_ERROR,
  getLesson as apiGetLesson,
  startBuild as apiStartBuild,
  type BuildOutcome,
  type LessonOutcome,
} from './learner-api';
import styles from './session.module.css';

// The build panel (docs/TECHNICAL_DESIGN.md §14, §19, P6W-build-panel-mount,
// P6W-build-stream-lifecycle). Mount probes getLesson; the EventSource opens
// only after a 202 or a 409 attach, never on mount. A ready stream invokes the
// optional onReady exactly once so the session wrapper can re-fetch and mount
// the stored player (T85).

type LessonProbe = (sessionId: string) => Promise<LessonOutcome>;
type StartBuild = (sessionId: string) => Promise<BuildOutcome>;

export interface BuildStreamMessage {
  readonly lastEventId: string;
  readonly data: string;
}

/** The slice of EventSource the panel needs; the default wraps globalThis.EventSource. */
export interface BuildEventSource {
  addEventListener(type: string, listener: (message: BuildStreamMessage) => void): void;
  close(): void;
}

export type EventSourceFactory = (url: string) => BuildEventSource;

function browserEventSourceFactory(url: string): BuildEventSource {
  const source = new globalThis.EventSource(url);
  return {
    addEventListener: (type, listener) =>
      source.addEventListener(type, (event) => {
        if (event instanceof MessageEvent) {
          listener({ lastEventId: event.lastEventId, data: String(event.data) });
        }
      }),
    close: () => source.close(),
  };
}

export interface BuildPanelProps {
  readonly sessionId: string;
  /** The mount probe; defaults to learner-api getLesson. */
  readonly getLesson?: LessonProbe;
  /** Accepted as the alternate probe prop name; getLesson wins when both are given. */
  readonly fetchLesson?: LessonProbe;
  readonly startBuild?: StartBuild;
  readonly eventSourceFactory?: EventSourceFactory;
  /** Invoked once when the build stream reports ready (T85, P6W-build-to-ready). */
  readonly onReady?: () => void;
}

type ProbeState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'not-built' }
  | { readonly kind: 'error'; readonly code: string | null; readonly message: string };

interface ActionError {
  readonly code: string | null;
  readonly message: string;
}

function failureText(payload: Readonly<Record<string, unknown>>): {
  readonly code: string;
  readonly message: string;
} {
  const code = payload['code'];
  const message = payload['message'];
  if (typeof code === 'string' && typeof message === 'string') {
    return { code, message };
  }
  return { code: 'BUILD_FAILED', message: 'The build failed.' };
}

export function BuildPanel({
  sessionId,
  getLesson,
  fetchLesson,
  startBuild,
  eventSourceFactory,
  onReady,
}: BuildPanelProps) {
  const beginBuild = startBuild ?? apiStartBuild;
  const createSource = eventSourceFactory ?? browserEventSourceFactory;

  const [probe, setProbe] = useState<ProbeState>({ kind: 'checking' });
  const [progress, setProgress] = useState<BuildProgress>(INITIAL_BUILD_PROGRESS);
  const [streaming, setStreaming] = useState(false);
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const [busy, setBusy] = useState(false);
  const progressRef = useRef<BuildProgress>(INITIAL_BUILD_PROGRESS);
  const sourceRef = useRef<BuildEventSource | null>(null);
  const mountedRef = useRef(true);
  const onReadyRef = useRef<(() => void) | undefined>(undefined);
  const readyNotifiedRef = useRef(false);
  useEffect(() => {
    onReadyRef.current = onReady;
  });
  // The mount probe runs once per sessionId: a consumer passing a fresh inline
  // getLesson each render must not trigger another probe.
  const probeRef = useRef<LessonProbe>(apiGetLesson);
  useEffect(() => {
    probeRef.current = getLesson ?? fetchLesson ?? apiGetLesson;
  });
  useEffect(() => {
    let cancelled = false;
    const probe = probeRef.current;
    void probe(sessionId)
      .then((outcome) => {
        if (cancelled) return;
        if (outcome.ok) setProbe({ kind: 'ready' });
        else if (outcome.code === 'LESSON_NOT_READY') setProbe({ kind: 'not-built' });
        else setProbe({ kind: 'error', code: outcome.code, message: outcome.message });
      })
      .catch(() => {
        if (!cancelled) setProbe({ kind: 'error', code: null, message: GENERIC_LESSON_ERROR });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sourceRef.current?.close();
      sourceRef.current = null;
    };
  }, []);

  function openStream(): void {
    sourceRef.current?.close();
    const source = createSource(`${API_BASE}/api/v1/sessions/${sessionId}/build/events`);
    sourceRef.current = source;
    const closeThis = (): void => {
      source.close();
      if (sourceRef.current === source) sourceRef.current = null;
      setStreaming(false);
    };
    for (const state of BUILD_EVENT_STATES) {
      source.addEventListener(state, (message) => {
        const parsed = parseBuildEventFrame(
          `id: ${message.lastEventId}\nevent: ${state}\ndata: ${message.data}\n\n`,
        );
        if (!parsed.ok) return;
        const next = applyBuildEvent(progressRef.current, parsed.frame);
        if (next === progressRef.current) return;
        progressRef.current = next;
        setProgress(next);
        if (isTerminalBuildState(parsed.frame.state)) {
          const ready = parsed.frame.state === 'ready';
          closeThis();
          // Once per panel lifetime: a duplicate ready frame must not re-fire.
          if (ready && !readyNotifiedRef.current) {
            readyNotifiedRef.current = true;
            onReadyRef.current?.();
          }
        }
      });
    }
    // No error listener: a close with no terminal event is a reconnect, not a
    // failure; the browser retries with Last-Event-ID and the server replays.
    setStreaming(true);
  }

  async function handleBuild(): Promise<void> {
    if (busy || streaming) return;
    setBusy(true);
    setActionError(null);
    const outcome = await beginBuild(sessionId);
    if (!mountedRef.current) return;
    setBusy(false);
    if (!outcome.ok) {
      setActionError({ code: outcome.code, message: outcome.message });
      return;
    }
    openStream();
  }

  function statusText(): string {
    if (progress.current !== null) return `Build state: ${progress.current}.`;
    if (streaming) return 'Build state: connecting to the build stream.';
    if (probe.kind === 'checking') return 'Build state: checking for a lesson.';
    if (probe.kind === 'ready') return 'Build state: ready. The lesson is already built.';
    if (probe.kind === 'not-built') return 'Build state: not built.';
    return 'Build state: unavailable. The lesson check failed.';
  }

  // Once the stream reached ready there is no Build lesson button: the server
  // POST has no ready guard, so a second click would start another paid build.
  const showButton =
    (probe.kind === 'not-built' && progress.current === null) ||
    (progress.current !== null && progress.current !== 'ready');
  const failed = progress.current === 'failed';
  const failure = failed && progress.event !== null ? failureText(progress.event.payload) : null;

  return (
    <section className={styles.panel} aria-label="Build">
      <h2>Build</h2>
      {showButton ? (
        <button
          className={styles.submit}
          type="button"
          onClick={() => void handleBuild()}
          disabled={busy || streaming}
        >
          {failed ? 'Retry build' : 'Build lesson'}
        </button>
      ) : null}
      <div className={styles.status} role="status" aria-live="polite">
        <p>{statusText()}</p>
        {progress.current === null ? null : (
          <>
            <p>Seen states: {progress.seen.join(', ')}</p>
            <p>
              Counts: {progress.counts.map((entry) => `${entry.state} ${entry.count}`).join(', ')}
            </p>
          </>
        )}
      </div>
      {probe.kind === 'error' ? (
        <p className={styles.alert} role="alert">
          {probe.code === null ? probe.message : `${probe.code}: ${probe.message}`}
        </p>
      ) : null}
      {actionError !== null ? (
        <p className={styles.alert} role="alert">
          {actionError.code === null
            ? actionError.message
            : `${actionError.code}: ${actionError.message}`}
        </p>
      ) : null}
      {failure !== null ? (
        <p className={styles.alert} role="alert">
          {failure.code}: {failure.message}
        </p>
      ) : null}
    </section>
  );
}

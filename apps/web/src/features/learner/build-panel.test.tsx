import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  LessonViewSchema,
  SessionViewSchema,
  type BuildEventView,
  type LessonView,
  type SessionView,
} from '@sce/contracts';
import {
  BuildPanel,
  type BuildEventSource,
  type BuildStreamMessage,
  type EventSourceFactory,
} from './build-panel';
import { API_BASE, type BuildOutcome, type LessonOutcome } from './learner-api';

// The build panel (docs/TECHNICAL_DESIGN.md §14, §19, P6W-build-panel-mount,
// P6W-build-stream-lifecycle, P6W-build-events-testing). jsdom drives frames
// through an injected fake EventSource; no test touches the network.

const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const LESSON_ID = '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f73';
const CREATED_AT = '2027-01-01T00:00:00.000Z';

type BuildState = BuildEventView['state'];

function sessionView(): SessionView {
  return SessionViewSchema.parse({
    id: SESSION_ID,
    topic: 'Why does Earth have seasons?',
    audience: {
      ageBand: '16+',
      readingLevel: 'intro',
      priorKnowledge: 'none',
      pace: 'standard',
    },
    state: 'queued',
    createdAt: CREATED_AT,
    expiresAt: null,
  });
}

function readyLesson(): LessonView {
  return LessonViewSchema.parse({
    id: LESSON_ID,
    sessionId: SESSION_ID,
    version: 1,
    readyAt: CREATED_AT,
    plan: {
      schemaVersion: 1,
      id: 'plan-seasons',
      evidencePacketId: 'packet-seasons',
      topic: { id: 'topic-seasons', rawText: 'Why does Earth have seasons?' },
      audience: {
        ageBand: '16+',
        readingLevel: 'intro',
        priorKnowledge: 'none',
        pace: 'standard',
      },
      title: 'Why Earth has seasons',
      objective: 'The learner can say that Earth’s tilt changes the noon Sun.',
      estimatedMinutes: 6,
      arc: { setup: ['tilt'], confrontation: ['seasons'], resolution: ['evidence'] },
      scenes: [],
    },
    scenes: [],
  });
}

const NOT_READY: LessonOutcome = {
  ok: false,
  code: 'LESSON_NOT_READY',
  message: 'no lesson yet',
};
const READY: LessonOutcome = { ok: true, lesson: readyLesson() };

function started(): BuildOutcome {
  return { ok: true, kind: 'started', session: sessionView() };
}

function attach(): BuildOutcome {
  return {
    ok: true,
    kind: 'attach',
    code: 'BUILD_ALREADY_RUNNING',
    message: 'A build is already running.',
  };
}

class FakeEventSource implements BuildEventSource {
  readonly url: string;
  readonly listeners = new Map<string, Array<(message: BuildStreamMessage) => void>>();
  closed = false;
  lastEventId = '';

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (message: BuildStreamMessage) => void): void {
    const existing = this.listeners.get(type) ?? [];
    this.listeners.set(type, [...existing, listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(seq: number, state: BuildState, payload: Record<string, unknown> = {}): void {
    this.lastEventId = String(seq);
    const frame: BuildEventView = { seq, state, payload, createdAt: CREATED_AT };
    this.dispatch(state, { lastEventId: String(seq), data: JSON.stringify(frame) });
  }

  emitRaw(type: string, lastEventId: string, data: string): void {
    this.dispatch(type, { lastEventId, data });
  }

  error(): void {
    this.dispatch('error', { lastEventId: this.lastEventId, data: '' });
  }

  private dispatch(type: string, message: BuildStreamMessage): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(message);
    }
  }
}

function makeStreams(): {
  readonly sources: FakeEventSource[];
  readonly factory: EventSourceFactory;
} {
  const sources: FakeEventSource[] = [];
  const factory: EventSourceFactory = (url) => {
    const source = new FakeEventSource(url);
    sources.push(source);
    return source;
  };
  return { sources, factory };
}

function streamOf(sources: readonly FakeEventSource[]): FakeEventSource {
  const source = sources[0];
  if (source === undefined) throw new Error('the panel opened no EventSource');
  return source;
}

type BuildMock = Mock<(sessionId: string) => Promise<BuildOutcome>>;
type Streams = { readonly sources: FakeEventSource[]; readonly factory: EventSourceFactory };

async function renderNotBuilt(start: () => Promise<BuildOutcome>): Promise<{
  readonly streams: Streams;
  readonly build: BuildMock;
}> {
  const streams = makeStreams();
  const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => NOT_READY);
  const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(start);
  render(
    <BuildPanel
      sessionId={SESSION_ID}
      getLesson={probe}
      startBuild={build}
      eventSourceFactory={streams.factory}
    />,
  );
  await screen.findByRole('button', { name: 'Build lesson' });
  return { streams, build };
}

async function openStreamFromClick(start: () => Promise<BuildOutcome>): Promise<{
  readonly streams: Streams;
  readonly source: FakeEventSource;
  readonly build: BuildMock;
}> {
  const { streams, build } = await renderNotBuilt(start);
  fireEvent.click(screen.getByRole('button', { name: 'Build lesson' }));
  await waitFor(() => expect(streams.sources).toHaveLength(1));
  return { streams, build, source: streamOf(streams.sources) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BuildPanel', () => {
  it('probes getLesson on mount, renders the not-built state and Build lesson button, and opens no EventSource', async () => {
    const streams = makeStreams();
    const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => NOT_READY);
    const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(async () => started());
    render(
      <BuildPanel
        sessionId={SESSION_ID}
        getLesson={probe}
        startBuild={build}
        eventSourceFactory={streams.factory}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Build state: not built.'),
    );

    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(SESSION_ID);
    expect(screen.getByRole('heading', { level: 2, name: 'Build' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Build lesson' })).toBeEnabled();
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(streams.sources).toHaveLength(0);
    expect(build).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('probes once per sessionId even when the injected getLesson prop changes identity', async () => {
    const first = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => NOT_READY);
    const second = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => NOT_READY);
    const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(async () => started());
    const { rerender } = render(
      <BuildPanel sessionId={SESSION_ID} getLesson={(id) => first(id)} startBuild={build} />,
    );
    await screen.findByRole('button', { name: 'Build lesson' });
    expect(first).toHaveBeenCalledTimes(1);

    rerender(
      <BuildPanel sessionId={SESSION_ID} getLesson={(id) => second(id)} startBuild={build} />,
    );
    await Promise.resolve();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('accepts fetchLesson as the probe alias when getLesson is absent', async () => {
    const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => READY);
    render(<BuildPanel sessionId={SESSION_ID} fetchLesson={probe} />);

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Build state: ready.'),
    );
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('shows the ready state from a 200 getLesson probe with no Build button and no EventSource', async () => {
    const streams = makeStreams();
    const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => READY);
    const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(async () => started());
    render(
      <BuildPanel
        sessionId={SESSION_ID}
        getLesson={probe}
        startBuild={build}
        eventSourceFactory={streams.factory}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('The lesson is already built.'),
    );
    expect(screen.queryByRole('button', { name: 'Build lesson' })).toBeNull();
    expect(streams.sources).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders a probe failure in role=alert with an unavailable named state', async () => {
    const streams = makeStreams();
    const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => ({
      ok: false,
      code: 'VALIDATION_FAILED',
      message: 'bad session id',
    }));
    const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(async () => started());
    render(
      <BuildPanel
        sessionId={SESSION_ID}
        getLesson={probe}
        startBuild={build}
        eventSourceFactory={streams.factory}
      />,
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('VALIDATION_FAILED: bad session id');
    expect(screen.getByRole('status').textContent).toContain('Build state: unavailable.');
    expect(streams.sources).toHaveLength(0);
  });

  it('opens one EventSource after a 202 and shows queued through ready in the polite status region', async () => {
    const { streams, build } = await renderNotBuilt(async () => started());
    fireEvent.click(screen.getByRole('button', { name: 'Build lesson' }));
    await waitFor(() => expect(streams.sources).toHaveLength(1));
    const source = streamOf(streams.sources);

    expect(build).toHaveBeenCalledWith(SESSION_ID);
    expect(source.url).toBe(`${API_BASE}/api/v1/sessions/${SESSION_ID}/build/events`);
    const buildButton = screen.getByRole('button', { name: 'Build lesson' });
    expect(buildButton).toBeDisabled();
    fireEvent.click(buildButton);
    expect(build).toHaveBeenCalledTimes(1);

    const successStates: readonly BuildState[] = [
      'queued',
      'researching',
      'planning',
      'composing',
      'directing',
      'validating',
      'ready',
    ];
    act(() => {
      successStates.forEach((state, index) => source.emit(index + 1, state));
    });

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status.textContent).toContain('Build state: ready.');
    expect(status.textContent).toContain(`Seen states: ${successStates.join(', ')}`);
    expect(status.textContent).toContain('queued 1');
    expect(source.closed).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hides the Build lesson button after ready so the UI cannot start a second build', async () => {
    const { streams, build } = await openStreamFromClick(async () => started());
    const source = streamOf(streams.sources);

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'ready');
    });

    expect(screen.getByRole('status').textContent).toContain('Build state: ready.');
    expect(screen.queryByRole('button', { name: 'Build lesson' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry build' })).toBeNull();
    expect(build).toHaveBeenCalledTimes(1);
    expect(source.closed).toBe(true);
  });

  it('opens the EventSource attach path on 409 BUILD_ALREADY_RUNNING and renders the sequence from seq 1', async () => {
    const { streams, build, source } = await openStreamFromClick(async () => attach());

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'researching');
      source.emit(3, 'planning');
    });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Build state: planning.');
    expect(status.textContent).toContain('Seen states: queued, researching, planning');
    expect(build).toHaveBeenCalledTimes(1);
    expect(streams.sources).toHaveLength(1);
    expect(source.closed).toBe(false);
    expect(screen.getByRole('button', { name: 'Build lesson' })).toBeDisabled();
  });

  it('replays the whole recorded sequence seq 1..3 on a fresh panel stream', async () => {
    const { source } = await openStreamFromClick(async () => started());

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'researching');
      source.emit(3, 'planning');
    });

    expect(screen.getByRole('status').textContent).toContain(
      'Seen states: queued, researching, planning',
    );
    expect(screen.getByText(/^Counts:/).textContent).toContain('planning 1');
  });

  it.each([
    ['VALIDATION_FAILED', 400],
    ['SESSION_NOT_FOUND', 404],
  ] as const)(
    'renders the %s refusal in role=alert and leaves Build lesson usable',
    async (code, _status) => {
      const { streams, build } = await renderNotBuilt(async () => ({
        ok: false,
        code,
        message: 'refused by the server',
      }));
      const button = screen.getByRole('button', { name: 'Build lesson' });

      fireEvent.click(button);

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(`${code}: refused by the server`);
      expect(streams.sources).toHaveLength(0);
      expect(button).toBeEnabled();

      fireEvent.click(button);
      await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    },
  );

  it('shows the failed payload in role=alert, closes the EventSource and retries from a Retry build button', async () => {
    const { streams, build, source } = await openStreamFromClick(async () => started());

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'researching');
      source.emit(3, 'failed', {
        code: 'PLAN_FAILED',
        message: 'the PLAN_FAILED stage failed',
      });
    });

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain('PLAN_FAILED: the PLAN_FAILED stage failed');
    expect(screen.getByRole('status').textContent).toContain('Build state: failed.');
    expect(source.closed).toBe(true);

    const retry = screen.getByRole('button', { name: 'Retry build' });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(streams.sources).toHaveLength(2));
    const second = streams.sources[1];
    if (second === undefined) throw new Error('retry opened no second EventSource');

    // The new stream replays the old terminal row (seq 3 <= cursor): ignored,
    // no new alert and the new stream stays open.
    act(() => {
      second.emit(3, 'failed', {
        code: 'PLAN_FAILED',
        message: 'the PLAN_FAILED stage failed',
      });
    });
    expect(second.closed).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('Build state: failed.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    act(() => {
      second.emit(4, 'researching');
    });
    expect(second.closed).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('Build state: researching.');
    expect(screen.queryByRole('alert')).toBeNull();

    act(() => {
      second.emit(5, 'ready');
    });
    expect(second.closed).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('Build state: ready.');
    expect(screen.getByText(/^Seen states:/).textContent).toBe(
      'Seen states: queued, researching, failed, researching, ready',
    );
  });

  it('keeps the last state and renders no failure when the stream closes without a terminal event', async () => {
    const { source } = await openStreamFromClick(async () => started());

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'researching');
      source.error();
    });

    expect(screen.getByRole('status').textContent).toContain('Build state: researching.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(source.closed).toBe(false);

    act(() => {
      source.emit(2, 'researching');
      source.emit(3, 'planning');
    });
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Build state: planning.');
    expect(status.textContent).toContain('Seen states: queued, researching, planning');
    expect(status.textContent).toContain('researching 1');
  });

  it('continues from seq 4 and 5 after a stream error without duplicating states or showing a failure', async () => {
    const { source } = await openStreamFromClick(async () => attach());

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'researching');
      source.emit(3, 'planning');
    });
    expect(source.lastEventId).toBe('3');

    act(() => {
      source.error();
    });
    // The same EventSource auto-reconnects with the last event id; the panel
    // keeps the last named state, renders no alert and does not close it.
    expect(screen.getByRole('status').textContent).toContain('Build state: planning.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(source.closed).toBe(false);

    act(() => {
      source.emit(4, 'composing');
    });
    expect(source.lastEventId).toBe('4');
    act(() => {
      source.emit(5, 'directing');
    });
    expect(source.lastEventId).toBe('5');

    expect(screen.getByText(/^Seen states:/).textContent).toBe(
      'Seen states: queued, researching, planning, composing, directing',
    );
    expect(screen.getByText(/^Counts:/).textContent).toContain('planning 1');
    expect(screen.getByRole('status').textContent).toContain('Build state: directing.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores a malformed frame and keeps the last validated state', async () => {
    const { source } = await openStreamFromClick(async () => started());

    act(() => {
      source.emit(1, 'queued');
      source.emitRaw('researching', 'not-a-number', '{"seq":2}');
      source.emitRaw('researching', '2', 'not json');
    });

    expect(screen.getByRole('status').textContent).toContain('Build state: queued.');
    expect(screen.getByRole('status').textContent).toContain('Seen states: queued');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('calls onReady exactly once when the stream reports ready and never on the mount probe', async () => {
    const streams = makeStreams();
    const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => NOT_READY);
    const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(async () => started());
    const onReady = vi.fn();
    render(
      <BuildPanel
        sessionId={SESSION_ID}
        getLesson={probe}
        startBuild={build}
        eventSourceFactory={streams.factory}
        onReady={onReady}
      />,
    );

    await screen.findByRole('button', { name: 'Build lesson' });
    expect(onReady).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Build lesson' }));
    await waitFor(() => expect(streams.sources).toHaveLength(1));
    const source = streamOf(streams.sources);

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'ready');
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(source.closed).toBe(true);

    // A repeated ready frame cannot fire the callback a second time.
    act(() => {
      source.emit(3, 'ready');
    });
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('does not call onReady when the mount probe is already ready or the stream fails', async () => {
    const onReady = vi.fn();
    const readyProbe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => READY);
    const first = render(
      <BuildPanel sessionId={SESSION_ID} getLesson={readyProbe} onReady={onReady} />,
    );
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Build state: ready.'),
    );
    expect(onReady).not.toHaveBeenCalled();
    first.unmount();

    const streams = makeStreams();
    const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => NOT_READY);
    const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(async () => started());
    render(
      <BuildPanel
        sessionId={SESSION_ID}
        getLesson={probe}
        startBuild={build}
        eventSourceFactory={streams.factory}
        onReady={onReady}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Build lesson' }));
    await waitFor(() => expect(streams.sources).toHaveLength(1));
    const source = streamOf(streams.sources);
    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'failed', { code: 'PLAN_FAILED', message: 'the PLAN_FAILED stage failed' });
    });
    expect(onReady).not.toHaveBeenCalled();
    expect(source.closed).toBe(true);
  });

  it('closes the EventSource on unmount', async () => {
    const streams = makeStreams();
    const probe = vi.fn<(sessionId: string) => Promise<LessonOutcome>>(async () => NOT_READY);
    const build = vi.fn<(sessionId: string) => Promise<BuildOutcome>>(async () => started());
    const view = render(
      <BuildPanel
        sessionId={SESSION_ID}
        getLesson={probe}
        startBuild={build}
        eventSourceFactory={streams.factory}
      />,
    );
    await screen.findByRole('button', { name: 'Build lesson' });
    fireEvent.click(screen.getByRole('button', { name: 'Build lesson' }));
    await waitFor(() => expect(streams.sources).toHaveLength(1));
    const source = streamOf(streams.sources);
    expect(source.closed).toBe(false);

    view.unmount();

    expect(source.closed).toBe(true);
  });
});

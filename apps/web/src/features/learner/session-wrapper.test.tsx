import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiErrorSchema,
  LessonViewSchema,
  SessionViewSchema,
  TutorAnswerSchema,
  type LessonView,
} from '@sce/contracts';
import { ManualClock } from '@sce/timeline';
import type { FrameScheduler } from '../player/use-player';
import type { StoredSceneBoundaryProps } from '../player/stored-lesson-player';
import { API_BASE } from './learner-api';
import { SessionWrapper, type SessionWrapperProps } from './session-wrapper';

// T85: the session wrapper owns the four lesson states (loading, error,
// not-built, ready), the stored player mount, the BuildPanel onReady handoff,
// the live readAtMs and the moderation clock. jsdom mounts a placeholder scene
// boundary with a ManualClock and a hand-driven frame scheduler; fetch and
// EventSource are stubbed, so no test touches the network.

const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const LESSON_ID = '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f73';
const ANSWER_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const CREATED_AT = '2027-01-01T00:00:00.000Z';
const QUESTION_ONE = 'Why is the Sun higher in summer?';
const QUESTION_TWO = 'Why does the tilt matter?';

function sceneFixture(index: number, sceneId: string, durationMs: number, text: string) {
  return {
    id: `00000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`,
    index,
    idea: text,
    sceneSpec: {
      schemaVersion: 1,
      sceneId,
      anchors: ['sun', 'earth.patch'],
      objects: [{ id: 'earth', kind: 'sphere' }],
      lights: [{ id: 'sun', kind: 'sun' }],
      manipulables: [],
    },
    cueSheet: {
      schemaVersion: 1,
      sceneId,
      utterances: [{ id: `${sceneId}:u1`, text, voiceId: 'teacher.maya' }],
      cues: [
        {
          id: `c-lock-${sceneId}`,
          track: 'camera',
          primitive: 'camera.lockOff',
          params: { framing: 'mediumFront' },
          at: { offsetMs: 0 },
          motivation: 'hold the framing while the scene is explained',
        },
        {
          id: `c-hold-${sceneId}`,
          track: 'learner',
          primitive: 'learner.holdSilence',
          at: { offsetMs: 0 },
          params: { ms: durationMs },
        },
      ],
    },
    utterances: [
      { utteranceId: `${sceneId}:u1`, text, startMs: 0, durationMs: 300, wordTimings: null },
    ],
  };
}

/** Three scenes of 1000, 1200 and 800 ms: a 3000 ms global lesson. */
function lessonFixture(): LessonView {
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
    scenes: [
      sceneFixture(0, 'scene-one', 1_000, 'Scene one sets the room.'),
      sceneFixture(1, 'scene-two', 1_200, 'The axis tilts, so the light spreads.'),
      sceneFixture(2, 'scene-three', 800, 'The last scene closes the lesson.'),
    ],
  });
}

function sessionFixture() {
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

function answerFixture() {
  return TutorAnswerSchema.parse({
    id: ANSWER_ID,
    answer: 'Earth’s axis tilt changes the Sun’s noon elevation through the year.',
    groundedClaimIds: ['claim.tilt'],
    resume: { atMs: 3100 },
  });
}

function errorEnvelope(code: string, message = 'The server refused the request.') {
  return ApiErrorSchema.parse({
    error: { code, message, requestId: 'req-t85', retryable: false },
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function unreadableResponse(status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
  } as unknown as Response;
}

function lessonUrl(): string {
  return `${API_BASE}/api/v1/sessions/${SESSION_ID}/lesson`;
}

function buildUrl(): string {
  return `${API_BASE}/api/v1/sessions/${SESSION_ID}/build`;
}

function questionsUrl(): string {
  return `${API_BASE}/api/v1/sessions/${SESSION_ID}/questions`;
}

type ResponseFactory = () => Response | Promise<Response>;

interface StubHandlers {
  readonly lesson: (attempt: number) => Response | Promise<Response>;
  readonly build?: ResponseFactory;
  readonly questions?: ResponseFactory;
}

interface Stub {
  readonly counts: { lesson: number; build: number; questions: number; other: number };
  readonly bodies: unknown[];
}

function stubFetch(handlers: StubHandlers): Stub {
  const counts = { lesson: 0, build: 0, questions: 0, other: 0 };
  const bodies: unknown[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    if (method === 'GET' && url === lessonUrl()) {
      counts.lesson += 1;
      return handlers.lesson(counts.lesson);
    }
    if (method === 'POST' && url === buildUrl()) {
      counts.build += 1;
      return handlers.build === undefined ? jsonResponse(202, sessionFixture()) : handlers.build();
    }
    if (method === 'POST' && url === questionsUrl()) {
      counts.questions += 1;
      const raw = init?.body;
      if (typeof raw === 'string') {
        bodies.push(JSON.parse(raw) as unknown);
      }
      return handlers.questions === undefined
        ? jsonResponse(200, answerFixture())
        : handlers.questions();
    }
    counts.other += 1;
    throw new Error(`test stub received an unexpected request: ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { counts, bodies };
}

class FakeScheduler implements FrameScheduler {
  private nextId = 1;
  private readonly pending = new Map<number, () => void>();

  request(callback: () => void): number {
    const id = this.nextId;
    this.nextId += 1;
    this.pending.set(id, callback);
    return id;
  }

  cancel(id: number): void {
    this.pending.delete(id);
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  runFrame(): void {
    const first = this.pending.entries().next();
    if (first.done === true) {
      throw new Error('no frame was scheduled');
    }
    const [id, callback] = first.value;
    this.pending.delete(id);
    callback();
  }
}

function PlaceholderScene(props: StoredSceneBoundaryProps) {
  return <div data-testid="scene-boundary" data-scene-id={props.sceneSpec.sceneId} />;
}

function mountWrapper(overrides: Partial<SessionWrapperProps> = {}) {
  const clock = new ManualClock();
  const scheduler = new FakeScheduler();
  const view = render(
    <SessionWrapper
      sessionId={SESSION_ID}
      atMs={0}
      playerScene={PlaceholderScene}
      playerScheduler={scheduler}
      playerClock={clock}
      {...overrides}
    />,
  );
  return { clock, scheduler, view };
}

function sceneIndicator(): HTMLElement {
  const node = screen.getByText(
    (content, element) => element?.tagName === 'P' && /^Scene \d+ of \d+$/.test(content),
  );
  if (!(node instanceof HTMLElement)) {
    throw new Error('the scene indicator is not an HTML element');
  }
  return node;
}

function questionField(): HTMLElement {
  return screen.getByRole('textbox', { name: 'Question' });
}

function askQuestion(text: string): void {
  fireEvent.change(questionField(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
}

function step(clock: ManualClock, scheduler: FakeScheduler, ms: number): void {
  act(() => {
    clock.advance(ms);
    scheduler.runFrame();
  });
}

class FakeBrowserEventSource {
  readonly url: string;
  readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  closed = false;

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    const existing = this.listeners.get(type) ?? [];
    this.listeners.set(type, [...existing, listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(seq: number, state: string, payload: Record<string, unknown> = {}): void {
    const frame = { seq, state, payload, createdAt: CREATED_AT };
    for (const listener of this.listeners.get(state) ?? []) {
      listener(new MessageEvent(state, { data: JSON.stringify(frame), lastEventId: String(seq) }));
    }
  }
}

function stubEventSource(): FakeBrowserEventSource[] {
  const sources: FakeBrowserEventSource[] = [];
  class RecordingEventSource extends FakeBrowserEventSource {
    constructor(url: string) {
      super(url);
      sources.push(this);
    }
  }
  vi.stubGlobal('EventSource', RecordingEventSource);
  return sources;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SessionWrapper four states', () => {
  it('shows an accessible loading status with no controls while the probe is pending', async () => {
    let release: ((response: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const stub = stubFetch({ lesson: () => pending });
    const { view } = mountWrapper();

    const status = screen.getByRole('status');
    await waitFor(() => expect(status.textContent).toMatch(/loading/i));
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Lesson player' })).toBeNull();
    expect(stub.counts.lesson).toBe(1);

    view.unmount();
    release?.(jsonResponse(200, lessonFixture()));
    await Promise.resolve();
  });

  it('renders a typed error in role=alert and lets Retry re-run the probe into the not-built state', async () => {
    const stub = stubFetch({
      lesson: (attempt) =>
        attempt === 1
          ? jsonResponse(400, errorEnvelope('VALIDATION_FAILED', 'bad session id'))
          : jsonResponse(
              404,
              errorEnvelope('LESSON_NOT_READY', 'Session has no ready lesson yet.'),
            ),
    });
    mountWrapper();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('VALIDATION_FAILED: bad session id');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Notes' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Moderation controls' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Build lesson' })).toBeNull();
    expect(stub.counts.lesson).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await screen.findByRole('button', { name: 'Build lesson' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(stub.counts.lesson).toBe(2);
  });

  it.each([
    ['a SESSION_NOT_FOUND 404', () => jsonResponse(404, errorEnvelope('SESSION_NOT_FOUND'))],
    ['a 500 with an unreadable body', () => unreadableResponse(500)],
    ['a malformed 200 lesson body', () => jsonResponse(200, { id: 'not-a-uuid' })],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)(
    'renders the generic or typed error for %s with a Retry control',
    async (label, factory) => {
      stubFetch({ lesson: factory });
      mountWrapper();

      const alert = await screen.findByRole('alert');
      if (label === 'a SESSION_NOT_FOUND 404') {
        expect(alert.textContent).toContain('SESSION_NOT_FOUND');
      } else {
        expect(alert.textContent).toMatch(/could not be loaded/i);
        expect(alert.textContent).not.toContain('500');
      }
      expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Build lesson' })).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Question' })).toBeNull();
    },
  );

  it('mounts BuildPanel only in the not-built state and probes getLesson once in total', async () => {
    const stub = stubFetch({
      lesson: () => jsonResponse(404, errorEnvelope('LESSON_NOT_READY')),
    });
    mountWrapper();

    await screen.findByRole('button', { name: 'Build lesson' });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Build state: not built.'),
    );
    expect(screen.getByRole('region', { name: 'Build' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Build' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Question' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Lesson player' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Notes' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Moderation controls' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // The wrapper's cached probe means BuildPanel makes no second GET.
    expect(stub.counts.lesson).toBe(1);
  });

  it('renders the stored player plus AskPanel, NotesView and ModerationControls in the ready state with no Build control', async () => {
    const stub = stubFetch({ lesson: () => jsonResponse(200, lessonFixture()) });
    mountWrapper();

    const player = await screen.findByRole('region', { name: 'Lesson player' });
    expect(within(player).getByRole('button', { name: 'Resume' })).toHaveAttribute(
      'data-status',
      'paused',
    );
    expect(within(player).getByRole('button', { name: 'Restart' })).toBeVisible();
    expect(sceneIndicator().textContent).toBe('Scene 1 of 3');
    expect(screen.getByRole('textbox', { name: 'Question' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Notes' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Generate notes' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Moderation controls' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Report text' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Pause lesson' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume lesson' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Build lesson' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry build' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Build' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Build' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(stub.counts.lesson).toBe(1);
    expect(stub.counts.other).toBe(0);
  });
});

describe('SessionWrapper build handoff', () => {
  it('re-fetches getLesson once BuildPanel reports ready and then unmounts the panel', async () => {
    const sources = stubEventSource();
    const stub = stubFetch({
      lesson: (attempt) =>
        attempt === 1
          ? jsonResponse(404, errorEnvelope('LESSON_NOT_READY'))
          : jsonResponse(200, lessonFixture()),
    });
    mountWrapper();

    const buildButton = await screen.findByRole('button', { name: 'Build lesson' });
    expect(stub.counts.build).toBe(0);
    fireEvent.click(buildButton);
    await waitFor(() => expect(sources).toHaveLength(1));
    const source = sources[0];
    if (source === undefined) {
      throw new Error('the build panel opened no EventSource');
    }
    expect(stub.counts.build).toBe(1);

    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'researching');
      source.emit(3, 'planning');
      source.emit(4, 'composing');
      source.emit(5, 'directing');
      source.emit(6, 'validating');
      source.emit(7, 'ready');
    });

    await screen.findByRole('region', { name: 'Lesson player' });
    await waitFor(() => expect(stub.counts.lesson).toBe(2));
    expect(screen.queryByRole('region', { name: 'Build' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Build lesson' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry build' })).toBeNull();
    expect(source.closed).toBe(true);
    expect(stub.counts.build).toBe(1);
    expect(screen.getByRole('textbox', { name: 'Question' })).toBeVisible();
  });

  it('moves to the error state with Retry when the post-ready re-fetch fails', async () => {
    const sources = stubEventSource();
    const stub = stubFetch({
      lesson: (attempt) =>
        attempt === 1
          ? jsonResponse(404, errorEnvelope('LESSON_NOT_READY'))
          : Promise.reject(new TypeError('Failed to fetch')),
    });
    mountWrapper();

    fireEvent.click(await screen.findByRole('button', { name: 'Build lesson' }));
    await waitFor(() => expect(sources).toHaveLength(1));
    const source = sources[0];
    if (source === undefined) {
      throw new Error('the build panel opened no EventSource');
    }
    act(() => {
      source.emit(1, 'queued');
      source.emit(2, 'ready');
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not be loaded/i);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Lesson player' })).toBeNull();
    expect(stub.counts.lesson).toBe(2);
  });
});

describe('SessionWrapper atMs, live readAtMs and moderation clock', () => {
  it('passes the ?atMs global instant to the player and resumes in the later scene', async () => {
    stubFetch({ lesson: () => jsonResponse(200, lessonFixture()) });
    mountWrapper({ atMs: 1_400 });

    await screen.findByRole('region', { name: 'Lesson player' });
    expect(sceneIndicator().textContent).toBe('Scene 2 of 3');
    expect(sceneIndicator().dataset.sceneIndex).toBe('1');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('400');
    expect(screen.getByTestId('scene-boundary').getAttribute('data-scene-id')).toBe('scene-two');
    expect(screen.getByRole('button', { name: 'Resume' })).toHaveAttribute('data-status', 'paused');
  });

  it('sends two genuinely live atMs bodies read from the player instead of the ?atMs seed', async () => {
    const stub = stubFetch({
      lesson: () => jsonResponse(200, lessonFixture()),
      questions: () => jsonResponse(200, answerFixture()),
    });
    const { clock, scheduler } = mountWrapper({ atMs: 0 });

    await screen.findByRole('region', { name: 'Lesson player' });

    // Play through the 1000 ms scene boundary into scene 2, then 400 ms in.
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    step(clock, scheduler, 1_000);
    expect(sceneIndicator().textContent).toBe('Scene 2 of 3');
    step(clock, scheduler, 400);
    expect(scheduler.pendingCount).toBe(1);

    askQuestion(QUESTION_ONE);
    await waitFor(() => expect(stub.counts.questions).toBe(1));

    step(clock, scheduler, 300);
    askQuestion(QUESTION_TWO);
    await waitFor(() => expect(stub.counts.questions).toBe(2));

    expect(stub.bodies).toEqual([
      { text: QUESTION_ONE, atMs: 1_400 },
      { text: QUESTION_TWO, atMs: 1_700 },
    ]);
    const [first, second] = stub.bodies as readonly { atMs: number }[];
    expect(first?.atMs).not.toBe(0);
    expect(second?.atMs).not.toBe(first?.atMs);
  });
});

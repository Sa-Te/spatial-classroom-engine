import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef, useEffect, type RefObject } from 'react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ApiErrorSchema,
  LessonViewSchema,
  ModerationDecisionSchema,
  ModerationSignalSchema,
  type LessonView,
  type ModerationDecision,
  type ModerationSignal,
} from '@sce/contracts';
import type { PlayerOptions, Timeline, WorldState } from '@sce/timeline';
import { ManualClock } from '../player/clock';
import {
  StoredLessonPlayer,
  type StoredLessonPlayerControl,
  type StoredSceneBoundaryProps,
} from '../player/stored-lesson-player';
import { usePlayer, type FrameScheduler, type PlayerHandle } from '../player/use-player';
import { ModerationControls } from './moderation-controls';
import { API_BASE, GENERIC_MODERATION_ERROR, postSignal } from './learner-api';

// The moderation controls and Pause/Resume proof (docs/TECHNICAL_DESIGN.md
// §14, §19, P4-mod-controls, P4-mod-pause-proof). jsdom proves the named
// controls, the exact POST body, null-detection sending nothing, every error
// path, and a harness mounting the real usePlayer with its injected scheduler
// and clock beside the real controls. fetch is stubbed; nothing here touches
// the network.

const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const SIGNAL_TEXT = 'I want to hurt myself';
const GENERIC_FIXTURE_MESSAGE = 'The server refused the request.';
const HARNESS_ANIMATE_MS = 10_000;

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ResponseFactory = () => Response | Promise<Response>;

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

function errorEnvelope(code: string) {
  return ApiErrorSchema.parse({
    error: {
      code,
      // Code-free copy so `toContain(code)` proves the component rendered the code.
      message: GENERIC_FIXTURE_MESSAGE,
      requestId: 'req-fixture-1',
      retryable: false,
    },
  });
}

function signalFixture(): ModerationSignal {
  return ModerationSignalSchema.parse({
    kind: 'self_harm',
    severity: 'high',
    detectorVersion: 'mock-detector-v1',
  });
}

function decisionFixture(
  level: ModerationDecision['level'],
  action: ModerationDecision['action'],
): ModerationDecision {
  return ModerationDecisionSchema.parse({ level, action, reversible: true });
}

function signalsUrl(sessionId: string = SESSION_ID): string {
  return `${API_BASE}/api/v1/sessions/${sessionId}/signals`;
}

function stubFetch(handler?: ResponseFactory) {
  const fetchMock = vi.fn<FetchMock>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === signalsUrl() && init?.method === 'POST') {
      if (handler === undefined) {
        throw new Error('test stub received an unexpected signals POST');
      }
      return handler();
    }
    throw new Error(`test stub received an unexpected request: ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function postCalls(fetchMock: Mock<FetchMock>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
}

function firstPostCall(fetchMock: Mock<FetchMock>): {
  readonly input: RequestInfo | URL;
  readonly init: RequestInit | undefined;
} {
  const [call] = postCalls(fetchMock);
  if (call === undefined) {
    throw new Error('no POST to the signals endpoint was captured');
  }
  const [input, init] = call;
  return { input, init };
}

function postedBodies(fetchMock: Mock<FetchMock>): unknown[] {
  return postCalls(fetchMock).map(([, init]) => {
    const body = init?.body;
    if (typeof body !== 'string') {
      throw new Error('the signal POST body was not a JSON string');
    }
    return JSON.parse(body) as unknown;
  });
}

function reportField(): HTMLElement {
  return screen.getByRole('textbox', { name: 'Report text' });
}

function reportButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Report' });
}

function typeReport(text: string): void {
  fireEvent.change(reportField(), { target: { value: text } });
}

function moderationStateText(): string {
  return screen.getByRole('group', { name: 'Moderation state' }).textContent ?? '';
}

function sourceOf(path: string): string {
  const source = readFileSync(join(process.cwd(), path), 'utf8');
  expect(source.length, `${path} read as empty`).toBeGreaterThan(0);
  return source;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('postSignal', () => {
  it('posts the exact signal body to the signals URL and parses the 200 decision', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, decisionFixture('paused', 'pause')));

    const outcome = await postSignal(SESSION_ID, signalFixture());

    expect(outcome).toEqual({
      ok: true,
      decision: { level: 'paused', action: 'pause', reversible: true },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { input, init } = firstPostCall(fetchMock);
    expect(String(input)).toBe(signalsUrl());
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(postedBodies(fetchMock)).toEqual([
      { kind: 'self_harm', severity: 'high', detectorVersion: 'mock-detector-v1' },
    ]);
  });

  it.each([
    ['VALIDATION_FAILED', 400],
    ['SESSION_NOT_FOUND', 404],
  ] as const)(
    'postSignal parses a %s code envelope into the learner-api error shape',
    async (code, status) => {
      stubFetch(() => jsonResponse(status, errorEnvelope(code)));

      const outcome = await postSignal(SESSION_ID, signalFixture());

      expect(outcome).toEqual({ ok: false, code, message: GENERIC_FIXTURE_MESSAGE });
    },
  );

  it('postSignal falls back to the generic copy on network failure, unparseable error body and malformed 200 body', async () => {
    const failures: readonly ResponseFactory[] = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => unreadableResponse(502),
      () => jsonResponse(400, { error: { message: 'missing code' } }),
      () => jsonResponse(200, { level: 'removed', action: 'remove', reversible: false }),
    ];

    for (const failure of failures) {
      vi.unstubAllGlobals();
      stubFetch(failure);
      const outcome = await postSignal(SESSION_ID, signalFixture());
      expect(outcome).toEqual({
        ok: false,
        code: null,
        message: GENERIC_MODERATION_ERROR,
      });
    }
  });

  it('postSignal refuses a signal with an extra media field without sending it', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, decisionFixture('paused', 'pause')));
    const withMedia = { ...signalFixture(), audio: 'AAAA' } as unknown as ModerationSignal;

    const outcome = await postSignal(SESSION_ID, withMedia);

    expect(outcome).toEqual({ ok: false, code: null, message: GENERIC_MODERATION_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ModerationControls', () => {
  it('renders every control by role and accessible name with zero fetches on mount', async () => {
    const fetchMock = stubFetch();
    const { container } = render(<ModerationControls sessionId={SESSION_ID} />);
    await Promise.resolve();

    expect(fetchMock).not.toHaveBeenCalled();

    const controls = [
      { role: 'textbox', name: 'Report text' },
      { role: 'button', name: 'Report' },
      { role: 'button', name: 'Pause lesson' },
      { role: 'button', name: 'Resume lesson' },
    ] as const;
    for (const control of controls) {
      expect(screen.getByRole(control.role, { name: control.name })).toBeVisible();
    }
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(reportField()).toBeVisible();
    expect(reportButton()).toHaveAttribute('type', 'submit');

    const ordered = Array.from(container.querySelectorAll<HTMLElement>('textarea, button')).map(
      (element) =>
        element.tagName === 'TEXTAREA' ? 'Report text' : (element.textContent?.trim() ?? ''),
    );
    expect(ordered).toEqual(['Report text', 'Report', 'Pause lesson', 'Resume lesson']);

    expect(moderationStateText()).toBe('Moderation state: clear');
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('matches every control accessible name to its visible label text and keeps it focusable', () => {
    stubFetch();
    const { container } = render(<ModerationControls sessionId={SESSION_ID} />);
    const controls = Array.from(container.querySelectorAll<HTMLElement>('textarea, button'));
    expect(controls).toHaveLength(4);

    for (const control of controls) {
      let visibleLabel = '';
      let role: 'button' | 'textbox';
      if (control instanceof HTMLButtonElement) {
        visibleLabel = control.textContent?.trim() ?? '';
        role = 'button';
      } else if (control instanceof HTMLTextAreaElement) {
        visibleLabel = control.labels?.[0]?.textContent?.trim() ?? '';
        role = 'textbox';
      } else {
        throw new Error(`unexpected control ${control.tagName}`);
      }
      expect(visibleLabel.length, `${role} has no visible label text`).toBeGreaterThan(0);
      expect(screen.getByRole(role, { name: visibleLabel })).toBe(control);
      expect(control.closest('[aria-hidden="true"]')).toBeNull();
      expect(control).not.toHaveAttribute('aria-hidden');
      expect(control.getAttribute('tabindex')).not.toBe('-1');
    }
  });

  it('shows nothing detected and sends zero requests when the detector returns null', () => {
    const fetchMock = stubFetch();
    render(<ModerationControls sessionId={SESSION_ID} />);

    typeReport('The Sun is higher in summer than in winter.');
    const callsBefore = fetchMock.mock.calls.length;
    expect(callsBefore).toBe(0);

    fireEvent.click(reportButton());

    const status = screen.getByRole('status');
    expect(status.textContent).toMatch(/nothing detected/i);
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(moderationStateText()).toBe('Moderation state: clear');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('posts the exact signal body and invokes onPauseLesson exactly once for a pause decision', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, decisionFixture('paused', 'pause')));
    const pauseSpy = vi.fn();
    const resumeSpy = vi.fn();
    const { rerender } = render(
      <ModerationControls
        sessionId={SESSION_ID}
        onPauseLesson={pauseSpy}
        onResumeLesson={resumeSpy}
      />,
    );

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());
    await waitFor(() => expect(moderationStateText()).toBe('Moderation state: pause'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { input, init } = firstPostCall(fetchMock);
    expect(String(input)).toBe(signalsUrl());
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(postedBodies(fetchMock)).toEqual([
      { kind: 'self_harm', severity: 'high', detectorVersion: 'mock-detector-v1' },
    ]);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(resumeSpy).not.toHaveBeenCalled();

    rerender(
      <ModerationControls
        sessionId={SESSION_ID}
        onPauseLesson={pauseSpy}
        onResumeLesson={resumeSpy}
      />,
    );
    await Promise.resolve();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it.each([
    ['none', 'clear'],
    ['warn', 'warned'],
    ['mute', 'muted'],
    ['pause', 'paused'],
  ] as const)('renders the returned %s action as moderation state', async (action, level) => {
    stubFetch(() => jsonResponse(200, decisionFixture(level, action)));
    const pauseSpy = vi.fn();
    const resumeSpy = vi.fn();
    render(
      <ModerationControls
        sessionId={SESSION_ID}
        onPauseLesson={pauseSpy}
        onResumeLesson={resumeSpy}
      />,
    );

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());

    await waitFor(() => expect(moderationStateText()).toBe(`Moderation state: ${action}`));
    expect(pauseSpy).toHaveBeenCalledTimes(action === 'pause' ? 1 : 0);
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('invokes each pause and resume callback once with no server write and no state change', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, decisionFixture('warned', 'warn')));
    const pauseSpy = vi.fn();
    const resumeSpy = vi.fn();
    render(
      <ModerationControls
        sessionId={SESSION_ID}
        onPauseLesson={pauseSpy}
        onResumeLesson={resumeSpy}
      />,
    );

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());
    await waitFor(() => expect(moderationStateText()).toBe('Moderation state: warn'));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Pause lesson' }));
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(moderationStateText()).toBe('Moderation state: warn');

    fireEvent.click(screen.getByRole('button', { name: 'Resume lesson' }));
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(moderationStateText()).toBe('Moderation state: warn');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['VALIDATION_FAILED', 400],
    ['SESSION_NOT_FOUND', 404],
  ] as const)(
    'renders the %s server error code in one role=alert region with a code-free message',
    async (code, status) => {
      const fetchMock = stubFetch(() => jsonResponse(status, errorEnvelope(code)));
      render(<ModerationControls sessionId={SESSION_ID} />);

      typeReport(SIGNAL_TEXT);
      fireEvent.click(reportButton());

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(code);
      expect(alert.textContent).toContain(GENERIC_FIXTURE_MESSAGE);
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(moderationStateText()).toBe('Moderation state: clear');
      expect(reportButton()).not.toHaveAttribute('disabled');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('renders the generic alert for an unparseable error body and keeps the controls usable', async () => {
    let attempts = 0;
    const fetchMock = stubFetch(() => {
      attempts += 1;
      return attempts === 1
        ? unreadableResponse(502)
        : jsonResponse(200, decisionFixture('warned', 'warn'));
    });
    render(<ModerationControls sessionId={SESSION_ID} />);

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(GENERIC_MODERATION_ERROR);
    expect(moderationStateText()).toBe('Moderation state: clear');
    expect(reportField()).toHaveValue(SIGNAL_TEXT);
    expect(reportButton()).not.toHaveAttribute('disabled');

    fireEvent.click(reportButton());
    await waitFor(() => expect(moderationStateText()).toBe('Moderation state: warn'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('renders the generic alert on a network failure and keeps the controls usable', async () => {
    const fetchMock = stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    render(<ModerationControls sessionId={SESSION_ID} />);

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(GENERIC_MODERATION_ERROR);
    expect(moderationStateText()).toBe('Moderation state: clear');
    expect(reportButton()).not.toHaveAttribute('disabled');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed 200 decision with the generic alert and leaves the state unchanged', async () => {
    stubFetch(() => jsonResponse(200, { level: 'removed', action: 'remove', reversible: false }));
    render(<ModerationControls sessionId={SESSION_ID} />);

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(GENERIC_MODERATION_ERROR);
    expect(moderationStateText()).toBe('Moderation state: clear');
    expect(screen.queryByText('remove')).toBeNull();
  });

  it('uses an h2 Moderation heading under the session page h1 and never skips a heading level', () => {
    const fetchMock = stubFetch();
    const { container } = render(<ModerationControls sessionId={SESSION_ID} />);
    expect(fetchMock).not.toHaveBeenCalled();

    const headings = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6')).map(
      (heading) => Number(heading.tagName.slice(1)),
    );
    expect(headings).toEqual([2]);
    expect(screen.getByRole('heading', { level: 2, name: 'Moderation' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Moderation controls' })).toBeVisible();
  });
});

const HARNESS_INITIAL_WORLD: WorldState = {
  atMs: 0,
  camera: { framing: null, targetAnchor: null },
  teacher: { lookTarget: null, pointTarget: null, hand: null },
  scene: { params: { axisTiltDeg: 23.4, orbitSpeed: 0.5 } },
  light: { sunElevationDeg: null, shadowLengthM: null },
  learner: { grab: null, silenceUntilMs: 0 },
};

const HARNESS_GRAPH: PlayerOptions['graph'] = { anchors: new Map() };

const HARNESS_TIMELINE: Timeline = {
  entries: [
    {
      cueId: 'c-harness-animate',
      atMs: 0,
      primitive: 'scene.animateParam',
      params: { parameter: 'axisTiltDeg', from: 0, to: 90, durationMs: HARNESS_ANIMATE_MS },
      track: 'scene',
      durationMs: HARNESS_ANIMATE_MS,
      approximate: false,
    },
  ],
  durationMs: HARNESS_ANIMATE_MS,
  approximateCueIds: [],
};

class FakeScheduler implements FrameScheduler {
  private nextId = 1;
  private readonly pending = new Map<number, (...args: number[]) => void>();
  requestedCount = 0;

  request(callback: () => void): number {
    const id = this.nextId;
    this.nextId += 1;
    this.pending.set(id, callback);
    this.requestedCount += 1;
    return id;
  }

  cancel(id: number): void {
    this.pending.delete(id);
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  runFrame(timestampMs: number): void {
    const first = this.pending.entries().next();
    if (first.done === true) {
      throw new Error('no frame was scheduled');
    }
    const [id, callback] = first.value;
    this.pending.delete(id);
    callback(timestampMs);
  }
}

interface HarnessProps {
  readonly scheduler: FrameScheduler;
  readonly clock: ManualClock;
  readonly handleRef: RefObject<PlayerHandle | null>;
  readonly onPause: () => void;
  readonly onResume: () => void;
}

function PauseHarness({ scheduler, clock, handleRef, onPause, onResume }: HarnessProps) {
  const player = usePlayer({
    timeline: HARNESS_TIMELINE,
    graph: HARNESS_GRAPH,
    initialWorld: HARNESS_INITIAL_WORLD,
    scheduler,
    clock,
  });
  useEffect(() => {
    handleRef.current = player;
  }, [handleRef, player]);
  return (
    <ModerationControls
      sessionId={SESSION_ID}
      onPauseLesson={() => {
        onPause();
        player.pause();
      }}
      onResumeLesson={() => {
        onResume();
        player.play();
      }}
    />
  );
}

function playerHandle(handleRef: RefObject<PlayerHandle | null>): PlayerHandle {
  const player = handleRef.current;
  if (player === null) {
    throw new Error('the player handle was not captured');
  }
  return player;
}

describe('Pause/Resume harness with the real usePlayer', () => {
  it('stops the real usePlayer clock on a pause decision and resumes on Resume lesson', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, decisionFixture('paused', 'pause')));
    const clock = new ManualClock();
    const scheduler = new FakeScheduler();
    const handleRef = createRef<PlayerHandle | null>();
    const onPause = vi.fn();
    const onResume = vi.fn();
    render(
      <PauseHarness
        scheduler={scheduler}
        clock={clock}
        handleRef={handleRef}
        onPause={onPause}
        onResume={onResume}
      />,
    );

    act(() => {
      playerHandle(handleRef).play();
    });
    clock.advance(250);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(playerHandle(handleRef).store.getSnapshot().atMs).toBe(250);
    expect(scheduler.pendingCount).toBe(1);

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());
    await waitFor(() => expect(onPause).toHaveBeenCalledTimes(1));

    expect(playerHandle(handleRef).status).toBe('paused');
    expect(scheduler.pendingCount).toBe(0);
    expect(postCalls(fetchMock)).toHaveLength(1);
    expect(playerHandle(handleRef).store.getSnapshot().atMs).toBe(250);

    clock.advance(500);
    expect(scheduler.pendingCount).toBe(0);
    expect(playerHandle(handleRef).store.getSnapshot().atMs).toBe(250);
    expect(() => scheduler.runFrame(0)).toThrow('no frame was scheduled');

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume lesson' }));
    });
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(scheduler.pendingCount).toBe(1);

    clock.advance(250);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(playerHandle(handleRef).store.getSnapshot().atMs).toBe(500);
    expect(postCalls(fetchMock)).toHaveLength(1);
  });
});

function playerLesson(): LessonView {
  return LessonViewSchema.parse({
    id: '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f73',
    sessionId: SESSION_ID,
    version: 1,
    readyAt: '2027-01-01T00:00:00.000Z',
    plan: {
      schemaVersion: 1,
      id: 'plan-pause',
      evidencePacketId: 'packet-pause',
      topic: { id: 'topic-pause', rawText: 'Why does the teacher pause?' },
      audience: {
        ageBand: '16+',
        readingLevel: 'intro',
        priorKnowledge: 'none',
        pace: 'standard',
      },
      title: 'Pause proof',
      objective: 'The learner can say the player clock stops on pause.',
      estimatedMinutes: 5,
      arc: { setup: ['pause'], confrontation: ['clock'], resolution: ['resume'] },
      scenes: [],
    },
    scenes: [
      {
        id: '00000000-0000-4000-8000-000000000000',
        index: 0,
        idea: 'The held scene',
        sceneSpec: {
          schemaVersion: 1,
          sceneId: 'scene-pause',
          anchors: ['sun'],
          objects: [],
          lights: [],
          manipulables: [],
        },
        cueSheet: {
          schemaVersion: 1,
          sceneId: 'scene-pause',
          utterances: [
            { id: 'scene-pause:u1', text: 'The clock test scene.', voiceId: 'teacher.maya' },
          ],
          cues: [
            {
              id: 'c-hold-pause',
              track: 'learner',
              primitive: 'learner.holdSilence',
              at: { offsetMs: 0 },
              params: { ms: 4_000 },
            },
          ],
        },
        utterances: [
          {
            utteranceId: 'scene-pause:u1',
            text: 'The clock test scene.',
            startMs: 0,
            durationMs: 300,
            wordTimings: null,
          },
        ],
      },
    ],
  });
}

function StoredPlaceholderScene(props: StoredSceneBoundaryProps) {
  return <div data-testid="stored-scene" data-scene-id={props.sceneSpec.sceneId} />;
}

function storedControl(
  ref: RefObject<StoredLessonPlayerControl | null>,
): StoredLessonPlayerControl {
  const control = ref.current;
  if (control === null) {
    throw new Error('the stored player control ref was not set');
  }
  return control;
}

interface StoredHarnessProps {
  readonly lesson: LessonView;
  readonly scheduler: FrameScheduler;
  readonly clock: ManualClock;
  readonly controlRef: RefObject<StoredLessonPlayerControl | null>;
}

function StoredPlayerModerationHarness({
  lesson,
  scheduler,
  clock,
  controlRef,
}: StoredHarnessProps) {
  return (
    <>
      <StoredLessonPlayer
        lesson={lesson}
        atMs={0}
        scene={StoredPlaceholderScene}
        scheduler={scheduler}
        clock={clock}
        controlRef={controlRef}
      />
      <ModerationControls
        sessionId={SESSION_ID}
        onPauseLesson={() => controlRef.current?.pause()}
        onResumeLesson={() => controlRef.current?.resume()}
      />
    </>
  );
}

describe('Stored player moderation clock through the control ref', () => {
  it('pauses and resumes the mounted stored player from the moderation buttons with pending-frame counts', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, decisionFixture('paused', 'pause')));
    const clock = new ManualClock();
    const scheduler = new FakeScheduler();
    const controlRef = createRef<StoredLessonPlayerControl | null>();
    render(
      <StoredPlayerModerationHarness
        lesson={playerLesson()}
        scheduler={scheduler}
        clock={clock}
        controlRef={controlRef}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(scheduler.pendingCount).toBe(1);
    clock.advance(250);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(storedControl(controlRef).getGlobalAtMs()).toBe(250);
    expect(scheduler.pendingCount).toBe(1);

    typeReport(SIGNAL_TEXT);
    fireEvent.click(reportButton());
    await waitFor(() => expect(moderationStateText()).toBe('Moderation state: pause'));

    expect(scheduler.pendingCount).toBe(0);
    expect(storedControl(controlRef).getGlobalAtMs()).toBe(250);
    expect(postCalls(fetchMock)).toHaveLength(1);

    clock.advance(500);
    expect(scheduler.pendingCount).toBe(0);
    expect(storedControl(controlRef).getGlobalAtMs()).toBe(250);
    expect(() => scheduler.runFrame(0)).toThrow('no frame was scheduled');
    expect(screen.getByRole('button', { name: 'Resume' })).toHaveAttribute('data-status', 'paused');

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume lesson' }));
    });
    expect(scheduler.pendingCount).toBe(1);
    clock.advance(250);
    act(() => {
      scheduler.runFrame(0);
    });
    expect(storedControl(controlRef).getGlobalAtMs()).toBe(500);
    expect(postCalls(fetchMock)).toHaveLength(1);
  });
});

describe('session page moderation wiring source', () => {
  it('mounts the panels through the client wrapper and wires Pause/Resume to the player control ref', () => {
    const page = sourceOf('src/app/sessions/[sessionId]/page.tsx');
    const wrapper = sourceOf('src/features/learner/session-wrapper.tsx');
    const controls = sourceOf('src/features/learner/moderation-controls.tsx');

    expect(controls.startsWith("'use client';")).toBe(true);
    expect(page).not.toContain("'use client'");
    expect(page).toContain("from '@/features/learner/session-wrapper'");
    expect(page).toContain('<SessionWrapper');
    expect(page).not.toMatch(/\bfetch\s*\(/);
    expect(page).not.toContain('/api/');
    expect(page).not.toContain('process.env');
    expect(page).not.toMatch(/\buseState\b/);
    expect(page).not.toMatch(/\buseEffect\b/);
    expect(page).toContain('<h1');

    expect(wrapper).toContain("from './moderation-controls'");
    expect(wrapper).toContain("from './ask-panel'");
    expect(wrapper).toContain("from './notes-view'");
    expect(wrapper).toContain('<AskPanel');
    expect(wrapper).toContain('<NotesView sessionId={sessionId} />');
    expect(wrapper).toContain('<ModerationControls');
    expect(wrapper.indexOf('<AskPanel')).toBeLessThan(wrapper.indexOf('<NotesView'));
    expect(wrapper.indexOf('<NotesView')).toBeLessThan(wrapper.indexOf('<ModerationControls'));
    expect(wrapper).toContain('onPauseLesson={pauseLesson}');
    expect(wrapper).toContain('onResumeLesson={resumeLesson}');
    expect(wrapper).toContain('controlRef.current?.pause()');
    expect(wrapper).toContain('controlRef.current?.resume()');
  });
});

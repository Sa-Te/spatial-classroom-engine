import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiErrorSchema, TutorAnswerSchema, type TutorAnswer } from '@sce/contracts';
import { AskPanel } from './ask-panel';
import { API_BASE, parseAtMs } from './learner-api';

// The session ask panel (docs/TECHNICAL_DESIGN.md §14, §19, T54A).
// jsdom proves role, accessible name, the disabled-empty gate, the exact POST
// body with the atMs prop, the transcript list order, the literal resume href,
// one announcement per answer, the six error codes and the generic fallback.
// fetch is stubbed; nothing here touches the network.

const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const ANSWER_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const QUESTION = 'Why is the Sun higher in summer?';
const AT_MS = 12400;
const RESUME_AT_MS = 3100;
const ANSWER_TEXT = 'Earth’s axis tilt changes the Sun’s noon elevation through the year.';
const CLAIM_IDS = ['claim.tilt.1', 'claim.sun.2'];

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

function answerFixture(overrides: Partial<TutorAnswer> = {}): TutorAnswer {
  return TutorAnswerSchema.parse({
    id: ANSWER_ID,
    answer: ANSWER_TEXT,
    groundedClaimIds: CLAIM_IDS,
    resume: { atMs: RESUME_AT_MS },
    ...overrides,
  });
}

function errorEnvelope(code: string) {
  return ApiErrorSchema.parse({
    error: {
      code,
      // Code-free copy so `toContain(code)` proves the component rendered the code.
      message: 'The server refused the request.',
      requestId: 'req-fixture-1',
      retryable: false,
    },
  });
}

function questionUrl(): string {
  return `${API_BASE}/api/v1/sessions/${SESSION_ID}/questions`;
}

function stubFetch(handler?: ResponseFactory) {
  const fetchMock = vi.fn<FetchMock>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === questionUrl() && init?.method === 'POST') {
      if (handler === undefined) {
        throw new Error('test stub received an unexpected question POST');
      }
      return handler();
    }
    throw new Error(`test stub received an unexpected request: ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function questionPostCalls(fetchMock: Mock<FetchMock>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
}

function firstQuestionCall(fetchMock: Mock<FetchMock>): {
  readonly input: RequestInfo | URL;
  readonly init: RequestInit | undefined;
} {
  const [call] = questionPostCalls(fetchMock);
  if (call === undefined) {
    throw new Error('no POST to the questions endpoint was captured');
  }
  const [input, init] = call;
  return { input, init };
}

function postedBodies(fetchMock: Mock<FetchMock>): unknown[] {
  return questionPostCalls(fetchMock).map(([, init]) => {
    const body = init?.body;
    if (typeof body !== 'string') {
      throw new Error('the question POST body was not a JSON string');
    }
    return JSON.parse(body) as unknown;
  });
}

function formOf(container: HTMLElement): HTMLFormElement {
  const form = container.querySelector('form');
  if (!(form instanceof HTMLFormElement)) {
    throw new Error('AskPanel rendered no <form>');
  }
  return form;
}

function questionField(): HTMLElement {
  return screen.getByRole('textbox', { name: 'Question' });
}

function askButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Ask' });
}

function typeQuestion(value: string = QUESTION): void {
  fireEvent.change(questionField(), { target: { value } });
}

function transcriptItems(): HTMLElement[] {
  return within(screen.getByRole('list', { name: 'Transcript' })).queryAllByRole('listitem');
}

function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseAtMs', () => {
  it('defaults missing, empty and empty-array query values to 0', () => {
    expect(parseAtMs(undefined)).toBe(0);
    expect(parseAtMs('')).toBe(0);
    expect(parseAtMs([])).toBe(0);
  });

  it('parses a non-zero integer string and the first array value', () => {
    expect(parseAtMs('12400')).toBe(12400);
    expect(parseAtMs(['12400', '5'])).toBe(12400);
    expect(parseAtMs('0')).toBe(0);
    expect(parseAtMs(' 12400 ')).toBe(12400);
  });

  it('falls back to 0 for negative, fractional, exponent, unsafe and garbage values', () => {
    for (const raw of [
      '-1',
      '-12400',
      '1.5',
      '12.0',
      '1e4',
      'abc',
      '12400abc',
      'Infinity',
      'NaN',
      '99999999999999999999',
    ]) {
      expect(parseAtMs(raw), raw).toBe(0);
    }
  });
});

describe('AskPanel', () => {
  it('renders the labelled input, one disabled submit, an empty transcript list and status, with zero fetches on mount', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture()));
    render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);
    await Promise.resolve();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(questionField()).toBeVisible();

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Ask');
    expect(buttons[0]).toHaveAttribute('type', 'submit');
    expect(buttons[0]).toHaveAttribute('disabled');

    const list = screen.getByRole('list', { name: 'Transcript' });
    expect(list).toBeVisible();
    expect(within(list).queryAllByRole('listitem')).toHaveLength(0);

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status.textContent).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('matches every control accessible name to its visible label text and keeps it focusable', () => {
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture()));
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);
    expect(fetchMock).not.toHaveBeenCalled();

    const controls = Array.from(
      container.querySelectorAll<HTMLElement>('input, textarea, select, button'),
    );
    expect(controls).toHaveLength(2);
    for (const control of controls) {
      let visibleLabel = '';
      let role: 'button' | 'textbox';
      if (control instanceof HTMLButtonElement) {
        visibleLabel = control.textContent?.trim() ?? '';
        role = 'button';
      } else if (control instanceof HTMLTextAreaElement || control instanceof HTMLInputElement) {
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

  it('keeps submit disabled and sends zero requests while the question is empty or whitespace', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture()));
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);
    const form = formOf(container);

    expect(askButton()).toHaveAttribute('disabled');
    fireEvent.submit(form);
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();

    typeQuestion('   ');
    expect(askButton()).toHaveAttribute('disabled');
    fireEvent.submit(form);
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();

    typeQuestion(QUESTION);
    expect(askButton()).not.toHaveAttribute('disabled');
  });

  it('posts the exact { text, atMs } body from the prop and appends question, answer, claims and resume link in DOM order', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture()));
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);

    typeQuestion();
    fireEvent.submit(formOf(container));

    await waitFor(() => expect(questionPostCalls(fetchMock)).toHaveLength(1));
    const { input, init } = firstQuestionCall(fetchMock);
    expect(String(input)).toBe(questionUrl());
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(postedBodies(fetchMock)).toEqual([{ text: QUESTION, atMs: AT_MS }]);
    expect(fetchMock.mock.calls.every(([, callInit]) => callInit?.method === 'POST')).toBe(true);
    expect(fetchMock.mock.calls.some(([request]) => String(request).includes('/history'))).toBe(
      false,
    );

    await waitFor(() => expect(transcriptItems()).toHaveLength(1));
    const [item] = transcriptItems();
    if (item === undefined) {
      throw new Error('the transcript list item was not found');
    }
    const text = item.textContent ?? '';
    expect(text).toContain(QUESTION);
    expect(text).toContain(ANSWER_TEXT);
    for (const claimId of CLAIM_IDS) {
      expect(text).toContain(claimId);
    }

    const link = within(item).getByRole('link', { name: /resume/i });
    expect(link).toHaveAttribute('href', `/sessions/${SESSION_ID}?atMs=${RESUME_AT_MS}`);
    expect(link.getAttribute('href')).not.toBe('/player');
    expect(link.getAttribute('href')).not.toContain('/player?at=');

    const children = Array.from(item.children);
    expect(children.map((child) => child.tagName)).toEqual(['P', 'P', 'P', 'A']);
    const [questionPara, answerPara, claimsPara, resumeLink] = children;
    if (
      questionPara === undefined ||
      answerPara === undefined ||
      claimsPara === undefined ||
      resumeLink === undefined
    ) {
      throw new Error('the transcript list item has fewer than four direct children');
    }
    expect(questionPara.textContent).toBe(`Question: ${QUESTION}`);
    expect(answerPara.textContent).toBe(`Answer: ${ANSWER_TEXT}`);
    expect(claimsPara.textContent).toBe(`Claims: ${CLAIM_IDS.join(', ')}`);
    expect(resumeLink).toBe(link);
    expect(resumeLink.textContent).toBe(`Resume lesson at ${RESUME_AT_MS} ms`);

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status.textContent).toContain(ANSWER_TEXT);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads readAtMs at submit time and sends two different live instants instead of the numeric seed', async () => {
    let liveAtMs = 1_400;
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture()));
    const readAtMs = vi.fn(() => liveAtMs);
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={0} readAtMs={readAtMs} />);
    expect(readAtMs).not.toHaveBeenCalled();

    typeQuestion('First live question');
    fireEvent.submit(formOf(container));
    await waitFor(() => expect(questionPostCalls(fetchMock)).toHaveLength(1));

    liveAtMs = 1_700;
    typeQuestion('Second live question');
    fireEvent.submit(formOf(container));
    await waitFor(() => expect(questionPostCalls(fetchMock)).toHaveLength(2));

    expect(postedBodies(fetchMock)).toEqual([
      { text: 'First live question', atMs: 1_400 },
      { text: 'Second live question', atMs: 1_700 },
    ]);
    expect(readAtMs).toHaveBeenCalledTimes(2);
    expect(readAtMs).toHaveBeenCalledTimes(questionPostCalls(fetchMock).length);
    const [firstBody] = postedBodies(fetchMock) as readonly { atMs: number }[];
    expect(firstBody?.atMs).not.toBe(0);
    expect(firstBody?.atMs).not.toBe(AT_MS);
  });

  it('refuses a non-integer live readAtMs without sending a request', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture()));
    const { container } = render(
      <AskPanel sessionId={SESSION_ID} atMs={AT_MS} readAtMs={() => Number.NaN} />,
    );

    typeQuestion();
    fireEvent.submit(formOf(container));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not be answered/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(transcriptItems()).toHaveLength(0);
  });

  it('announces the newest answer exactly once and grows by zero on typing or rerender', async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture()));
    const { container, rerender } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);
    const status = screen.getByRole('status');
    const announced: string[] = [];
    const observer = new MutationObserver(() => {
      const next = status.textContent ?? '';
      if (announced[announced.length - 1] !== next) {
        announced.push(next);
      }
    });
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    expect(announced).toHaveLength(0);

    typeQuestion();
    fireEvent.submit(formOf(container));
    await waitFor(() => expect(status.textContent).toContain(ANSWER_TEXT));
    await settle();
    expect(announced).toHaveLength(1);

    typeQuestion('A follow-up question that is not submitted');
    await settle();
    rerender(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);
    await settle();
    expect(announced).toHaveLength(1);
    expect(questionPostCalls(fetchMock)).toHaveLength(1);
    observer.disconnect();
  });

  it.each([
    ['VALIDATION_FAILED', 400],
    ['SESSION_NOT_FOUND', 404],
    ['LESSON_NOT_READY', 404],
    ['TUTOR_CITATION_UNRESOLVED', 422],
    ['TUTOR_RESUME_OUT_OF_RANGE', 422],
    ['TUTOR_ANSWER_INVALID', 502],
  ] as const)(
    'renders the %s server error code in a role=alert region',
    async (code, statusCode) => {
      const fetchMock = stubFetch(() => jsonResponse(statusCode, errorEnvelope(code)));
      const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);

      typeQuestion();
      fireEvent.submit(formOf(container));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(code);
      expect(alert.textContent).toContain('The server refused the request.');
      expect(screen.getByRole('status').textContent).toBe('');
      expect(transcriptItems()).toHaveLength(0);
      expect(questionPostCalls(fetchMock)).toHaveLength(1);
    },
  );

  it('renders a generic alert for an unparseable error body and lets the learner resubmit', async () => {
    let attempts = 0;
    const fetchMock = stubFetch(() => {
      attempts += 1;
      return attempts === 1 ? unreadableResponse(502) : jsonResponse(200, answerFixture());
    });
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);

    typeQuestion();
    fireEvent.submit(formOf(container));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not be answered/i);
    expect(alert.textContent).not.toContain('502');
    expect(questionField()).toHaveValue(QUESTION);
    expect(screen.getByRole('status').textContent).toBe('');
    expect(transcriptItems()).toHaveLength(0);

    fireEvent.submit(formOf(container));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(ANSWER_TEXT));

    expect(screen.queryByRole('alert')).toBeNull();
    expect(transcriptItems()).toHaveLength(1);
    expect(questionPostCalls(fetchMock)).toHaveLength(2);
  });

  it('rejects a 200 body that fails TutorAnswerSchema with the generic message and no transcript entry', async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, {
        id: 'not-a-uuid',
        answer: '',
        groundedClaimIds: [],
        resume: { atMs: -1 },
      }),
    );
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);

    typeQuestion();
    fireEvent.submit(formOf(container));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not be answered/i);
    expect(alert.textContent).not.toContain('TUTOR_ANSWER_INVALID');
    expect(transcriptItems()).toHaveLength(0);
    expect(screen.getByRole('status').textContent).toBe('');
    expect(questionPostCalls(fetchMock)).toHaveLength(1);
  });

  it('renders the generic alert on a network failure and keeps the form usable', async () => {
    const fetchMock = stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);

    typeQuestion();
    fireEvent.submit(formOf(container));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not be answered/i);
    expect(transcriptItems()).toHaveLength(0);
    expect(askButton()).not.toHaveAttribute('disabled');
    expect(questionPostCalls(fetchMock)).toHaveLength(1);
  });

  it('renders an HTML-shaped answer as text and creates no element or script from it', async () => {
    const hostile = 'Use <b>bold</b> and <img src=x onerror=alert(1)> <script>alert(1)</script>';
    const fetchMock = stubFetch(() => jsonResponse(200, answerFixture({ answer: hostile })));
    const { container } = render(<AskPanel sessionId={SESSION_ID} atMs={AT_MS} />);

    typeQuestion();
    fireEvent.submit(formOf(container));

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(hostile));
    const item = transcriptItems()[0];
    if (item === undefined) {
      throw new Error('the transcript list item was not found');
    }
    expect(item.textContent).toContain(hostile);
    expect(item.querySelector('b')).toBeNull();
    expect(item.querySelector('img')).toBeNull();
    expect(item.querySelector('script')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(questionPostCalls(fetchMock)).toHaveLength(1);
  });
});

const ASK_SHIPPED = [
  'src/app/sessions/[sessionId]/page.tsx',
  'src/features/learner/session-wrapper.tsx',
  'src/features/learner/ask-panel.tsx',
  'src/features/learner/learner-api.ts',
] as const;

function sourceOf(path: string): string {
  const source = readFileSync(join(process.cwd(), path), 'utf8');
  expect(source.length, `${path} read as empty`).toBeGreaterThan(0);
  return source;
}

function shippedSources(): (readonly [string, string])[] {
  return ASK_SHIPPED.map((path) => [path, sourceOf(path)] as const);
}

function importsOf(source: string): string[] {
  return Array.from(source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g))
    .map((match) => match[1])
    .filter((moduleName): moduleName is string => moduleName !== undefined);
}

describe('ask panel source', () => {
  it('keeps the session route a thin server page that parses ?atMs= and mounts the client wrapper', () => {
    const page = sourceOf('src/app/sessions/[sessionId]/page.tsx');
    const wrapper = sourceOf('src/features/learner/session-wrapper.tsx');
    const panel = sourceOf('src/features/learner/ask-panel.tsx');

    expect(panel.startsWith("'use client';")).toBe(true);
    expect(wrapper.startsWith("'use client';")).toBe(true);
    expect(page).not.toContain("'use client'");
    expect(page).toContain("from '@/features/learner/session-wrapper'");
    expect(page).toContain('<SessionWrapper');
    expect(page).toContain('sessionId={sessionId}');
    expect(page).toContain('atMs={atMs}');
    expect(page).toContain('await params');
    expect(page).toContain('await searchParams');
    expect(page).toContain('parseAtMs');
    expect(page).toContain('params: Promise<{ sessionId: string }>');
    expect(page).toContain('searchParams: Promise<{ atMs?: string | string[] }>');
    expect(page).not.toMatch(/\bfetch\s*\(/);
    expect(page).not.toContain('/api/');
    expect(page).not.toContain('process.env');
    expect(page).not.toMatch(/\buseState\b/);
    expect(page).not.toMatch(/\buseEffect\b/);
    // T85 moves the panels behind the four-state wrapper; the ask panel is
    // mounted there, never in the server page.
    expect(wrapper).toContain("from './ask-panel'");
    expect(wrapper).toContain('<AskPanel');
    expect(wrapper).toContain('sessionId={sessionId}');
    expect(wrapper).toContain('readAtMs=');
  });

  it('calls no build, moderation or history endpoint and keeps fetch only in learner-api', () => {
    for (const [path, source] of shippedSources()) {
      // T82 adds the build endpoint to learner-api and mounts BuildPanel on the
      // page (whose import path names build-panel); neither the page nor the
      // ask panel calls a build endpoint itself.
      if (path !== 'src/features/learner/learner-api.ts') {
        expect(source, path).not.toMatch(/\/api\/v1\/[^'"`]*\/build\b/);
      }
      // T55 adds the signals endpoint to learner-api; the ask panel itself
      // still calls no moderation endpoint.
      if (path !== 'src/features/learner/learner-api.ts') {
        expect(source, path).not.toMatch(/\/signals\b/);
      }
      expect(source, path).not.toMatch(/\/history\b/);
      if (path !== 'src/features/learner/learner-api.ts') {
        expect(source, path).not.toMatch(/\bfetch\s*\(/);
      }
    }

    const panel = sourceOf('src/features/learner/ask-panel.tsx');
    const page = sourceOf('src/app/sessions/[sessionId]/page.tsx');
    const api = sourceOf('src/features/learner/learner-api.ts');

    // T54B adds the notes endpoint to learner-api and NotesView to the page;
    // the ask panel itself still calls no notes endpoint.
    expect(panel).not.toMatch(/\/notes\b/);
    expect(panel).not.toContain('/api/');
    expect(panel).not.toContain('process.env');
    expect(api).toContain('`${API_BASE}/api/v1/sessions/${sessionId}/questions`');
    expect(api.match(/ApiErrorSchema\.safeParse/g) ?? []).toHaveLength(1);
    expect(panel).not.toMatch(/ApiErrorSchema|safeParse/);
    expect(page).not.toMatch(/ApiErrorSchema|safeParse/);
  });

  it('adds no dependency to the new files and imports only the existing modules', () => {
    // T58 adds the LearnerShell wrapper to the session page.
    const allowed = new Set([
      'react',
      '@sce/contracts',
      './learner-api',
      '@/features/learner/ask-panel',
      '@/features/learner/learner-api',
      '@/features/learner/learner-shell',
      '@/features/learner/moderation-controls',
      '@/features/learner/notes-view',
      // T82 mounts the build panel on the session page.
      '@/features/learner/build-panel',
      // T85 mounts the client session wrapper on the page.
      '@/features/learner/session-wrapper',
      '@/features/player/stored-lesson-player',
      '@/features/player/use-player',
      '@sce/timeline',
      // T85's wrapper mounts the existing learner panels by relative import.
      './ask-panel',
      './build-panel',
      './moderation-controls',
      './notes-view',
      // T60 adds the session surface CSS module to the page and ask panel.
      './session.module.css',
      '@/features/learner/session.module.css',
    ]);
    for (const [path, source] of shippedSources()) {
      for (const moduleName of importsOf(source)) {
        expect(allowed.has(moduleName), `${path} imports ${moduleName}`).toBe(true);
      }
      expect(source, path).not.toMatch(/from\s+['"]next\/link['"]/);
      expect(source, path).not.toMatch(/from\s+['"]three['"]/);
      expect(source, path).not.toMatch(/from\s+['"]@react-three\//);
      expect(source, path).not.toMatch(/from\s+['"]zod['"]/);
    }
  });

  it('ships no raw HTML injection and renders the answer as text', () => {
    for (const [path, source] of shippedSources()) {
      expect(source, path).not.toContain('dangerouslySetInnerHTML');
      expect(source, path).not.toContain('innerHTML');
    }
    const panel = sourceOf('src/features/learner/ask-panel.tsx');
    expect(panel).toContain('{entry.answer.answer}');
    expect(panel).not.toContain('aria-hidden');
    expect(panel).toContain('readAtMs');
    expect(panel).toContain('href={`/sessions/${sessionId}?atMs=${entry.answer.resume.atMs}`}');
    expect(panel).not.toContain('/player?at=');
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ApiErrorSchema,
  AudienceProfileSchema,
  SessionViewSchema,
  TeacherViewSchema,
  type SessionView,
  type TeacherView,
} from '@sce/contracts';
import { LearnerEntry } from './learner-entry';

// The 16+ gate and learner entry form (docs/TECHNICAL_DESIGN.md §14, §19,
// P4-entry-*). jsdom proves role, accessible name, the disabled gate, the exact
// request body and the error/status regions. Real Tab traversal, zoom, contrast
// and focus visibility stay deferred to T38's browser run or human sign-off.
// fetch is stubbed; nothing here touches the network.

const TOPIC = 'Why does Earth have seasons?';
const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const CHECKBOX_NAME = 'I confirm I am 16 or older.';
const GATE_STATEMENT = 'Age band: 16+. This service is for learners aged 16+ only.';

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

function sessionFixture(overrides: Partial<SessionView> = {}): SessionView {
  return SessionViewSchema.parse({
    id: SESSION_ID,
    topic: TOPIC,
    audience: { ageBand: '16+', readingLevel: 'intro', priorKnowledge: 'none', pace: 'slower' },
    state: 'queued',
    createdAt: '2026-12-18T12:00:00.000Z',
    expiresAt: null,
    ...overrides,
  });
}

function teacherFixture(id: string, displayName: string): TeacherView {
  return TeacherViewSchema.parse({
    id,
    displayName,
    archetype: 'explainer',
    voiceId: `voice.${id}`,
    registerByAge: { '16+': 'Plain and warm.' },
    style: 'warm',
    avatarRef: `/avatars/${id}.png`,
  });
}

function errorEnvelope(code: string) {
  return ApiErrorSchema.parse({
    error: {
      code,
      message: 'The server refused the request.',
      requestId: 'req-fixture-1',
      retryable: false,
    },
  });
}

function stubFetch(handlers: { teachers?: ResponseFactory; session?: ResponseFactory } = {}) {
  const fetchMock = vi.fn<FetchMock>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/api/v1/teachers') && (init?.method ?? 'GET') === 'GET') {
      return handlers.teachers === undefined ? jsonResponse(200, []) : handlers.teachers();
    }
    if (url.endsWith('/api/v1/sessions') && init?.method === 'POST') {
      if (handlers.session === undefined) {
        throw new Error('test stub received an unexpected POST /api/v1/sessions');
      }
      return handlers.session();
    }
    throw new Error(`test stub received an unexpected request: ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sessionPostCalls(fetchMock: Mock<FetchMock>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
}

interface PostedSessionBody {
  readonly topic?: string;
  readonly audience?: {
    readonly ageBand?: string;
    readonly readingLevel?: string;
    readonly priorKnowledge?: string;
    readonly pace?: string;
  };
  readonly ageGateAccepted?: unknown;
  readonly teacherId?: string;
}

function postedSessionBodies(fetchMock: Mock<FetchMock>): PostedSessionBody[] {
  return sessionPostCalls(fetchMock).map(([, init]) => {
    const body = init?.body;
    if (typeof body !== 'string') {
      throw new Error('the POST /api/v1/sessions body was not a JSON string');
    }
    return JSON.parse(body) as PostedSessionBody;
  });
}

function teacherGetUrls(fetchMock: Mock<FetchMock>): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => (init?.method ?? 'GET') === 'GET')
    .map(([input]) => String(input));
}

function sessionPostUrls(fetchMock: Mock<FetchMock>): string[] {
  return sessionPostCalls(fetchMock).map(([input]) => String(input));
}

function formOf(container: HTMLElement): HTMLFormElement {
  const form = container.querySelector('form');
  if (!(form instanceof HTMLFormElement)) {
    throw new Error('LearnerEntry rendered no <form>');
  }
  return form;
}

function checkboxOf(): HTMLElement {
  return screen.getByRole('checkbox', { name: CHECKBOX_NAME });
}

function topicInput(): HTMLElement {
  return screen.getByRole('textbox', { name: 'Topic' });
}

function tickGate(): void {
  fireEvent.click(checkboxOf());
}

function setTopic(): void {
  fireEvent.change(topicInput(), { target: { value: TOPIC } });
}

function optionValues(select: HTMLElement): string[] {
  if (!(select instanceof HTMLSelectElement)) {
    throw new Error('expected a native <select>');
  }
  return Array.from(select.options).map((option) => option.value);
}

function firstPostedBody(fetchMock: Mock<FetchMock>): PostedSessionBody {
  const [body] = postedSessionBodies(fetchMock);
  if (body === undefined) {
    throw new Error('no POST /api/v1/sessions body was captured');
  }
  return body;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LearnerEntry form', () => {
  it('renders every control by role and accessible name and derives audience options from the contract', () => {
    stubFetch();
    const { container } = render(<LearnerEntry />);

    expect(topicInput()).toBeVisible();
    const readingLevel = screen.getByRole('combobox', { name: 'Reading level' });
    const priorKnowledge = screen.getByRole('combobox', { name: 'Prior knowledge' });
    const pace = screen.getByRole('combobox', { name: 'Pace' });
    expect(optionValues(readingLevel)).toEqual([
      ...AudienceProfileSchema.shape.readingLevel.options,
    ]);
    expect(optionValues(priorKnowledge)).toEqual([
      ...AudienceProfileSchema.shape.priorKnowledge.options,
    ]);
    expect(optionValues(pace)).toEqual([...AudienceProfileSchema.shape.pace.options]);
    expect(screen.getByRole('combobox', { name: 'Teacher (optional)' })).toBeVisible();

    const checkbox = checkboxOf();
    expect(checkbox).toBeVisible();
    expect(checkbox).not.toBeChecked();

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Start session');
    expect(buttons[0]).toHaveAttribute('type', 'submit');

    const statement = screen.getByText(GATE_STATEMENT);
    expect(statement).toBeVisible();
    expect(statement.closest('input, select, textarea, button')).toBeNull();
    expect(screen.queryByRole('combobox', { name: /age band/i })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /age band/i })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: '16+' })).toBeNull();

    const controls = Array.from(container.querySelectorAll<HTMLElement>('input, select, button'));
    expect(controls).toHaveLength(7);
    for (const control of controls) {
      expect(control.closest('[aria-hidden="true"]')).toBeNull();
      expect(control).not.toHaveAttribute('aria-hidden');
      expect(control.getAttribute('tabindex')).not.toBe('-1');
    }
  });

  it('matches every control accessible name to its visible label text', () => {
    stubFetch();
    const { container } = render(<LearnerEntry />);

    const controls = Array.from(container.querySelectorAll<HTMLElement>('input, select, button'));
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      let visibleLabel = '';
      let role: 'button' | 'checkbox' | 'combobox' | 'textbox';
      if (control instanceof HTMLButtonElement) {
        visibleLabel = control.textContent?.trim() ?? '';
        role = 'button';
      } else if (control instanceof HTMLSelectElement) {
        visibleLabel = control.labels?.[0]?.textContent?.trim() ?? '';
        role = 'combobox';
      } else if (control instanceof HTMLInputElement) {
        visibleLabel = control.labels?.[0]?.textContent?.trim() ?? '';
        role = control.type === 'checkbox' ? 'checkbox' : 'textbox';
      } else {
        throw new Error(`unexpected control ${control.tagName}`);
      }
      expect(visibleLabel.length, `${role} has no visible label text`).toBeGreaterThan(0);
      expect(screen.getByRole(role, { name: visibleLabel })).toBe(control);
    }
  });

  it('disables submit until the gate is ticked and sends no POST while unchecked', async () => {
    const fetchMock = stubFetch({ session: () => jsonResponse(201, sessionFixture()) });
    const { container } = render(<LearnerEntry />);
    const form = formOf(container);
    const submit = screen.getByRole('button', { name: 'Start session' });

    expect(submit).toHaveAttribute('disabled');
    expect(checkboxOf()).not.toBeChecked();

    setTopic();
    fireEvent.submit(form);
    await Promise.resolve();
    expect(sessionPostCalls(fetchMock)).toHaveLength(0);

    tickGate();
    expect(submit).not.toHaveAttribute('disabled');
    expect(checkboxOf()).toBeChecked();

    fireEvent.submit(form);
    await waitFor(() => expect(sessionPostCalls(fetchMock)).toHaveLength(1));

    const body = firstPostedBody(fetchMock);
    expect(body).toEqual({
      topic: TOPIC,
      audience: { ageBand: '16+', readingLevel: 'intro', priorKnowledge: 'none', pace: 'slower' },
      ageGateAccepted: true,
      teacherId: 'teacher.maya',
    });
    expect('ageGateAccepted' in body).toBe(true);
    expect(body.ageGateAccepted).toBe(true);
    expect(sessionPostUrls(fetchMock)).toEqual(['http://localhost:8081/api/v1/sessions']);
    expect(teacherGetUrls(fetchMock)).toEqual(['http://localhost:8081/api/v1/teachers']);
    expect(sessionPostUrls(fetchMock).join('')).not.toContain('8080');
  });

  it('sends the chosen audience values, ageBand 16+ and omits teacherId for a blank selection', async () => {
    const fetchMock = stubFetch({ session: () => jsonResponse(201, sessionFixture()) });
    const { container } = render(<LearnerEntry />);
    const form = formOf(container);

    setTopic();
    fireEvent.change(screen.getByRole('combobox', { name: 'Reading level' }), {
      target: { value: 'advanced' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Prior knowledge' }), {
      target: { value: 'strong' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Pace' }), {
      target: { value: 'brisker' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Teacher (optional)' }), {
      target: { value: '' },
    });
    tickGate();
    fireEvent.submit(form);
    await waitFor(() => expect(sessionPostCalls(fetchMock)).toHaveLength(1));

    const body = firstPostedBody(fetchMock);
    expect(body).toEqual({
      topic: TOPIC,
      audience: {
        ageBand: '16+',
        readingLevel: 'advanced',
        priorKnowledge: 'strong',
        pace: 'brisker',
      },
      ageGateAccepted: true,
    });
    expect(body).not.toHaveProperty('teacherId');
  });

  it('populates the teacher select from GET /api/v1/teachers and sends the chosen teacherId', async () => {
    const fetchMock = stubFetch({
      teachers: () =>
        jsonResponse(200, [
          teacherFixture('teacher.maya', 'Maya'),
          teacherFixture('teacher.sol', 'Sol'),
        ]),
      session: () => jsonResponse(201, sessionFixture()),
    });
    const { container } = render(<LearnerEntry />);
    const teacher = screen.getByRole('combobox', { name: 'Teacher (optional)' });

    expect(teacher).toHaveValue('teacher.maya');
    await screen.findByRole('option', { name: 'Sol' });
    expect(optionValues(teacher)).toEqual(['', 'teacher.maya', 'teacher.sol']);
    expect(teacherGetUrls(fetchMock)).toEqual(['http://localhost:8081/api/v1/teachers']);

    fireEvent.change(teacher, { target: { value: 'teacher.sol' } });
    setTopic();
    tickGate();
    fireEvent.submit(formOf(container));
    await waitFor(() => expect(sessionPostCalls(fetchMock)).toHaveLength(1));

    expect(firstPostedBody(fetchMock)).toMatchObject({ teacherId: 'teacher.sol' });
  });

  it('falls back to a selected teacher.maya when GET /api/v1/teachers rejects, and still submits', async () => {
    const fetchMock = stubFetch({
      teachers: () => Promise.reject(new TypeError('Failed to fetch')),
      session: () => jsonResponse(201, sessionFixture()),
    });
    const { container } = render(<LearnerEntry />);
    await waitFor(() => expect(teacherGetUrls(fetchMock)).toHaveLength(1));
    const teacher = screen.getByRole('combobox', { name: 'Teacher (optional)' });
    await waitFor(() => expect(teacher).toHaveValue('teacher.maya'));
    expect(optionValues(teacher)).toContain('teacher.maya');

    setTopic();
    tickGate();
    fireEvent.submit(formOf(container));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(SESSION_ID));

    expect(firstPostedBody(fetchMock)).toMatchObject({ teacherId: 'teacher.maya' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('falls back to a selected teacher.maya when GET /api/v1/teachers returns an empty array, and still submits', async () => {
    const fetchMock = stubFetch({
      teachers: () => jsonResponse(200, []),
      session: () => jsonResponse(201, sessionFixture()),
    });
    const { container } = render(<LearnerEntry />);
    await waitFor(() => expect(teacherGetUrls(fetchMock)).toHaveLength(1));
    const teacher = screen.getByRole('combobox', { name: 'Teacher (optional)' });
    await waitFor(() => expect(teacher).toHaveValue('teacher.maya'));
    expect(optionValues(teacher)).toContain('teacher.maya');

    setTopic();
    tickGate();
    fireEvent.submit(formOf(container));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(SESSION_ID));

    expect(firstPostedBody(fetchMock)).toMatchObject({ teacherId: 'teacher.maya' });
  });

  it('falls back to teacher.maya when the teachers payload is malformed', async () => {
    const fetchMock = stubFetch({
      teachers: () => jsonResponse(200, [{ id: 42, displayName: null }]),
      session: () => jsonResponse(201, sessionFixture()),
    });
    render(<LearnerEntry />);
    await waitFor(() => expect(teacherGetUrls(fetchMock)).toHaveLength(1));
    const teacher = screen.getByRole('combobox', { name: 'Teacher (optional)' });
    await waitFor(() => expect(teacher).toHaveValue('teacher.maya'));
  });

  it('renders the 201 session id, state and session link in a status region without calling build', async () => {
    const fetchMock = stubFetch({ session: () => jsonResponse(201, sessionFixture()) });
    const { container } = render(<LearnerEntry />);
    expect(screen.getByRole('status').textContent).toBe('');

    setTopic();
    tickGate();
    fireEvent.submit(formOf(container));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(SESSION_ID));

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('queued');
    expect(status).toHaveAttribute('aria-live', 'polite');
    const link = screen.getByRole('link', { name: 'Open session' });
    expect(link).toHaveAttribute('href', `/sessions/${SESSION_ID}`);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/build'))).toBe(false);
  });

  it.each([
    ['AGE_GATE_REQUIRED', 400],
    ['VALIDATION_FAILED', 400],
    ['SESSION_NOT_FOUND', 404],
  ])('renders the %s server error code in a role=alert region', async (code, status) => {
    const fetchMock = stubFetch({
      session: () => jsonResponse(status, errorEnvelope(code)),
    });
    const { container } = render(<LearnerEntry />);

    setTopic();
    tickGate();
    fireEvent.submit(formOf(container));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(code);
    expect(screen.getByRole('status').textContent).toBe('');
    expect(sessionPostCalls(fetchMock)).toHaveLength(1);
  });

  it('submits an empty topic so the server validation error is shown instead of a client block', async () => {
    const fetchMock = stubFetch({
      session: () => jsonResponse(400, errorEnvelope('VALIDATION_FAILED')),
    });
    const { container } = render(<LearnerEntry />);

    tickGate();
    fireEvent.submit(formOf(container));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('VALIDATION_FAILED');
    expect(firstPostedBody(fetchMock)).toEqual({
      topic: '',
      audience: { ageBand: '16+', readingLevel: 'intro', priorKnowledge: 'none', pace: 'slower' },
      ageGateAccepted: true,
      teacherId: 'teacher.maya',
    });
  });

  it('renders a generic alert for an unparseable error body and lets the learner resubmit', async () => {
    let attempts = 0;
    const fetchMock = stubFetch({
      session: () => {
        attempts += 1;
        return attempts === 1 ? unreadableResponse(502) : jsonResponse(201, sessionFixture());
      },
    });
    const { container } = render(<LearnerEntry />);
    const form = formOf(container);

    setTopic();
    tickGate();
    fireEvent.submit(form);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not be created/i);
    expect(alert.textContent).not.toContain('502');
    expect(screen.getByRole('status').textContent).toBe('');

    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(SESSION_ID));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sessionPostCalls(fetchMock)).toHaveLength(2);
  });
});

const LEARNER_SHIPPED = [
  'src/app/start/page.tsx',
  'src/features/learner/age-gate.tsx',
  'src/features/learner/learner-entry.tsx',
  'src/features/learner/learner-api.ts',
] as const;

function sourceOf(path: string): string {
  const source = readFileSync(join(process.cwd(), path), 'utf8');
  expect(source.length, `${path} read as empty`).toBeGreaterThan(0);
  return source;
}

function shippedSources(): (readonly [string, string])[] {
  return LEARNER_SHIPPED.map((path) => [path, sourceOf(path)] as const);
}

function ageGateFlagsIn(source: string): string[] {
  return source.match(/NEXT_PUBLIC_[A-Z0-9_]*(?:AGE|GATE|SKIP|BYPASS)[A-Z0-9_]*/gi) ?? [];
}

function skipMechanismsIn(source: string): string[] {
  return (
    source.match(
      /\b(?:skipAgeGate|bypassAgeGate|disableAgeGate|ageGateSkip|ageGateDisabled|skipGate|bypassGate|initialAccepted)\b/gi,
    ) ?? []
  );
}

function nonTrueAgeGateAssignmentsIn(source: string): string[] {
  return source.match(/ageGateAccepted\s*:(?!\s*true\b)[^,\n}]*/g) ?? [];
}

function buildPathsIn(source: string): string[] {
  return source.match(/\/build\b/g) ?? [];
}

describe('learner entry source', () => {
  it('detects a planted age-gate flag built from fragments and ignores the API base URL', () => {
    const plantedBypass = ['NEXT_PUBLIC_', 'AGE', '_GATE_', 'BYPASS'].join('');
    const plantedSkip = ['NEXT_PUBLIC_', 'SKIP', '_AGE_GATE'].join('');
    expect(ageGateFlagsIn(plantedBypass)).toContain(plantedBypass);
    expect(ageGateFlagsIn(plantedSkip)).toContain(plantedSkip);
    expect(ageGateFlagsIn('NEXT_PUBLIC_API_BASE_URL')).toEqual([]);
  });

  it('ships no NEXT_PUBLIC_ flag relating to the age gate, skip or bypass', () => {
    for (const [path, source] of shippedSources()) {
      expect(ageGateFlagsIn(source), path).toEqual([]);
    }
  });

  it('ships no gate-skipping prop or identifier and reads only the API base env var', () => {
    const plantedSkip = ['skip', 'Age', 'Gate'].join('');
    const plantedInitial = ['initial', 'Accepted'].join('');
    expect(skipMechanismsIn(plantedSkip)).toContain(plantedSkip);
    expect(skipMechanismsIn(plantedInitial)).toContain(plantedInitial);

    const envNames: string[] = [];
    for (const [path, source] of shippedSources()) {
      expect(skipMechanismsIn(source), path).toEqual([]);
      for (const match of source.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
        const name = match[1];
        if (name === undefined) {
          throw new Error(`${path}: process.env match had no environment variable name`);
        }
        envNames.push(name);
      }
    }
    expect(envNames).toEqual(['NEXT_PUBLIC_API_BASE_URL']);
  });

  it('sends ageGateAccepted as a literal true from one place and never false', () => {
    const planted = ['ageGateAccepted', ':', 'false'].join(' ');
    expect(nonTrueAgeGateAssignmentsIn(planted)).toHaveLength(1);
    expect(nonTrueAgeGateAssignmentsIn('ageGateAccepted: true')).toEqual([]);

    let occurrences = 0;
    for (const [path, source] of shippedSources()) {
      expect(nonTrueAgeGateAssignmentsIn(source), path).toEqual([]);
      occurrences += (source.match(/ageGateAccepted/g) ?? []).length;
    }
    expect(occurrences).toBe(1);

    const api = sourceOf('src/features/learner/learner-api.ts');
    expect(api).toContain('ageGateAccepted: true');
    const inputBlock = api.match(/export interface CreateSessionInput \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(inputBlock.length).toBeGreaterThan(0);
    expect(inputBlock).not.toContain('ageGateAccepted');
  });

  it('calls no build route, mounts no player and links only to the session route', () => {
    const plantedBuild = ['/api/v1/sessions/', 'id', '/build'].join('');
    expect(buildPathsIn(plantedBuild)).toContain('/build');

    for (const [path, source] of shippedSources()) {
      // T82 adds the build endpoint to learner-api; the entry, the age gate and
      // the start page still call no build endpoint.
      if (path !== 'src/features/learner/learner-api.ts') {
        expect(buildPathsIn(source), path).toEqual([]);
      }
      if (path !== 'src/features/learner/learner-entry.tsx') {
        expect(source, path).not.toMatch(/\bhref\s*=/);
      }
      expect(source, path).not.toMatch(/from\s+['"]next\/link['"]/);
      expect(source, path).not.toMatch(/<Link\b/);
      expect(source, path).not.toContain('/player');
      expect(source, path).not.toMatch(
        /\b(?:usePlayer|ReferenceScene|PlayerSurface|DomFallback|WorldStore)\b/,
      );
      expect(source, path).not.toMatch(/from\s+['"]three['"]/);
      expect(source, path).not.toMatch(/@react-three/);
    }

    const entry = sourceOf('src/features/learner/learner-entry.tsx');
    expect(entry.match(/\bhref\s*=/g) ?? []).toHaveLength(1);
    expect(entry).toContain('href={`/sessions/${session.id}`}');
  });

  it('keeps the form in a client component and keeps the start page free of server fetches', () => {
    const page = sourceOf('src/app/start/page.tsx');
    const entry = sourceOf('src/features/learner/learner-entry.tsx');
    const api = sourceOf('src/features/learner/learner-api.ts');

    expect(entry.startsWith("'use client';")).toBe(true);
    expect(page).toContain("from '@/features/learner/learner-entry'");
    expect(page).toContain('<LearnerEntry');
    expect(page).not.toContain("'use client'");
    expect(page).not.toMatch(/\bfetch\s*\(/);
    expect(page).not.toContain('/api/');
    expect(page).not.toContain('process.env');

    for (const [path, source] of shippedSources()) {
      if (path !== 'src/features/learner/learner-api.ts') {
        expect(source, path).not.toMatch(/\bfetch\s*\(/);
      }
      expect(source, path).not.toContain('8080');
    }

    expect(api).toContain("process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8081'");
    expect(api).toContain('`${API_BASE}/api/v1/teachers`');
    expect(api).toContain('`${API_BASE}/api/v1/sessions`');
  });

  it('marks no control aria-hidden and injects no raw HTML', () => {
    for (const [path, source] of shippedSources()) {
      expect(source, path).not.toContain('aria-hidden');
      expect(source, path).not.toContain('dangerouslySetInnerHTML');
      expect(source, path).not.toContain('.innerHTML');
    }
  });
});

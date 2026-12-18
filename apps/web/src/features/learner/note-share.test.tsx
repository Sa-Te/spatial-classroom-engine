import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiErrorSchema, NoteViewSchema, type NoteView } from '@sce/contracts';
import { NoteShare } from './note-share';
import { API_BASE, GENERIC_NOTE_ERROR } from './learner-api';

// The shared note read (docs/TECHNICAL_DESIGN.md §14, §19, T54B). jsdom and
// renderToStaticMarkup prove the GET happens after mount only, the exact URL
// and method, the read-only structured render with no Generate control, the
// bearer-capability comment, and one role=alert message for 404, malformed id,
// network failure and a malformed 200 body.
// fetch is stubbed; nothing here touches the network.

const NOTE_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const BAD_ID = 'not-a-uuid';
const LESSON_ID = '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f73';
const PACKET_ID = '3f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f74';
const GENERATED_AT = '2026-12-18T10:00:00.000Z';
const CREATED_AT = '2026-12-18T10:00:01.000Z';
const TITLE = 'Why Earth has seasons';
const TOPIC = 'Earth seasons';
const SECTION_HEADING = 'Tilt and light';
const MARKDOWN = '# Why Earth has seasons\n\nEarth’s tilt changes the noon Sun.\n';
const HTTP_URL = 'https://example.org/seasons';
const JS_URL = 'javascript:alert(1)';

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ResponseFactory = () => Response | Promise<Response>;

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function noteFixture(): NoteView {
  return NoteViewSchema.parse({
    id: NOTE_ID,
    lessonId: LESSON_ID,
    payload: {
      schemaVersion: 1,
      lessonId: LESSON_ID,
      lessonVersion: 1,
      evidencePacketId: PACKET_ID,
      generatedAt: GENERATED_AT,
      title: TITLE,
      topic: TOPIC,
      sections: [{ heading: SECTION_HEADING, claimIds: ['claim.tilt'] }],
      claims: [{ claimId: 'claim.tilt', text: 'Earth’s axis is tilted.' }],
      sources: [
        {
          id: 'source.http',
          url: HTTP_URL,
          title: 'Season source',
          publisher: 'Example Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'The tilt changes the angle.',
          licence: 'CC BY 4.0',
        },
        {
          id: 'source.js',
          url: JS_URL,
          title: 'Script source',
          publisher: 'Script Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'Not a link.',
        },
      ],
    },
    renderedMarkdown: MARKDOWN,
    renderedFormat: 'markdown',
    createdAt: CREATED_AT,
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

function noteUrl(noteId: string): string {
  return `${API_BASE}/api/v1/notes/${noteId}`;
}

function stubFetch(noteId: string, handler: ResponseFactory) {
  const fetchMock = vi.fn<FetchMock>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === noteUrl(noteId) && init?.method === 'GET') {
      return handler();
    }
    throw new Error(`test stub received an unexpected request: ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function firstGetCall(fetchMock: Mock<FetchMock>): {
  readonly url: string;
  readonly init: RequestInit | undefined;
} {
  const [call] = fetchMock.mock.calls;
  if (call === undefined) {
    throw new Error('no GET to the note endpoint was captured');
  }
  const [input, init] = call;
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return { url, init };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shared note view', () => {
  it('fetches GET /api/v1/notes/<id> only after mount and renders the shared note read-only', async () => {
    const fetchMock = stubFetch(NOTE_ID, () => jsonResponse(200, noteFixture()));

    const prerendered = renderToStaticMarkup(<NoteShare noteId={NOTE_ID} />);
    expect(prerendered).toContain('Shared note');
    expect(fetchMock).not.toHaveBeenCalled();

    const { container } = render(<NoteShare noteId={NOTE_ID} />);
    await screen.findByRole('heading', { level: 3, name: TITLE });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, init } = firstGetCall(fetchMock);
    expect(url).toBe(`${API_BASE}/api/v1/notes/${NOTE_ID}`);
    expect(init?.method).toBe('GET');
    expect(init?.cache).toBe('no-store');

    const text = container.textContent ?? '';
    expect(text).toContain(TITLE);
    expect(text).toContain(TOPIC);
    expect(text).toContain(GENERATED_AT);
    expect(text).toContain(SECTION_HEADING);
    expect(text).toContain('claim.tilt');
    expect(text).toContain('Earth’s axis is tilted.');
    expect(text).toContain('Season source');
    expect(text).toContain('Example Press');
    expect(text).toContain('Licence: CC BY 4.0');

    const pre = container.querySelector('pre');
    expect(pre?.textContent).toBe(MARKDOWN);
    expect(container.querySelectorAll('pre')).toHaveLength(1);

    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(container.querySelector('a[href^="/notes/"]')).toBeNull();

    const sources = within(container).getByRole('list', { name: 'Sources' });
    expect(sources.querySelectorAll('a')).toHaveLength(1);
    const anchors = sources.querySelectorAll('a');
    const anchor = anchors[0];
    expect(anchor?.getAttribute('href')).toBe(HTTP_URL);
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
    const items = within(sources).getAllByRole('listitem');
    const scriptItem = items.find((item) => item.textContent?.includes('Script source') === true);
    expect(scriptItem?.textContent).toContain(JS_URL);
    expect(scriptItem?.querySelectorAll('a')).toHaveLength(0);

    const levels = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((heading) =>
      Number(heading.tagName.slice(1)),
    );
    expect(levels).toEqual([2, 3, 4]);
  });

  it('renders a NOTE_NOT_FOUND 404 error in exactly one role=alert region', async () => {
    stubFetch(NOTE_ID, () => jsonResponse(404, errorEnvelope('NOTE_NOT_FOUND')));
    const { container } = render(<NoteShare noteId={NOTE_ID} />);

    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert.textContent).toContain('NOTE_NOT_FOUND');
    expect(container.querySelector('article')).toBeNull();
    expect(container.querySelector('pre')).toBeNull();
  });

  it('renders a malformed note id 400 VALIDATION_FAILED error in one role=alert region', async () => {
    const fetchMock = stubFetch(BAD_ID, () =>
      jsonResponse(400, errorEnvelope('VALIDATION_FAILED')),
    );
    const { container } = render(<NoteShare noteId={BAD_ID} />);

    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert.textContent).toContain('VALIDATION_FAILED');
    expect(container.querySelector('article')).toBeNull();
    expect(firstGetCall(fetchMock).url).toBe(`${API_BASE}/api/v1/notes/${BAD_ID}`);
  });

  it('renders the generic alert on a network failure and never crashes', async () => {
    stubFetch(NOTE_ID, () => Promise.reject(new Error('offline')));
    const { container } = render(<NoteShare noteId={NOTE_ID} />);

    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert.textContent).toBe(GENERIC_NOTE_ERROR);
    expect(container.querySelector('article')).toBeNull();
  });

  it('rejects a 200 body that fails NoteViewSchema with the generic alert and shows no note', async () => {
    stubFetch(NOTE_ID, () => jsonResponse(200, { id: NOTE_ID }));
    const { container } = render(<NoteShare noteId={NOTE_ID} />);

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toBe(GENERIC_NOTE_ERROR);
    expect(container.querySelector('article')).toBeNull();
    expect(container.querySelector('pre')).toBeNull();
  });
});

function sourceOf(path: string): string {
  const source = readFileSync(join(process.cwd(), path), 'utf8');
  expect(source.length, `${path} read as empty`).toBeGreaterThan(0);
  return source;
}

describe('shared note source', () => {
  it('keeps the share route a thin server page and fetches only inside useEffect in the client component', () => {
    const page = sourceOf('src/app/notes/[noteId]/page.tsx');
    const share = sourceOf('src/features/learner/note-share.tsx');

    expect(page).not.toContain("'use client'");
    expect(page).toContain("from '@/features/learner/note-share'");
    expect(page).toContain('<NoteShare noteId={noteId} />');
    expect(page).toContain('await params');
    expect(page).toContain('params: Promise<{ noteId: string }>');
    expect(page).toContain('Suspense');
    expect(page).not.toMatch(/\bfetch\s*\(/);
    expect(page).not.toContain('/api/');
    expect(page).not.toContain('process.env');
    expect(page).not.toMatch(/\buseState\b/);
    expect(page).not.toMatch(/\buseEffect\b/);

    expect(share.startsWith("'use client';")).toBe(true);
    expect(share).toContain('useEffect');
    expect(share).toContain('getNote(noteId)');
    expect(share).not.toMatch(/\bfetch\s*\(/);
    expect(share).not.toContain('dangerouslySetInnerHTML');
    expect(share).not.toContain('innerHTML');
    expect(share).not.toContain('Generate notes');
    expect(share).not.toMatch(/<button\b/);
    expect(share.indexOf('useEffect')).toBeLessThan(share.indexOf('getNote('));
  });

  it('records the note id as a bearer capability with no session check or access control', () => {
    const share = sourceOf('src/features/learner/note-share.tsx');
    expect(share).toContain('P4-notes-capability');
    expect(share).toMatch(/bearer capability/i);
    expect(share).toMatch(/no session\s+check/i);
    expect(share).toMatch(/no access\s+control/i);
  });
});

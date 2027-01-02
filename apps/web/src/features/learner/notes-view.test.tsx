import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiErrorSchema, NoteViewSchema, type NoteView } from '@sce/contracts';
import { NotesView } from './notes-view';
import { API_BASE, GENERIC_NOTE_ERROR } from './learner-api';

// The notes view (docs/TECHNICAL_DESIGN.md §14, §19, T54B). jsdom proves the
// single labelled Generate notes button, the exact POST URL/method/body, that
// every rendered payload field is React text, the http/https-only source anchor
// rule, the byte-equal pre, the server error codes and generic fallback, the
// share link, and that a second press appends without mutating the first note.
// fetch is stubbed; nothing here touches the network.

const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const NOTE_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const NOTE_ID_TWO = '1f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f72';
const LESSON_ID = '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f73';
const PACKET_ID = '3f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f74';
const GENERATED_AT = '2026-12-18T10:00:00.000Z';
const CREATED_AT = '2026-12-18T10:00:01.000Z';
const TITLE = 'Why Earth has seasons';
const SECOND_TITLE = 'Second note title';
const TOPIC = 'Earth seasons';
const SECTION_HEADING = 'Tilt and light';
const CLAIM_IDS = ['claim.tilt', 'claim.sun'];
const MARKDOWN = '# Why Earth has seasons\n\nEarth’s tilt changes the noon Sun.\n';
const HOSTILE_MARKDOWN =
  '<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[link](javascript:alert(1))';
const HTTP_URL = 'http://example.org/seasons';
const HTTPS_URL = 'https://example.org/seasons-secure';
const JS_URL = 'javascript:alert(1)';
const DATA_URL = 'data:text/html,<script>alert(1)</script>';
const FTP_URL = 'ftp://example.org/archive';
const SOURCE_TITLES = {
  http: 'Season source',
  https: 'Secure source',
  js: 'Script source',
  data: 'Data source',
  ftp: 'Archive source',
} as const;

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

interface FixtureOptions {
  readonly id?: string;
  readonly title?: string;
  readonly renderedMarkdown?: string;
}

function noteFixture(options: FixtureOptions = {}): NoteView {
  return NoteViewSchema.parse({
    id: options.id ?? NOTE_ID,
    lessonId: LESSON_ID,
    payload: {
      schemaVersion: 1,
      lessonId: LESSON_ID,
      lessonVersion: 1,
      evidencePacketId: PACKET_ID,
      generatedAt: GENERATED_AT,
      title: options.title ?? TITLE,
      topic: TOPIC,
      sections: [{ heading: SECTION_HEADING, claimIds: CLAIM_IDS }],
      claims: [
        { claimId: 'claim.tilt', text: 'Earth’s axis is tilted.' },
        { claimId: 'claim.sun', text: 'The noon Sun changes height.' },
      ],
      sources: [
        {
          id: 'source.http',
          url: HTTP_URL,
          title: SOURCE_TITLES.http,
          publisher: 'Example Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'The tilt changes the angle.',
          licence: 'CC BY 4.0',
        },
        {
          id: 'source.https',
          url: HTTPS_URL,
          title: SOURCE_TITLES.https,
          publisher: 'Secure Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'The secure source agrees.',
        },
        {
          id: 'source.js',
          url: JS_URL,
          title: SOURCE_TITLES.js,
          publisher: 'Script Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'Not a link.',
        },
        {
          id: 'source.data',
          url: DATA_URL,
          title: SOURCE_TITLES.data,
          publisher: 'Data Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'Not a link either.',
        },
        {
          id: 'source.ftp',
          url: FTP_URL,
          title: SOURCE_TITLES.ftp,
          publisher: 'Archive Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'FTP is not http.',
        },
      ],
    },
    renderedMarkdown: options.renderedMarkdown ?? MARKDOWN,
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

function notesUrl(): string {
  return `${API_BASE}/api/v1/sessions/${SESSION_ID}/notes`;
}

function stubFetch(handler?: ResponseFactory) {
  const fetchMock = vi.fn<FetchMock>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === notesUrl() && init?.method === 'POST') {
      if (handler === undefined) {
        throw new Error('test stub received an unexpected notes POST');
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
  readonly url: string;
  readonly init: RequestInit | undefined;
} {
  const [call] = postCalls(fetchMock);
  if (call === undefined) {
    throw new Error('no POST to the notes endpoint was captured');
  }
  const [input, init] = call;
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return { url, init };
}

function clickGenerate(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Generate notes' }));
}

function sourceItem(container: HTMLElement, title: string): HTMLElement {
  const list = within(container).getByRole('list', { name: 'Sources' });
  const item = within(list)
    .getAllByRole('listitem')
    .find((candidate) => candidate.textContent?.includes(title) === true);
  if (item === undefined) {
    throw new Error(`no source item for ${title}`);
  }
  return item;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('notes view', () => {
  it('renders the Notes heading, one Generate notes button and no note or share link with zero fetches on mount', () => {
    const fetchMock = stubFetch();
    render(<NotesView sessionId={SESSION_ID} />);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    const button = screen.getByRole('button', { name: 'Generate notes' });
    expect(button).toHaveAttribute('type', 'button');
    expect(screen.getByRole('region', { name: 'Notes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Notes' })).toBeInTheDocument();
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('posts to the exact notes URL with POST and an empty object body, then renders every structured field as text', async () => {
    const fetchMock = stubFetch(() => jsonResponse(201, noteFixture()));
    const { container } = render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    const article = await screen.findByRole('article', { name: `Note ${NOTE_ID}` });

    const { url, init } = firstPostCall(fetchMock);
    expect(url).toBe(`${API_BASE}/api/v1/sessions/${SESSION_ID}/notes`);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe('{}');

    const text = article.textContent ?? '';
    expect(text).toContain(TITLE);
    expect(text).toContain(TOPIC);
    expect(text).toContain(GENERATED_AT);
    expect(text).toContain(SECTION_HEADING);
    for (const claimId of CLAIM_IDS) {
      expect(text).toContain(claimId);
    }
    expect(text).toContain('Earth’s axis is tilted.');
    expect(text).toContain('The noon Sun changes height.');
    expect(text).toContain(SOURCE_TITLES.http);
    expect(text).toContain('Example Press');
    expect(text).toContain('Licence: CC BY 4.0');
    expect(text).toContain(SOURCE_TITLES.js);
    expect(text).toContain('Script Press');
    expect(screen.getByRole('heading', { level: 3, name: TITLE })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 4, name: SECTION_HEADING })).toBeInTheDocument();
    expect(article.querySelectorAll('script')).toHaveLength(0);
    expect(container.querySelectorAll('pre')).toHaveLength(1);
  });

  it('renders the share link with the literal /notes/<id> href once a note is rendered', async () => {
    stubFetch(() => jsonResponse(201, noteFixture()));
    const { container } = render(<NotesView sessionId={SESSION_ID} />);

    expect(container.querySelector(`a[href="/notes/${NOTE_ID}"]`)).toBeNull();
    clickGenerate();
    await screen.findByRole('article', { name: `Note ${NOTE_ID}` });

    const link = container.querySelector(`a[href="/notes/${NOTE_ID}"]`);
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe(`/notes/${NOTE_ID}`);
  });

  it('renders http and https sources as anchors with rel noopener noreferrer', async () => {
    stubFetch(() => jsonResponse(201, noteFixture()));
    const { container } = render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    await screen.findByRole('article', { name: `Note ${NOTE_ID}` });

    const cases = [
      [SOURCE_TITLES.http, HTTP_URL],
      [SOURCE_TITLES.https, HTTPS_URL],
    ] as const;
    for (const [title, url] of cases) {
      const item = sourceItem(container, title);
      const anchors = item.querySelectorAll('a');
      expect(anchors).toHaveLength(1);
      const anchor = anchors[0];
      expect(anchor?.getAttribute('href')).toBe(url);
      expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
      expect(anchor?.textContent).toBe(url);
    }
  });

  it('renders javascript:, data: and ftp: sources as plain text with no anchor at all', async () => {
    stubFetch(() => jsonResponse(201, noteFixture()));
    const { container } = render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    await screen.findByRole('article', { name: `Note ${NOTE_ID}` });

    const cases = [
      [SOURCE_TITLES.js, JS_URL],
      [SOURCE_TITLES.data, DATA_URL],
      [SOURCE_TITLES.ftp, FTP_URL],
    ] as const;
    for (const [title, url] of cases) {
      const item = sourceItem(container, title);
      expect(item.textContent).toContain(url);
      expect(item.querySelectorAll('a')).toHaveLength(0);
      expect(item.querySelector('a')).toBeNull();
    }
    const sources = within(container).getByRole('list', { name: 'Sources' });
    expect(sources.querySelectorAll('a')).toHaveLength(2);
  });

  it('keeps the stored renderedMarkdown byte-equal inside one pre and builds no element from it', async () => {
    stubFetch(() => jsonResponse(201, noteFixture({ renderedMarkdown: HOSTILE_MARKDOWN })));
    const { container } = render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    await screen.findByRole('article', { name: `Note ${NOTE_ID}` });

    const pres = container.querySelectorAll('pre');
    expect(pres).toHaveLength(1);
    const pre = pres[0];
    expect(pre?.textContent).toBe(HOSTILE_MARKDOWN);
    expect(pre?.children.length).toBe(0);
    expect(pre?.querySelector('script')).toBeNull();
    expect(pre?.querySelector('a')).toBeNull();
    expect(pre?.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('script')).toHaveLength(0);
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(pre?.querySelectorAll('*')).toHaveLength(0);
  });

  it.each([
    ['VALIDATION_FAILED', 400],
    ['SESSION_NOT_FOUND', 404],
    ['LESSON_NOT_READY', 404],
    ['NOTE_INVALID', 502],
    ['NOTE_CITATION_UNRESOLVED', 422],
  ])('renders the %s server error code in one role=alert region', async (code, status) => {
    const fetchMock = stubFetch(() => jsonResponse(status, errorEnvelope(code)));
    render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert.textContent).toContain(code);
    expect(screen.queryByRole('article')).toBeNull();
    expect(postCalls(fetchMock)).toHaveLength(1);
  });

  it('renders a generic alert for an unparseable error body and keeps Generate usable', async () => {
    let requests = 0;
    const fetchMock = stubFetch(() => {
      requests += 1;
      return requests === 1 ? unreadableResponse(502) : jsonResponse(201, noteFixture());
    });
    render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(GENERIC_NOTE_ERROR);
    expect(alert.textContent).not.toContain('NOTE');
    expect(screen.queryByRole('article')).toBeNull();
    const button = screen.getByRole('button', { name: 'Generate notes' });
    expect(button).not.toBeDisabled();

    fireEvent.click(button);
    await screen.findByRole('article', { name: `Note ${NOTE_ID}` });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(postCalls(fetchMock)).toHaveLength(2);
  });

  it('renders the generic alert on a network failure and keeps Generate usable', async () => {
    let requests = 0;
    const fetchMock = stubFetch(() => {
      requests += 1;
      if (requests === 1) {
        return Promise.reject(new Error('offline'));
      }
      return jsonResponse(201, noteFixture());
    });
    render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(GENERIC_NOTE_ERROR);
    expect(screen.queryByRole('article')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Generate notes' }));
    await screen.findByRole('article', { name: `Note ${NOTE_ID}` });
    expect(postCalls(fetchMock)).toHaveLength(2);
  });

  it('rejects a 201 body that fails NoteViewSchema with the generic message and renders no note', async () => {
    stubFetch(() => jsonResponse(201, { id: 'not-a-uuid', lessonId: LESSON_ID }));
    render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(GENERIC_NOTE_ERROR);
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('makes two POSTs when pressed twice and keeps the first note intact beside the second', async () => {
    const notes = [noteFixture(), noteFixture({ id: NOTE_ID_TWO, title: SECOND_TITLE })];
    let index = 0;
    const fetchMock = stubFetch(() => {
      const next = notes[index];
      if (next === undefined) {
        throw new Error('unexpected third notes request');
      }
      index += 1;
      return jsonResponse(201, next);
    });
    const { container } = render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    const first = await screen.findByRole('article', { name: `Note ${NOTE_ID}` });
    const firstText = first.textContent;

    clickGenerate();
    await screen.findByRole('article', { name: `Note ${NOTE_ID_TWO}` });

    expect(postCalls(fetchMock)).toHaveLength(2);
    const articles = container.querySelectorAll('article');
    expect(articles).toHaveLength(2);
    expect(articles[0]?.getAttribute('aria-label')).toBe(`Note ${NOTE_ID}`);
    expect(articles[1]?.getAttribute('aria-label')).toBe(`Note ${NOTE_ID_TWO}`);

    const firstAfter = screen.getByRole('article', { name: `Note ${NOTE_ID}` });
    expect(firstAfter.textContent).toBe(firstText);
    expect(firstAfter.textContent).toContain(TITLE);
    expect(firstAfter.textContent).not.toContain(SECOND_TITLE);
    expect(screen.getByRole('article', { name: `Note ${NOTE_ID_TWO}` }).textContent).toContain(
      SECOND_TITLE,
    );
    expect(container.querySelector(`a[href="/notes/${NOTE_ID}"]`)).not.toBeNull();
    expect(container.querySelector(`a[href="/notes/${NOTE_ID_TWO}"]`)).not.toBeNull();
  });

  it('keeps heading levels contiguous: h2 Notes, h3 note title, h4 section heading', async () => {
    stubFetch(() => jsonResponse(201, noteFixture()));
    const { container } = render(<NotesView sessionId={SESSION_ID} />);

    clickGenerate();
    await screen.findByRole('article', { name: `Note ${NOTE_ID}` });

    const levels = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((heading) =>
      Number(heading.tagName.slice(1)),
    );
    expect(levels).toEqual([2, 3, 4]);
  });
});

const T54B_FILES = [
  'src/features/learner/notes-view.tsx',
  'src/features/learner/note-share.tsx',
  'src/app/notes/[noteId]/page.tsx',
  'src/app/sessions/[sessionId]/page.tsx',
] as const;

function sourceOf(path: string): string {
  const source = readFileSync(join(process.cwd(), path), 'utf8');
  expect(source.length, `${path} read as empty`).toBeGreaterThan(0);
  return source;
}

function hasRawHtml(source: string): boolean {
  return source.includes('dangerouslySetInnerHTML') || source.includes('innerHTML');
}

describe('notes view source', () => {
  it('ships no dangerouslySetInnerHTML or innerHTML in the notes view, share view or either route', () => {
    expect(hasRawHtml('dangerouslySetInnerHTML')).toBe(true);
    expect(hasRawHtml('element.innerHTML')).toBe(true);
    for (const path of T54B_FILES) {
      expect(hasRawHtml(sourceOf(path)), path).toBe(false);
    }
  });

  it('mounts the client NotesView beside AskPanel inside the wrapper the thin session page mounts', () => {
    const page = sourceOf('src/app/sessions/[sessionId]/page.tsx');
    const wrapper = sourceOf('src/features/learner/session-wrapper.tsx');
    const view = sourceOf('src/features/learner/notes-view.tsx');

    expect(view.startsWith("'use client';")).toBe(true);
    expect(page).not.toContain("'use client'");
    expect(page).not.toMatch(/\bfetch\s*\(/);
    expect(page).not.toContain('process.env');
    expect(page).toContain("from '@/features/learner/session-wrapper'");
    expect(page).toContain('<SessionWrapper');
    expect(wrapper).toContain("from './notes-view'");
    expect(wrapper).toContain('<AskPanel');
    expect(wrapper).toContain('<NotesView sessionId={sessionId} />');
    expect(wrapper.indexOf('<AskPanel')).toBeLessThan(wrapper.indexOf('<NotesView'));
  });

  it('reuses one fetch exchange, one error parser and the contracts in learner-api', () => {
    const api = sourceOf('src/features/learner/learner-api.ts');
    const fetchCalls = api.split('\n').filter((line) => /\bfetch\s*\(/.test(line));
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls.some((line) => line.includes('fetch(url, init)'))).toBe(true);
    expect(fetchCalls.some((line) => line.includes('/api/v1/teachers'))).toBe(true);
    expect(api.match(/ApiErrorSchema\.safeParse/g) ?? []).toHaveLength(1);
    expect(api).toContain('`${API_BASE}/api/v1/sessions/${sessionId}/notes`');
    expect(api).toContain('`${API_BASE}/api/v1/notes/${noteId}`');
    expect(api).toContain('NoteViewSchema');
    expect(api).toContain('export async function generateNotes');
    expect(api).toContain('export async function getNote');
  });
});

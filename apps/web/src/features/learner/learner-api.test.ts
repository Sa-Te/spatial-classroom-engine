import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  ApiErrorSchema,
  LessonViewSchema,
  SessionViewSchema,
  type LessonView,
} from '@sce/contracts';
import { API_BASE, GENERIC_LESSON_ERROR, getLesson } from './learner-api';
import * as learnerApi from './learner-api';

// The stored lesson read (docs/TECHNICAL_DESIGN.md §14, T80). fetch is stubbed:
// nothing here touches the network. The fixture is parsed by the real contract,
// so the test proves the same schema learner-api uses accepts a 200 body.

const SESSION_ID = '1f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const LESSON_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const READY_AT = '2027-01-01T00:00:00.000Z';

type FetchMock = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ResponseFactory = () => Response | Promise<Response>;

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function errorEnvelope(code: string) {
  return ApiErrorSchema.parse({
    error: {
      code,
      message: 'The lesson read was refused by the server.',
      requestId: 'req-fixture-1',
      retryable: false,
    },
  });
}

function lessonBody() {
  return {
    id: LESSON_ID,
    sessionId: SESSION_ID,
    version: 1,
    readyAt: READY_AT,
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
      {
        id: '00000000-0000-4000-8000-000000000000',
        index: 0,
        idea: 'The Sun lights the Earth',
        sceneSpec: {
          schemaVersion: 1,
          sceneId: 'scene-sun',
          anchors: ['earth.patch'],
          objects: [],
          lights: [],
          manipulables: [],
        },
        cueSheet: {
          schemaVersion: 1,
          sceneId: 'scene-sun',
          utterances: [{ id: 'scene-sun:u1', text: 'The sun burns', voiceId: 'voice-teacher' }],
          cues: [],
        },
        utterances: [
          {
            utteranceId: 'scene-sun:u1',
            text: 'The sun burns',
            startMs: 0,
            durationMs: 1_200,
            wordTimings: [
              { word: 'The', startMs: 0, endMs: 300 },
              { word: 'sun', startMs: 300, endMs: 800 },
              { word: 'burns', startMs: 800, endMs: 1_200 },
            ],
          },
        ],
      },
    ],
  };
}

function lessonFixture(): LessonView {
  return LessonViewSchema.parse(lessonBody());
}

function stubFetch(handler: ResponseFactory): Mock<FetchMock> {
  const fetchMock = vi.fn<FetchMock>(async () => handler());
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getLesson — the stored lesson read', () => {
  it('GETs the lesson URL with no-store caching and parses the 200 with LessonViewSchema', async () => {
    const expected = lessonFixture();
    const fetchMock = stubFetch(() => jsonResponse(200, lessonBody()));

    const outcome = await getLesson(SESSION_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [call] = fetchMock.mock.calls;
    if (call === undefined) throw new Error('getLesson sent no request');
    expect(call[0]).toBe(`${API_BASE}/api/v1/sessions/${SESSION_ID}/lesson`);
    expect(call[1]?.method).toBe('GET');
    expect(call[1]?.cache).toBe('no-store');
    expect(call[1]?.body).toBeUndefined();

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.message}`);
    expect(outcome.lesson).toEqual(expected);
  });

  it.each([
    ['LESSON_NOT_READY', 404],
    ['SESSION_NOT_FOUND', 404],
    ['VALIDATION_FAILED', 400],
  ])('preserves the server code %s from the error envelope', async (code, status) => {
    stubFetch(() => jsonResponse(status, errorEnvelope(code)));

    const outcome = await getLesson(SESSION_ID);

    expect(outcome).toEqual({
      ok: false,
      code,
      message: 'The lesson read was refused by the server.',
    });
  });

  it('returns the generic message when the error envelope is unparseable', async () => {
    for (const body of [
      { error: { code: 'LESSON_NOT_READY', message: 'missing requestId and retryable' } },
      { code: 'LESSON_NOT_READY', message: 'flat, not the envelope' },
      null,
      'not json at all',
    ]) {
      const fetchMock = stubFetch(() => jsonResponse(404, body));

      const outcome = await getLesson(SESSION_ID);

      expect(outcome).toEqual({ ok: false, code: null, message: GENERIC_LESSON_ERROR });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.unstubAllGlobals();
    }
  });

  it('returns the generic message when a 200 body fails LessonViewSchema', async () => {
    for (const body of [
      {},
      { ...lessonBody(), version: 0 },
      { ...lessonBody(), scenes: 'not an array' },
      { ...lessonBody(), plan: {} },
    ]) {
      stubFetch(() => jsonResponse(200, body));

      const outcome = await getLesson(SESSION_ID);

      expect(outcome).toEqual({ ok: false, code: null, message: GENERIC_LESSON_ERROR });
      vi.unstubAllGlobals();
    }
  });

  it('returns the generic message on a network failure', async () => {
    stubFetch(() => Promise.reject(new Error('network down')));

    const outcome = await getLesson(SESSION_ID);

    expect(outcome).toEqual({ ok: false, code: null, message: GENERIC_LESSON_ERROR });
  });

  it('returns the generic message when the response body is not readable JSON', async () => {
    const fetchMock = vi.fn<FetchMock>(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('Unexpected token in JSON');
          },
        }) as unknown as Response,
    );
    vi.stubGlobal('fetch', fetchMock);

    const outcome = await getLesson(SESSION_ID);

    expect(outcome).toEqual({ ok: false, code: null, message: GENERIC_LESSON_ERROR });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ships a usable generic message that names the lesson operation', () => {
    expect(GENERIC_LESSON_ERROR.length).toBeGreaterThan(0);
    expect(GENERIC_LESSON_ERROR).toMatch(/lesson/i);
    expect(GENERIC_LESSON_ERROR).toMatch(/\.$/);
    expect(GENERIC_LESSON_ERROR).not.toMatch(/undefined|\[object/i);
  });
});

const BUILD_CREATED_AT = '2027-01-01T00:00:00.000Z';

function sessionViewBody() {
  return {
    id: SESSION_ID,
    topic: 'Why does Earth have seasons?',
    audience: {
      ageBand: '16+',
      readingLevel: 'intro',
      priorKnowledge: 'none',
      pace: 'standard',
    },
    state: 'queued',
    createdAt: BUILD_CREATED_AT,
    expiresAt: null,
  };
}

describe('startBuild — the build trigger', () => {
  it('exports startBuild as a function', () => {
    expect(typeof learnerApi.startBuild).toBe('function');
  });

  it('POSTs the build URL with an empty JSON body and parses the 202 SessionView', async () => {
    const expected = SessionViewSchema.parse(sessionViewBody());
    const fetchMock = stubFetch(() => jsonResponse(202, sessionViewBody()));

    const outcome = await learnerApi.startBuild(SESSION_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [call] = fetchMock.mock.calls;
    if (call === undefined) throw new Error('startBuild sent no request');
    expect(call[0]).toBe(`${API_BASE}/api/v1/sessions/${SESSION_ID}/build`);
    expect(call[1]?.method).toBe('POST');
    expect(call[1]?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(call[1]?.body).toBe('{}');
    expect(outcome).toEqual({ ok: true, kind: 'started', session: expected });
  });

  it('returns the attach signal for 409 BUILD_ALREADY_RUNNING', async () => {
    stubFetch(() => jsonResponse(409, errorEnvelope('BUILD_ALREADY_RUNNING')));

    const outcome = await learnerApi.startBuild(SESSION_ID);

    expect(outcome).toEqual({
      ok: true,
      kind: 'attach',
      code: 'BUILD_ALREADY_RUNNING',
      message: 'The lesson read was refused by the server.',
    });
  });

  it.each([
    ['VALIDATION_FAILED', 400],
    ['SESSION_NOT_FOUND', 404],
  ] as const)('returns ok:false with the server code and message for %s', async (code, status) => {
    stubFetch(() => jsonResponse(status, errorEnvelope(code)));

    const outcome = await learnerApi.startBuild(SESSION_ID);

    expect(outcome).toEqual({
      ok: false,
      code,
      message: 'The lesson read was refused by the server.',
    });
  });

  it('keeps a 409 with another code as its server code and returns the generic failure for an unparseable envelope', async () => {
    stubFetch(() => jsonResponse(409, errorEnvelope('SESSION_NOT_FOUND')));
    expect(await learnerApi.startBuild(SESSION_ID)).toEqual({
      ok: false,
      code: 'SESSION_NOT_FOUND',
      message: 'The lesson read was refused by the server.',
    });
    vi.unstubAllGlobals();

    for (const body of [{ error: { code: 'BUILD_ALREADY_RUNNING' } }, null, 'not json']) {
      stubFetch(() => jsonResponse(409, body));
      expect(await learnerApi.startBuild(SESSION_ID)).toEqual({
        ok: false,
        code: null,
        message: learnerApi.GENERIC_BUILD_ERROR,
      });
      vi.unstubAllGlobals();
    }
  });

  it('returns the generic failure when the 202 body fails SessionViewSchema', async () => {
    for (const body of [
      {},
      { ...sessionViewBody(), id: 'not-a-uuid' },
      { ...sessionViewBody(), state: '' },
    ]) {
      stubFetch(() => jsonResponse(202, body));

      const outcome = await learnerApi.startBuild(SESSION_ID);

      expect(outcome).toEqual({
        ok: false,
        code: null,
        message: learnerApi.GENERIC_BUILD_ERROR,
      });
      vi.unstubAllGlobals();
    }
  });

  it('returns the generic failure on a non-202 success and on a network failure', async () => {
    stubFetch(() => jsonResponse(200, sessionViewBody()));
    expect(await learnerApi.startBuild(SESSION_ID)).toEqual({
      ok: false,
      code: null,
      message: learnerApi.GENERIC_BUILD_ERROR,
    });
    vi.unstubAllGlobals();

    stubFetch(() => Promise.reject(new Error('network down')));
    expect(await learnerApi.startBuild(SESSION_ID)).toEqual({
      ok: false,
      code: null,
      message: learnerApi.GENERIC_BUILD_ERROR,
    });
  });

  it('reuses the one fetch exchange and the one ApiErrorSchema parser in learner-api', () => {
    const source = readSource('src/features/learner/learner-api.ts');
    expect(source.match(/ApiErrorSchema\.safeParse/g) ?? []).toHaveLength(1);
    const fetchCalls = source.split('\n').filter((line) => /\bfetch\s*\(/.test(line));
    expect(fetchCalls).toHaveLength(2);
    expect(source).toContain('`${API_BASE}/api/v1/sessions/${sessionId}/build`');
  });
});

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), 'utf8');
}

import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

// T76 browser accessibility evidence (docs/TECHNICAL_DESIGN.md §19, P6-a11y,
// P6-a11y-zoom, P6-a11y-targets, P6-a11y-nodep, P6-a11y-motion-captions,
// P6-a11y-register, P6-a11y-reflow-finding). No accessibility dependency:
// every check is a Playwright assertion on real layout, keyboard focus and
// computed styles. Contrast is evidence only; no sign-off row is ticked here.
// Viewports: four routes at 1280x720, 375x812 and 640x360 (200% zoom modelled
// as 640x360 CSS px; headless Chromium has no zoom API); the three learner
// routes also at 320x640 (WCAG 1.4.10 reflow). The session and note routes
// copy the page.route stub shapes from session-layout.spec.ts and
// note-layout.spec.ts.

const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const ANSWER_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const NOTE_ID = '1f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f72';
const LESSON_ID = '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f73';
const PACKET_ID = '3f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f74';
const QUESTION = 'Why is the Sun higher in summer?';
const ANSWER_TEXT = 'Earth’s axis tilt changes the Sun’s noon elevation through the year.';
const NOTE_TITLE = 'Why the seasons change';
const SECTION_HEADING = 'Tilt changes the noon Sun';
const GENERATED_AT = '2026-12-18T10:00:00.000Z';
const SOURCE_URL = 'https://example.org/seasons/axis-tilt-and-noon-sun-elevation-through-the-year';
const MARKDOWN = [
  '# Why the seasons change',
  '',
  'Earth’s axis is tilted at about 23.4 degrees.',
  '',
  `Long unbroken line: ${'x'.repeat(140)}`,
].join('\n');
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Last-Event-ID',
  'Access-Control-Allow-Private-Network': 'true',
};

function noteView(): unknown {
  return {
    id: NOTE_ID,
    lessonId: LESSON_ID,
    payload: {
      schemaVersion: 1,
      lessonId: LESSON_ID,
      lessonVersion: 1,
      evidencePacketId: PACKET_ID,
      generatedAt: GENERATED_AT,
      title: NOTE_TITLE,
      topic: 'Why the seasons change',
      sections: [{ heading: SECTION_HEADING, claimIds: ['claim.tilt'] }],
      claims: [{ claimId: 'claim.tilt', text: 'Earth’s axis is tilted.' }],
      sources: [
        {
          id: 'source.https',
          url: SOURCE_URL,
          title: 'Season source',
          publisher: 'Example Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'The tilt changes the angle.',
          licence: 'CC BY 4.0',
        },
      ],
    },
    renderedMarkdown: MARKDOWN,
    renderedFormat: 'markdown',
    createdAt: GENERATED_AT,
  };
}

async function reply(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function lessonScene(index: number, sceneId: string, durationMs: number, text: string): unknown {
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

/** T85: a playable stored lesson so the ready state is the asserted surface. */
function lessonView(): unknown {
  return {
    id: LESSON_ID,
    sessionId: SESSION_ID,
    version: 1,
    readyAt: GENERATED_AT,
    plan: {
      schemaVersion: 1,
      id: 'plan-seasons',
      evidencePacketId: PACKET_ID,
      topic: { id: 'topic-seasons', rawText: 'Why does Earth have seasons?' },
      audience: {
        ageBand: '16+',
        readingLevel: 'intro',
        priorKnowledge: 'none',
        pace: 'standard',
      },
      title: NOTE_TITLE,
      objective: 'The learner can say that Earth’s tilt changes the noon Sun.',
      estimatedMinutes: 6,
      arc: { setup: ['tilt'], confrontation: ['seasons'], resolution: ['evidence'] },
      scenes: [],
    },
    scenes: [
      lessonScene(0, 'scene-one', 1_000, 'Scene one sets the room.'),
      lessonScene(1, 'scene-two', 1_200, 'The axis tilts, so the light spreads.'),
    ],
  };
}

function notStubbed(route: Route): Promise<void> {
  return reply(route, 404, {
    error: {
      code: 'NOT_FOUND',
      message: 'not stubbed by a11y spec',
      requestId: 'req-t76',
      retryable: false,
    },
  });
}

/** Stubs every /api/v1 call the session page can make; shape from session-layout.spec.ts. */
async function stubSessionApi(
  page: Page,
): Promise<{ questions: number; notes: number; lesson: number; other: number }> {
  const counts = { questions: 0, notes: 0, lesson: 0, other: 0 };
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    // T82: the build panel probes getLesson on mount; T85 moves that probe into the
    // session wrapper and this spec answers 200 with a fixture lesson so the
    // ready state's player and panels are the asserted surface.
    if (method === 'GET' && pathname === `/api/v1/sessions/${SESSION_ID}/lesson`) {
      counts.lesson += 1;
      await reply(route, 200, lessonView());
      return;
    }
    if (method === 'POST' && pathname === `/api/v1/sessions/${SESSION_ID}/questions`) {
      counts.questions += 1;
      await reply(route, 200, {
        id: ANSWER_ID,
        answer: ANSWER_TEXT,
        groundedClaimIds: ['claim.tilt', 'claim.sun'],
        resume: { atMs: 3100 },
      });
      return;
    }
    if (method === 'POST' && pathname === `/api/v1/sessions/${SESSION_ID}/notes`) {
      counts.notes += 1;
      await reply(route, 200, noteView());
      return;
    }
    counts.other += 1;
    await notStubbed(route);
  });
  return counts;
}

/** Stubs every /api/v1 call the share page can make; shape from note-layout.spec.ts. */
async function stubNoteApi(page: Page): Promise<{ notes: number; other: number }> {
  const counts = { notes: 0, other: 0 };
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    if (method === 'GET' && pathname === `/api/v1/notes/${NOTE_ID}`) {
      counts.notes += 1;
      await reply(route, 200, noteView());
      return;
    }
    counts.other += 1;
    await notStubbed(route);
  });
  return counts;
}

type RouteKey = 'start' | 'session' | 'notes' | 'player';
const ALL_ROUTES: readonly RouteKey[] = ['start', 'session', 'notes', 'player'];
const LEARNER_ROUTES: readonly RouteKey[] = ['start', 'session', 'notes'];

/** Opens a route with content rendered: one question and one note on the session route. */
async function openRoute(page: Page, route: RouteKey, fillQuestion = false): Promise<void> {
  if (route === 'start') {
    await page.goto('/start');
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('form', { name: 'Learner entry' })).toBeVisible();
    return;
  }
  if (route === 'session') {
    const counts = await stubSessionApi(page);
    await page.goto(`/sessions/${SESSION_ID}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('region', { name: 'Lesson player' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Question' }).fill(QUESTION);
    await page.getByRole('button', { name: 'Ask' }).click();
    const entry = page.getByRole('list', { name: 'Transcript' }).getByRole('listitem').first();
    await expect(entry, 'transcript entry rendered').toBeVisible();
    await expect(entry).toContainText(QUESTION);
    await page.getByRole('button', { name: 'Generate notes' }).click();
    const note = page.getByRole('article', { name: `Note ${NOTE_ID}` });
    await expect(note, 'note document rendered').toBeVisible();
    await expect(note.getByRole('heading', { level: 3, name: NOTE_TITLE })).toBeVisible();
    expect(counts, 'one stubbed lesson probe, question and note, no other call').toEqual({
      questions: 1,
      notes: 1,
      lesson: 1,
      other: 0,
    });
    if (fillQuestion) {
      await page.getByRole('textbox', { name: 'Question' }).fill('Follow-up question');
    }
    await page.unroute('**/api/v1/**');
    return;
  }
  if (route === 'notes') {
    const counts = await stubNoteApi(page);
    await page.goto(`/notes/${NOTE_ID}`);
    await page.waitForLoadState('networkidle');
    const note = page.getByRole('article', { name: `Note ${NOTE_ID}` });
    await expect(note, 'note document rendered').toBeVisible();
    await expect(note.getByRole('heading', { level: 3, name: NOTE_TITLE })).toBeVisible();
    expect(counts, 'one stubbed note GET, no other call').toEqual({ notes: 1, other: 0 });
    await page.unroute('**/api/v1/**');
    return;
  }
  await page.goto('/player?at=1000');
  await page.waitForFunction(() => window.__scePlayer !== undefined, undefined, {
    timeout: 15_000,
  });
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
}

type ControlRole = 'button' | 'checkbox' | 'combobox' | 'link' | 'slider' | 'textbox';
type ControlExpectation = { readonly role: ControlRole; readonly name: string };

const EXPECTED_CONTROLS: Record<RouteKey, readonly ControlExpectation[]> = {
  start: [
    { role: 'textbox', name: 'Topic' },
    { role: 'combobox', name: 'Reading level' },
    { role: 'combobox', name: 'Prior knowledge' },
    { role: 'combobox', name: 'Pace' },
    { role: 'combobox', name: 'Teacher (optional)' },
    { role: 'checkbox', name: 'I confirm I am 16 or older.' },
    { role: 'button', name: 'Start session' },
  ],
  session: [
    // T85: ready mounts the stored player before the ask, notes and moderation
    // panels; BuildPanel is unmounted in the ready state.
    { role: 'button', name: 'Resume' },
    { role: 'button', name: 'Restart' },
    { role: 'textbox', name: 'Question' },
    { role: 'button', name: 'Ask' },
    { role: 'link', name: 'Resume lesson at 3100 ms' },
    { role: 'button', name: 'Generate notes' },
    { role: 'link', name: SOURCE_URL },
    { role: 'link', name: 'Share this note' },
    { role: 'textbox', name: 'Report text' },
    { role: 'button', name: 'Report' },
    { role: 'button', name: 'Pause lesson' },
    { role: 'button', name: 'Resume lesson' },
  ],
  notes: [{ role: 'link', name: SOURCE_URL }],
  player: [
    { role: 'button', name: 'Resume' },
    { role: 'button', name: 'Restart' },
    { role: 'slider', name: 'sunElevationDeg (deg)' },
  ],
};

async function activeStop(page: Page): Promise<{ tag: string; isControl: boolean }> {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      return { tag: 'NONE', isControl: false };
    }
    return {
      tag: active.tagName,
      isControl: active.matches('a[href], button, input:not([type="hidden"]), select, textarea'),
    };
  });
}

function locatorFor(page: Page, control: ControlExpectation): Locator {
  return page.getByRole(control.role, { name: control.name, exact: true });
}

type FocusStop = ControlExpectation & {
  outlineStyle: string;
  outlineWidthPx: number;
  boxShadow: string;
};

/**
 * Real keyboard traversal: from document body, Tab reaches every expected
 * control in order by accessible name, Shift+Tab reverses it, and Tab past the
 * last control moves focus off it (no trap). A focusable <pre> is Chromium's
 * scrollable text region, not a control; it is skipped, never counted.
 */
async function traverseWithKeyboard(
  page: Page,
  route: RouteKey,
  expected: readonly ControlExpectation[],
): Promise<{ forward: string[]; reverse: string[]; focus: FocusStop[] }> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  expect(
    await page.evaluate(() => document.activeElement === document.body),
    `${route}: starts on body`,
  ).toBe(true);
  const forward: string[] = [];
  const reverse: string[] = [];
  const focus: FocusStop[] = [];
  let index = 0;
  for (let attempt = 0; attempt < 40 && index < expected.length; attempt += 1) {
    await page.keyboard.press('Tab');
    const stop = await activeStop(page);
    if (!stop.isControl) {
      expect(stop.tag, `${route}: non-control Tab stop is the scrollable text region`).toBe('PRE');
      continue;
    }
    const control = expected[index];
    if (control === undefined) {
      throw new Error(`${route}: unexpected extra interactive control`);
    }
    const locator = locatorFor(page, control);
    await expect(
      locator,
      `${route}: Tab stop ${index + 1} is ${control.role} "${control.name}"`,
    ).toBeFocused();
    const style = await locator.evaluate((element) => {
      if (!(element instanceof HTMLElement)) {
        throw new Error('focused element is not an HTMLElement');
      }
      const computed = getComputedStyle(element);
      return {
        outlineStyle: computed.outlineStyle,
        outlineWidthPx: Number.parseFloat(computed.outlineWidth),
        boxShadow: computed.boxShadow,
      };
    });
    focus.push({ ...control, ...style });
    forward.push(`${control.role} "${control.name}"`);
    if (route === 'start' && control.role === 'checkbox') {
      await page.keyboard.press('Space');
      await expect(locator).toBeChecked();
      await expect(locatorFor(page, { role: 'button', name: 'Start session' })).toBeEnabled();
    }
    index += 1;
  }
  expect(index, `${route}: Tab reaches every expected control`).toBe(expected.length);
  const last = expected[expected.length - 1];
  if (last === undefined) {
    throw new Error(`${route}: empty expectation list`);
  }
  const lastLocator = locatorFor(page, last);
  await expect(lastLocator, `${route}: focus on last expected control`).toBeFocused();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.keyboard.press('Tab');
    const stop = await activeStop(page);
    if (attempt === 0) {
      await expect(
        lastLocator,
        `${route}: Tab past last control moves off it (no trap)`,
      ).not.toBeFocused();
    }
    expect(
      stop.isControl,
      `${route}: no extra interactive control after the last expected one`,
    ).toBe(false);
    if (stop.tag === 'BODY') {
      break;
    }
    expect(stop.tag, `${route}: focus leaves through the scrollable region to the body`).toBe(
      'PRE',
    );
  }
  expect((await activeStop(page)).tag, `${route}: body focused before reverse`).toBe('BODY');
  for (let i = expected.length - 1; i >= 0; i -= 1) {
    const control = expected[i];
    if (control === undefined) {
      throw new Error(`${route}: missing reverse expectation`);
    }
    let found = false;
    for (let skip = 0; skip < 4 && !found; skip += 1) {
      await page.keyboard.press('Shift+Tab');
      const stop = await activeStop(page);
      if (!stop.isControl) {
        expect(stop.tag, `${route}: non-control Shift+Tab stop is the scrollable text region`).toBe(
          'PRE',
        );
        continue;
      }
      await expect(
        locatorFor(page, control),
        `${route}: Shift+Tab reverses to ${control.role} "${control.name}"`,
      ).toBeFocused();
      reverse.push(`${control.role} "${control.name}"`);
      found = true;
    }
    expect(found, `${route}: Shift+Tab reaches ${control.role} "${control.name}"`).toBe(true);
  }
  const first = expected[0];
  if (first === undefined) {
    throw new Error(`${route}: empty expectation list`);
  }
  await expect(locatorFor(page, first), `${route}: reverse reaches first control`).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(
    locatorFor(page, first),
    `${route}: Shift+Tab before first leaves it`,
  ).not.toBeFocused();
  expect(
    (await activeStop(page)).isControl,
    `${route}: focus leaves page before first control`,
  ).toBe(false);
  return { forward, reverse, focus };
}

for (const route of ALL_ROUTES) {
  test(`T76 ${route}: Tab order, Shift+Tab reversal, no trap and computed focus visibility`, async ({
    page,
  }) => {
    await openRoute(page, route, route === 'session');
    const expected = EXPECTED_CONTROLS[route];
    const evidence = await traverseWithKeyboard(page, route, expected);
    console.log(
      `[T76 keyboard ${route}] ${JSON.stringify({
        forward: evidence.forward,
        reverse: evidence.reverse,
        focus: evidence.focus.map((s) => [
          s.role,
          s.name,
          s.outlineStyle,
          s.outlineWidthPx,
          s.boxShadow,
        ]),
      })}`,
    );
    expect(evidence.forward).toHaveLength(expected.length);
    expect(evidence.reverse).toEqual([...evidence.forward].reverse());
    for (const stop of evidence.focus) {
      const outline =
        stop.outlineStyle !== 'none' &&
        Number.isFinite(stop.outlineWidthPx) &&
        stop.outlineWidthPx > 0;
      const shadow = stop.boxShadow !== 'none' && stop.boxShadow.trim().length > 0;
      expect(
        outline || shadow,
        `${route} ${stop.role} "${stop.name}" focus: ${stop.outlineStyle} ${stop.outlineWidthPx}px boxShadow=${stop.boxShadow}`,
      ).toBe(true);
    }
  });
}

const VIEWPORT_CASES: ReadonlyArray<{
  label: string;
  width: number;
  height: number;
  routes: readonly RouteKey[];
}> = [
  { label: '1280x720', width: 1280, height: 720, routes: ALL_ROUTES },
  { label: '375x812', width: 375, height: 812, routes: ALL_ROUTES },
  { label: '640x360 (200% zoom)', width: 640, height: 360, routes: ALL_ROUTES },
  {
    // WCAG 1.4.10 Reflow: learner routes only. /player is deliberately excluded
    // because a 3D camera frame requires two-dimensional layout, which 1.4.10
    // exempts; the exclusion is recorded here and in §19.
    label: '320x640 (1.4.10 reflow, learner routes only; /player exempt)',
    width: 320,
    height: 640,
    routes: LEARNER_ROUTES,
  },
];

for (const v of VIEWPORT_CASES) {
  test(`T76 viewport ${v.label}: controls >=24x24 CSS px (44x44 count printed) and scrollWidth <= clientWidth`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: v.width, height: v.height });
    for (const route of v.routes) {
      await openRoute(page, route);
      const controls = await page.evaluate(() => {
        const selector = 'a[href], button, input:not([type="hidden"]), select, textarea';
        return Array.from(document.querySelectorAll(selector))
          .filter((element): element is HTMLElement => element instanceof HTMLElement)
          .map((element) => {
            const rect = element.getBoundingClientRect();
            const labelled =
              element instanceof HTMLInputElement ||
              element instanceof HTMLSelectElement ||
              element instanceof HTMLTextAreaElement
                ? element.labels?.[0]?.textContent?.trim()
                : undefined;
            const name =
              element.getAttribute('aria-label') ?? labelled ?? element.textContent?.trim() ?? '';
            return {
              tag: element.tagName,
              name: name.slice(0, 60),
              widthPx: rect.width,
              heightPx: rect.height,
            };
          });
      });
      const reaching44 = controls.filter((c) => c.widthPx >= 44 && c.heightPx >= 44).length;
      console.log(
        `[T76 targets ${v.label} ${route}] ${JSON.stringify({
          controls: controls.length,
          reaching44,
          minWidthPx: Number(Math.min(...controls.map((c) => c.widthPx)).toFixed(1)),
          minHeightPx: Number(Math.min(...controls.map((c) => c.heightPx)).toFixed(1)),
          controlsDetail: controls.map((c) => [
            c.tag,
            c.name,
            Number(c.widthPx.toFixed(1)),
            Number(c.heightPx.toFixed(1)),
          ]),
        })}`,
      );
      expect(controls.length, `${route} has interactive controls`).toBeGreaterThan(0);
      for (const control of controls) {
        expect(
          control.widthPx,
          `${route} ${control.tag} "${control.name}" width ${control.widthPx}px`,
        ).toBeGreaterThanOrEqual(24);
        expect(
          control.heightPx,
          `${route} ${control.tag} "${control.name}" height ${control.heightPx}px`,
        ).toBeGreaterThanOrEqual(24);
      }
      const overflow = await page.evaluate(() => ({
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        bodyClientWidth: document.body.clientWidth,
      }));
      console.log(
        `[T76 overflow ${v.label} ${route}] ${JSON.stringify({ ...overflow, viewportWidth: v.width })}`,
      );
      expect(
        overflow.docClientWidth,
        `${route} clientWidth matches the ${v.width}px viewport`,
      ).toBe(v.width);
      expect(overflow.docClientWidth, `${route} has a non-zero layout width`).toBeGreaterThan(0);
      expect(
        overflow.docScrollWidth,
        `${route} document scrollWidth ${overflow.docScrollWidth} <= clientWidth ${overflow.docClientWidth}`,
      ).toBeLessThanOrEqual(overflow.docClientWidth);
      expect(
        overflow.bodyScrollWidth,
        `${route} body scrollWidth ${overflow.bodyScrollWidth} <= clientWidth ${overflow.bodyClientWidth}`,
      ).toBeLessThanOrEqual(overflow.bodyClientWidth);
    }
  });
}

// WCAG 1.4.12 Text Spacing. The override is injected by this test only and is
// never shipped: line-height 1.5, paragraph spacing 2x (2em), letter-spacing
// 0.12em and word-spacing 0.16em. Clipping means scrollHeight exceeds the
// client box plus vertical padding.
const TEXT_SPACING_CSS =
  '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }\n' +
  'p { margin-top: 2em !important; margin-bottom: 2em !important; }';

test('T76 learner routes: WCAG 1.4.12 text spacing override clips no text container', async ({
  page,
}) => {
  for (const route of LEARNER_ROUTES) {
    await openRoute(page, route);
    await page.addStyleTag({ content: TEXT_SPACING_CSS });
    const evidence = await page.evaluate(() => {
      const root = document.querySelector('main.learner-shell') ?? document.body;
      const candidates = Array.from(root.querySelectorAll('*')).filter((element) => {
        if (
          !(element instanceof HTMLElement) ||
          ['OPTION', 'SCRIPT', 'STYLE', 'CANVAS', 'SVG'].includes(element.tagName)
        ) {
          return false;
        }
        const hasText = Array.from(element.childNodes).some(
          (child) =>
            child.nodeType === Node.TEXT_NODE && (child.textContent ?? '').trim().length > 0,
        );
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return (
          hasText &&
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          Number.parseFloat(style.opacity) > 0
        );
      });
      let maxOverflowPx = 0;
      let worst = '';
      for (const element of candidates) {
        const style = getComputedStyle(element);
        const paddingPx =
          (Number.parseFloat(style.paddingTop) || 0) +
          (Number.parseFloat(style.paddingBottom) || 0);
        const overflowPx = element.scrollHeight - (element.clientHeight + paddingPx);
        if (overflowPx > maxOverflowPx) {
          maxOverflowPx = overflowPx;
          worst = `${element.tagName} scrollHeight ${element.scrollHeight} clientHeight ${element.clientHeight} padding ${paddingPx}`;
        }
      }
      return { containers: candidates.length, maxOverflowPx, worst };
    });
    console.log(`[T76 spacing ${route}] ${JSON.stringify(evidence)}`);
    expect(evidence.containers, `${route} has text containers`).toBeGreaterThan(0);
    expect(
      evidence.maxOverflowPx,
      `${route} worst text container: ${evidence.worst}`,
    ).toBeLessThanOrEqual(0);
  }
});

// Reduced motion and captions are recorded not-yet-applicable, neither passed:
// no audio element ships and there is no CSS motion to disable.
test('T76 all routes: reduced motion has zero animations and no audio element (recorded not-yet-applicable, not passed)', async ({
  page,
}) => {
  for (const route of ALL_ROUTES) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openRoute(page, route);
    const evidence = await page.evaluate(() => {
      const elements = Array.from(document.querySelectorAll('*'));
      const moving = elements
        .filter((element) => {
          const style = getComputedStyle(element);
          return [...style.transitionDuration.split(','), ...style.animationDuration.split(',')]
            .map((value) => Number.parseFloat(value))
            .some((duration) => Number.isFinite(duration) && duration > 0);
        })
        .map((element) => element.tagName);
      return {
        animations: document.getAnimations().length,
        elementsChecked: elements.length,
        moving,
        audioElements: document.querySelectorAll('audio').length,
      };
    });
    console.log(`[T76 motion ${route}] ${JSON.stringify(evidence)}`);
    expect(evidence.animations, `${route} document.getAnimations() is empty`).toBe(0);
    expect(evidence.moving, `${route} has no element with non-zero CSS motion duration`).toEqual(
      [],
    );
    expect(evidence.audioElements, `${route} contains no audio element`).toBe(0);
  }
});

type VisibleText = {
  text: string;
  display: string;
  visibility: string;
  opacity: string;
  fontSizePx: number;
  widthPx: number;
  heightPx: number;
  ariaHiddenAncestor: boolean;
};

function visibleTextEvidence(locator: Locator): Promise<VisibleText> {
  return locator.evaluate((element) => {
    if (!(element instanceof HTMLElement)) {
      throw new Error('visible text target is not an HTMLElement');
    }
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      text: (element.textContent ?? '').trim(),
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
      fontSizePx: Number.parseFloat(style.fontSize),
      widthPx: rect.width,
      heightPx: rect.height,
      ariaHiddenAncestor: element.closest('[aria-hidden="true"]') !== null,
    };
  });
}

function expectVisibleText(evidence: VisibleText): void {
  expect(evidence.text.length).toBeGreaterThan(0);
  expect(evidence.display).not.toBe('none');
  expect(evidence.visibility).toBe('visible');
  expect(Number.parseFloat(evidence.opacity)).toBeGreaterThan(0);
  expect(evidence.fontSizePx).toBeGreaterThan(0);
  expect(evidence.widthPx).toBeGreaterThan(0);
  expect(evidence.heightPx).toBeGreaterThan(0);
  expect(evidence.ariaHiddenAncestor).toBe(false);
}

test('T76 /player: narration sentence is visible text with non-zero size', async ({ page }) => {
  await openRoute(page, 'player');
  const evidence = await visibleTextEvidence(
    page.locator('section[aria-label="Lesson player"] p').first(),
  );
  console.log(`[T76 visible narration /player] ${JSON.stringify(evidence)}`);
  expectVisibleText(evidence);
});

test('T76 /sessions/[sessionId]: transcript entry is visible text and not aria-hidden', async ({
  page,
}) => {
  await openRoute(page, 'session');
  const entry = page.locator('[aria-label="Transcript"] li').first();
  const evidence = await visibleTextEvidence(entry);
  const own = await entry.getAttribute('aria-hidden');
  console.log(
    `[T76 visible transcript session] ${JSON.stringify({ ...evidence, ownAriaHidden: own })}`,
  );
  expectVisibleText(evidence);
  expect(evidence.text).toContain(QUESTION);
  expect(evidence.text).toContain(ANSWER_TEXT);
  expect(own).not.toBe('true');
});

test('T82 /sessions/[sessionId]: build panel exposes its heading, polite progress status and refused-build alert', async ({
  page,
}) => {
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    if (method === 'GET' && pathname === `/api/v1/sessions/${SESSION_ID}/lesson`) {
      await reply(route, 404, {
        error: {
          code: 'LESSON_NOT_READY',
          message: 'Session has no ready lesson yet.',
          requestId: 'req-t82',
          retryable: false,
        },
      });
      return;
    }
    if (method === 'POST' && pathname === `/api/v1/sessions/${SESSION_ID}/build`) {
      await reply(route, 400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'The build request was refused.',
          requestId: 'req-t82',
          retryable: false,
        },
      });
      return;
    }
    await notStubbed(route);
  });
  await page.goto(`/sessions/${SESSION_ID}`);
  await page.waitForLoadState('networkidle');

  const buildRegion = page.getByRole('region', { name: 'Build' });
  await expect(buildRegion.getByRole('heading', { level: 2, name: 'Build' })).toBeVisible();
  const status = buildRegion.getByRole('status').filter({ hasText: 'Build state: not built.' });
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute('aria-live', 'polite');
  const alert = buildRegion.getByRole('alert');
  await expect(alert).toHaveCount(0);
  const buildButton = buildRegion.getByRole('button', { name: 'Build lesson' });
  await expect(buildButton).toBeEnabled();

  await buildButton.click();
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('VALIDATION_FAILED: The build request was refused.');
  await expect(buildButton).toBeEnabled();
});

test('T85 /sessions/[sessionId]: the not-built state mounts only the Build panel and its Build lesson button', async ({
  page,
}) => {
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    if (method === 'GET' && pathname === `/api/v1/sessions/${SESSION_ID}/lesson`) {
      await reply(route, 404, {
        error: {
          code: 'LESSON_NOT_READY',
          message: 'Session has no ready lesson yet.',
          requestId: 'req-t85',
          retryable: false,
        },
      });
      return;
    }
    await notStubbed(route);
  });
  await page.goto(`/sessions/${SESSION_ID}`);
  await page.waitForLoadState('networkidle');

  await expect(page.getByRole('heading', { level: 2, name: 'Build' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build lesson' })).toBeEnabled();
  await expect(
    page.getByRole('status').filter({ hasText: 'Build state: not built.' }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Lesson player' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Notes' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Moderation controls' })).toHaveCount(0);
});

// Text contrast from resolved computed colour and background. Evidence for the
// human's §19 register only: no threshold is asserted, no row is ticked.
// Disabled controls and reduced-opacity elements are reported separately, with
// group opacity composited over the outside backdrop.
test('T76 all routes: minimum text contrast and disabled/reduced-opacity controls as evidence only', async ({
  page,
}) => {
  for (const route of ALL_ROUTES) {
    await openRoute(page, route);
    const evidence = await page.evaluate(() => {
      type C = [number, number, number, number];
      const parse = (value: string): C | null => {
        const match = /rgba?\(([^)]+)\)/.exec(value);
        if (match === null || match[1] === undefined) {
          return null;
        }
        const parts = match[1]
          .split(/[\s,/]+/)
          .filter(Boolean)
          .map(Number);
        const [r, g, b] = parts;
        if (r === undefined || g === undefined || b === undefined) {
          return null;
        }
        return [r, g, b, parts[3] ?? 1];
      };
      const linear = (value: number) => {
        const channel = value / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (color: C) =>
        0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
      const ratio = (a: C, b: C) => {
        const first = luminance(a);
        const second = luminance(b);
        return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
      };
      const blend = (fg: C, bg: C): C => [
        fg[0] * fg[3] + bg[0] * (1 - fg[3]),
        fg[1] * fg[3] + bg[1] * (1 - fg[3]),
        fg[2] * fg[3] + bg[2] * (1 - fg[3]),
        1,
      ];
      const group = (color: C, opacity: number, backdrop: C): C => [
        color[0] * opacity + backdrop[0] * (1 - opacity),
        color[1] * opacity + backdrop[1] * (1 - opacity),
        color[2] * opacity + backdrop[2] * (1 - opacity),
        1,
      ];
      const backgroundOf = (element: HTMLElement): C => {
        const layers: C[] = [];
        let current: HTMLElement | null = element;
        while (current !== null) {
          const background = parse(getComputedStyle(current).backgroundColor);
          if (background !== null && background[3] > 0) {
            layers.push(background);
          }
          current = current.parentElement;
        }
        return layers.reduceRight((result, layer) => blend(layer, result), [255, 255, 255, 1] as C);
      };
      const opacityOf = (element: HTMLElement): number => {
        let opacity = 1;
        let current: HTMLElement | null = element;
        while (current !== null) {
          const value = Number.parseFloat(getComputedStyle(current).opacity);
          opacity *= Number.isFinite(value) ? value : 1;
          current = current.parentElement;
        }
        return opacity;
      };
      const normal: Array<{ tag: string; text: string; ratio: number; opacity: number }> = [];
      const disabled: typeof normal = [];
      const reducedOpacity: typeof normal = [];
      const seen = new Set<HTMLElement>();
      const record = (element: HTMLElement, text: string): void => {
        if (
          seen.has(element) ||
          ['SCRIPT', 'STYLE', 'OPTION', 'NOSCRIPT'].includes(element.tagName)
        ) {
          return;
        }
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number.parseFloat(style.opacity) === 0 ||
          rect.width === 0 ||
          rect.height === 0
        ) {
          return;
        }
        const foreground = parse(style.color);
        if (foreground === null) {
          return;
        }
        const background = backgroundOf(element);
        const backdrop: C =
          element.parentElement === null ? [255, 255, 255, 1] : backgroundOf(element.parentElement);
        const opacity = opacityOf(element);
        const inside = blend(foreground, background);
        const renderedForeground = opacity < 1 ? group(inside, opacity, backdrop) : inside;
        const renderedBackground = opacity < 1 ? group(background, opacity, backdrop) : background;
        const entry = {
          tag: element.tagName,
          text: text.replace(/\s+/g, ' ').trim().slice(0, 40),
          ratio: Number(ratio(renderedForeground, renderedBackground).toFixed(2)),
          opacity: Number(opacity.toFixed(2)),
        };
        seen.add(element);
        if (
          element.closest('button:disabled, input:disabled, select:disabled, textarea:disabled') !==
          null
        ) {
          disabled.push(entry);
        } else if (opacity < 0.999) {
          reducedOpacity.push(entry);
        } else {
          normal.push(entry);
        }
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node !== null) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text.length > 0 && node.parentElement !== null) {
          record(node.parentElement, text);
        }
        node = walker.nextNode();
      }
      for (const element of Array.from(document.querySelectorAll('select'))) {
        if (element instanceof HTMLElement) {
          record(element, element.textContent ?? '');
        }
      }
      const minimum = normal.reduce(
        (best, entry) =>
          entry.ratio < best.ratio
            ? { ratio: entry.ratio, text: `${entry.tag}: ${entry.text}` }
            : best,
        { ratio: 99, text: '' },
      );
      return {
        textCount: normal.length,
        minRatio: minimum.ratio,
        minText: minimum.text,
        disabled,
        reducedOpacity,
      };
    });
    console.log(`[T76 contrast ${route}] ${JSON.stringify(evidence)}`);
    expect(evidence.textCount, `${route} has visible text elements`).toBeGreaterThan(0);
    expect(Number.isFinite(evidence.minRatio), `${route} minimum ratio is finite`).toBe(true);
    expect(evidence.minRatio, `${route} minimum ratio is positive`).toBeGreaterThan(0);
    expect(evidence.minRatio, `${route} minimum ratio is at most 21:1`).toBeLessThanOrEqual(21);
  }
});

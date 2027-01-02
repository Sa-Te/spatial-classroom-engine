import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

// T60 browser and source evidence for /sessions/[sessionId]
// (docs/TECHNICAL_DESIGN.md §19, P4V-surface-css, P4V-layout-spec,
// P4V-native-controls, P4V-test-integrity, P4V-note-document-css,
// P4V-no-new-tokens, P4V-session-api-stub). The layout assertions run against
// the production build at 1280x720 and 375x812 with the API stubbed by
// page.route so a transcript entry and a full note document render before any
// measurement. The source scans read the surface files from disk.

const WEB_ROOT = process.cwd();
const SESSION_MODULE_PATH = join(WEB_ROOT, 'src/features/learner/session.module.css');
const NOTE_MODULE_PATH = join(WEB_ROOT, 'src/features/learner/note-document.module.css');
const LEARNER_CSS_PATH = join(WEB_ROOT, 'src/features/learner/learner.css');
const PAGE_PATH = join(WEB_ROOT, 'src/app/sessions/[sessionId]/page.tsx');
const ASK_PATH = join(WEB_ROOT, 'src/features/learner/ask-panel.tsx');
const NOTES_PATH = join(WEB_ROOT, 'src/features/learner/notes-view.tsx');
const MODERATION_PATH = join(WEB_ROOT, 'src/features/learner/moderation-controls.tsx');
const BUILD_PANEL_PATH = join(WEB_ROOT, 'src/features/learner/build-panel.tsx');
const SESSION_WRAPPER_PATH = join(WEB_ROOT, 'src/features/learner/session-wrapper.tsx');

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

function tutorAnswer(): unknown {
  return {
    id: ANSWER_ID,
    answer: ANSWER_TEXT,
    groundedClaimIds: ['claim.tilt', 'claim.sun'],
    resume: { atMs: 3100 },
  };
}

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
      claims: [
        { claimId: 'claim.tilt', text: 'Earth’s axis is tilted.' },
        { claimId: 'claim.sun', text: 'The noon Sun changes height.' },
      ],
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
        {
          id: 'source.js',
          url: 'javascript:alert(1)',
          title: 'Script source',
          publisher: 'Script Press',
          retrievedAt: GENERATED_AT,
          excerpt: 'Not a link.',
        },
      ],
    },
    renderedMarkdown: MARKDOWN,
    renderedFormat: 'markdown',
    createdAt: GENERATED_AT,
  };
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

interface StubCounts {
  questions: number;
  notes: number;
  lesson: number;
  other: number;
}

/** Stubs every /api/v1 call the session page can make; no request reaches a server. */
async function stubSessionApi(page: Page): Promise<StubCounts> {
  const counts: StubCounts = { questions: 0, notes: 0, lesson: 0, other: 0 };
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Last-Event-ID',
    'Access-Control-Allow-Private-Network': 'true',
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const pathname = new URL(request.url()).pathname;
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }
    // T82: the build panel probes getLesson on mount; T85 moves the probe into
    // the session wrapper, and this spec answers 200 with a fixture lesson so the
    // ready state's player and panels are the asserted surface.
    if (method === 'GET' && pathname === `/api/v1/sessions/${SESSION_ID}/lesson`) {
      counts.lesson += 1;
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(lessonView()),
      });
      return;
    }
    if (method === 'POST' && pathname === `/api/v1/sessions/${SESSION_ID}/questions`) {
      counts.questions += 1;
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(tutorAnswer()),
      });
      return;
    }
    if (method === 'POST' && pathname === `/api/v1/sessions/${SESSION_ID}/notes`) {
      counts.notes += 1;
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(noteView()),
      });
      return;
    }
    counts.other += 1;
    await route.fulfill({
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        error: {
          code: 'NOT_FOUND',
          message: 'not stubbed by the session-layout spec',
          requestId: 'req-t60-fixture',
          retryable: false,
        },
      }),
    });
  });
  return counts;
}

/**
 * Opens the session page, asks one stubbed question and generates one stubbed
 * note. The non-vacuity guard runs before any measurement, so an empty region
 * can never satisfy the layout assertions.
 */
async function openSessionWithContent(page: Page, label: string): Promise<void> {
  const counts = await stubSessionApi(page);
  await page.goto(`/sessions/${SESSION_ID}`);
  await page.waitForLoadState('networkidle');
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Spatial Classroom Engine — ask about the lesson',
    }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Lesson player' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Question' }).fill(QUESTION);
  await page.getByRole('button', { name: 'Ask' }).click();
  await page.getByRole('button', { name: 'Generate notes' }).click();

  const entry = page.getByRole('list', { name: 'Transcript' }).getByRole('listitem').first();
  await expect(entry, 'transcript entry rendered').toBeVisible();
  await expect(entry).toContainText(QUESTION);
  await expect(entry).toContainText(ANSWER_TEXT);

  const note = page.getByRole('article', { name: `Note ${NOTE_ID}` });
  await expect(note, 'note document rendered').toBeVisible();
  await expect(note.getByRole('heading', { level: 3, name: NOTE_TITLE })).toBeVisible();
  await expect(note.getByRole('heading', { level: 4, name: SECTION_HEADING })).toBeVisible();
  await expect(note.locator('pre')).toContainText('Earth’s axis is tilted at about 23.4 degrees.');

  const evidence = await page.evaluate(() => {
    const entries = document.querySelectorAll('[aria-label="Transcript"] li');
    const notes = document.querySelectorAll('article[aria-label^="Note "]');
    const firstEntry = entries[0];
    const firstNote = notes[0];
    return {
      transcriptEntries: entries.length,
      transcriptEntryTextLength: (firstEntry?.textContent ?? '').trim().length,
      noteArticles: notes.length,
      noteHeadings: firstNote?.querySelectorAll('h3, h4').length ?? 0,
      noteMarkdownLength: (firstNote?.querySelector('pre')?.textContent ?? '').length,
    };
  });
  console.log(`[T60 ${label}] non-vacuity ${JSON.stringify({ ...evidence, apiStubs: counts })}`);
  expect(
    evidence.transcriptEntries,
    'transcript entry present in the DOM before measuring',
  ).toBeGreaterThan(0);
  expect(
    evidence.transcriptEntryTextLength,
    'transcript entry has rendered text before measuring',
  ).toBeGreaterThan(0);
  expect(evidence.noteArticles, 'note document present in the DOM before measuring').toBe(1);
  expect(
    evidence.noteHeadings,
    'note title and section heading present before measuring',
  ).toBeGreaterThanOrEqual(2);
  expect(evidence.noteMarkdownLength, 'rendered markdown present before measuring').toBeGreaterThan(
    0,
  );
  expect(counts.questions, 'question POST stubbed once').toBe(1);
  expect(counts.notes, 'notes POST stubbed once').toBe(1);
  expect(counts.lesson, 'build panel lesson probe stubbed once').toBe(1);
  expect(counts.other, 'no unstubbed API call').toBe(0);
}

interface ProseMeasure {
  name: string;
  maxWidth: string;
  width: number;
  limitPx: number;
}

async function measureProse(locator: Locator, name: string, ch: number): Promise<ProseMeasure> {
  const measured = await locator.evaluate((element, chCount) => {
    if (!(element instanceof HTMLElement)) {
      throw new Error('not an HTMLElement');
    }
    const style = getComputedStyle(element);
    const probe = document.createElement('span');
    probe.style.fontFamily = style.fontFamily;
    probe.style.fontSize = style.fontSize;
    probe.style.fontWeight = style.fontWeight;
    probe.style.fontStyle = style.fontStyle;
    probe.style.letterSpacing = style.letterSpacing;
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.whiteSpace = 'nowrap';
    probe.style.width = `${chCount}ch`;
    document.body.appendChild(probe);
    const limitPx = probe.getBoundingClientRect().width;
    probe.remove();
    return {
      maxWidth: style.maxWidth,
      width: element.getBoundingClientRect().width,
      limitPx,
    };
  }, ch);
  return { name, ...measured };
}

function viewportSuite(
  label: string,
  viewport: { width: number; height: number },
  expectedTracks: 1 | 2,
): void {
  test.describe(`session surface at ${label}`, () => {
    test.use({ viewport });

    test(`lays the session panels out as a ${expectedTracks}-column grid`, async ({ page }) => {
      await openSessionWithContent(page, label);
      const grid = await page.evaluate(() => {
        const askForm = document.querySelector('form[aria-label="Ask about this lesson"]');
        const section = askForm?.parentElement;
        const container = section?.parentElement;
        if (!(container instanceof HTMLElement)) {
          throw new Error('no layout container around the ask panel');
        }
        const style = getComputedStyle(container);
        const tracks = style.gridTemplateColumns.split(' ').filter((token) => token !== '');
        const children = Array.from(container.children).map((child) => {
          const rect = child.getBoundingClientRect();
          return { tag: child.tagName, top: rect.top, left: rect.left, width: rect.width };
        });
        return { display: style.display, trackCount: tracks.length, children };
      });

      console.log(`[T60 ${label}] grid ${JSON.stringify(grid)}`);
      expect(grid.display, 'layout container display').toBe('grid');
      expect(grid.trackCount, 'layout column count').toBe(expectedTracks);
      expect(grid.children.length, 'ask, notes and moderation panels').toBeGreaterThanOrEqual(3);

      const [first, second] = grid.children;
      if (first !== undefined && second !== undefined) {
        if (expectedTracks === 1) {
          expect(second.top, 'second panel starts below the first').toBeGreaterThan(first.top);
          expect(Math.abs(second.left - first.left), 'single column alignment').toBeLessThan(1);
        } else {
          expect(Math.abs(second.top - first.top), 'two columns share a row').toBeLessThan(1);
          expect(second.left, 'second column sits right of the first').toBeGreaterThan(first.left);
        }
      }
    });

    test('keeps horizontal overflow at zero and gives every session-surface element a non-zero width', async ({
      page,
    }) => {
      await openSessionWithContent(page, label);
      const metrics = await page.evaluate(() => {
        const shell = document.querySelector('main.learner-shell');
        if (!(shell instanceof HTMLElement)) {
          throw new Error('no main.learner-shell');
        }
        const zeroWidth: string[] = [];
        const elements = [shell, ...Array.from(shell.querySelectorAll('*'))];
        for (const element of elements) {
          if (!(element instanceof HTMLElement)) {
            continue;
          }
          if (element.clientWidth === 0) {
            const classes =
              typeof element.className === 'string'
                ? element.className.trim().replace(/\s+/g, '.')
                : '';
            zeroWidth.push(
              `${element.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`}`,
            );
          }
        }
        return {
          docScrollWidth: document.documentElement.scrollWidth,
          docClientWidth: document.documentElement.clientWidth,
          bodyScrollWidth: document.body.scrollWidth,
          bodyClientWidth: document.body.clientWidth,
          zeroWidth,
        };
      });

      console.log(
        `[T60 ${label}] overflow ${JSON.stringify({
          docScrollWidth: metrics.docScrollWidth,
          docClientWidth: metrics.docClientWidth,
          bodyScrollWidth: metrics.bodyScrollWidth,
          bodyClientWidth: metrics.bodyClientWidth,
          zeroWidthCount: metrics.zeroWidth.length,
        })}`,
      );
      expect(metrics.docScrollWidth, 'document scrollWidth equals clientWidth').toBe(
        metrics.docClientWidth,
      );
      expect(metrics.bodyScrollWidth, 'body scrollWidth equals clientWidth').toBe(
        metrics.bodyClientWidth,
      );
      expect(metrics.zeroWidth, 'no zero-width element inside the session surface').toEqual([]);
    });

    test('keeps every control and rendered link inside the viewport width', async ({ page }) => {
      await openSessionWithContent(page, label);
      const viewportWidth = page.viewportSize()?.width ?? 0;
      expect(viewportWidth).toBeGreaterThan(0);

      const controls: ReadonlyArray<readonly [string, Locator]> = [
        [
          'Resume button (player)',
          page
            .getByRole('region', { name: 'Lesson player' })
            .getByRole('button', { name: 'Resume' }),
        ],
        [
          'Restart button (player)',
          page
            .getByRole('region', { name: 'Lesson player' })
            .getByRole('button', { name: 'Restart' }),
        ],
        ['Question textbox', page.getByRole('textbox', { name: 'Question' })],
        ['Ask button', page.getByRole('button', { name: 'Ask' })],
        ['Generate notes button', page.getByRole('button', { name: 'Generate notes' })],
        ['Report textbox', page.getByRole('textbox', { name: 'Report text' })],
        ['Report button', page.getByRole('button', { name: 'Report' })],
        ['Pause lesson button', page.getByRole('button', { name: 'Pause lesson' })],
        ['Resume lesson button', page.getByRole('button', { name: 'Resume lesson' })],
      ];
      // T85: the ready state unmounts BuildPanel, so Build lesson is not a
      // ready-surface control; the not-built test below asserts it appears
      // there instead.

      for (const [name, control] of controls) {
        await expect(control, name).toBeVisible();
        const box = await control.boundingBox();
        expect(box, `${name} has a bounding box`).not.toBeNull();
        if (box === null) {
          continue;
        }
        expect(box.x, `${name} left edge`).toBeGreaterThanOrEqual(0);
        expect(box.width, `${name} width`).toBeGreaterThan(0);
        expect(box.height, `${name} height`).toBeGreaterThan(0);
        expect(box.x + box.width, `${name} right edge`).toBeLessThanOrEqual(viewportWidth + 0.5);
        console.log(
          `[T60 ${label}] control ${JSON.stringify({
            name,
            x: Number(box.x.toFixed(1)),
            y: Number(box.y.toFixed(1)),
            width: Number(box.width.toFixed(1)),
            height: Number(box.height.toFixed(1)),
            right: Number((box.x + box.width).toFixed(1)),
          })}`,
        );
      }

      const moderationState = page.getByRole('group', { name: 'Moderation state' });
      await expect(moderationState).toBeVisible();
      await expect(moderationState).toHaveText('Moderation state: clear');
      const stateBox = await moderationState.boundingBox();
      expect(stateBox, 'moderation state group has a bounding box').not.toBeNull();
      if (stateBox !== null) {
        expect(stateBox.x, 'moderation state left edge').toBeGreaterThanOrEqual(0);
        expect(stateBox.width, 'moderation state width').toBeGreaterThan(0);
        expect(stateBox.height, 'moderation state height').toBeGreaterThan(0);
        expect(stateBox.x + stateBox.width, 'moderation state right edge').toBeLessThanOrEqual(
          viewportWidth + 0.5,
        );
        console.log(
          `[T60 ${label}] moderation state ${JSON.stringify({
            x: Number(stateBox.x.toFixed(1)),
            width: Number(stateBox.width.toFixed(1)),
            height: Number(stateBox.height.toFixed(1)),
            right: Number((stateBox.x + stateBox.width).toFixed(1)),
          })}`,
        );
      }

      const links = page.locator('main.learner-shell a');
      const linkCount = await links.count();
      expect(linkCount, 'resume, share and http source links rendered').toBe(3);
      for (let index = 0; index < linkCount; index += 1) {
        const link = links.nth(index);
        await expect(link).toBeVisible();
        const box = await link.boundingBox();
        expect(box, `link ${index} has a bounding box`).not.toBeNull();
        if (box === null) {
          continue;
        }
        expect(box.x, `link ${index} left edge`).toBeGreaterThanOrEqual(0);
        expect(box.width, `link ${index} width`).toBeGreaterThan(0);
        expect(box.height, `link ${index} height`).toBeGreaterThan(0);
        expect(box.x + box.width, `link ${index} right edge`).toBeLessThanOrEqual(
          viewportWidth + 0.5,
        );
        console.log(
          `[T60 ${label}] link ${JSON.stringify({
            index,
            x: Number(box.x.toFixed(1)),
            width: Number(box.width.toFixed(1)),
            height: Number(box.height.toFixed(1)),
            right: Number((box.x + box.width).toFixed(1)),
          })}`,
        );
      }
    });

    test('bounds transcript entries, the note document and helper text to at most 72ch', async ({
      page,
    }) => {
      await openSessionWithContent(page, label);
      const targets: ReadonlyArray<readonly [string, Locator]> = [
        [
          'transcript entry',
          page.getByRole('list', { name: 'Transcript' }).getByRole('listitem').first(),
        ],
        ['note document', page.getByRole('article', { name: `Note ${NOTE_ID}` })],
        [
          'ask status helper',
          page.locator('form[aria-label="Ask about this lesson"] + div[role="status"]'),
        ],
      ];

      for (const [name, locator] of targets) {
        await expect(locator, name).toBeVisible();
        const measure = await measureProse(locator, name, 72);
        console.log(
          `[T60 ${label}] measure ${JSON.stringify({
            name,
            maxWidth: measure.maxWidth,
            widthPx: Number(measure.width.toFixed(1)),
            limit72chPx: Number(measure.limitPx.toFixed(1)),
          })}`,
        );
        expect(measure.maxWidth, `${name} max-width is bounded`).not.toBe('none');
        const maxWidthPx = Number.parseFloat(measure.maxWidth);
        expect(
          Number.isFinite(maxWidthPx),
          `${name} max-width ${measure.maxWidth} is a length`,
        ).toBe(true);
        expect(maxWidthPx, `${name} max-width within 72ch`).toBeLessThanOrEqual(
          measure.limitPx + 0.5,
        );
        expect(measure.width, `${name} rendered width within 72ch`).toBeLessThanOrEqual(
          measure.limitPx + 0.5,
        );
      }
    });

    test('keeps the heading hierarchy h1 -> h2 Transcript -> h2 Notes -> h3 title -> h4 section -> h2 Moderation and no Build heading in the ready state', async ({
      page,
    }) => {
      await openSessionWithContent(page, label);
      const headings = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            'main.learner-shell h1, main.learner-shell h2, main.learner-shell h3, main.learner-shell h4',
          ),
        ).map((heading) => ({
          level: Number(heading.tagName.slice(1)),
          text: (heading.textContent ?? '').trim(),
        })),
      );
      expect(headings).toEqual([
        { level: 1, text: 'Spatial Classroom Engine — ask about the lesson' },
        { level: 2, text: 'Transcript' },
        { level: 2, text: 'Notes' },
        { level: 3, text: NOTE_TITLE },
        { level: 4, text: SECTION_HEADING },
        { level: 2, text: 'Moderation' },
      ]);
    });
  });
}

viewportSuite('1280x720', { width: 1280, height: 720 }, 2);
viewportSuite('375x812', { width: 375, height: 812 }, 1);

test('T85 not-built: a 404 LESSON_NOT_READY mounts only the Build panel and hides the player and panels', async ({
  page,
}) => {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Last-Event-ID',
  };
  let lessonCalls = 0;
  await page.route('**/api/v1/**', async (route) => {
    const method = route.request().method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }
    const pathname = new URL(route.request().url()).pathname;
    if (method === 'GET' && pathname === `/api/v1/sessions/${SESSION_ID}/lesson`) {
      lessonCalls += 1;
      await route.fulfill({
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error: {
            code: 'LESSON_NOT_READY',
            message: 'Session has no ready lesson yet.',
            requestId: 'req-t85-fixture',
            retryable: false,
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        error: {
          code: 'NOT_FOUND',
          message: 'not stubbed by the T85 not-built case',
          requestId: 'req-t85-fixture',
          retryable: false,
        },
      }),
    });
  });
  await page.goto(`/sessions/${SESSION_ID}`);
  await page.waitForLoadState('networkidle');

  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Spatial Classroom Engine — ask about the lesson',
    }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Build' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Build' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build lesson' })).toBeEnabled();
  await expect(
    page.getByRole('status').filter({ hasText: 'Build state: not built.' }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Lesson player' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Notes' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Moderation controls' })).toHaveCount(0);

  const headings = await page.evaluate(() =>
    Array.from(document.querySelectorAll('main.learner-shell h1, main.learner-shell h2')).map(
      (heading) => ({
        level: Number(heading.tagName.slice(1)),
        text: (heading.textContent ?? '').trim(),
      }),
    ),
  );
  expect(headings).toEqual([
    { level: 1, text: 'Spatial Classroom Engine — ask about the lesson' },
    { level: 2, text: 'Build' },
  ]);
  expect(lessonCalls, 'wrapper probes getLesson once; BuildPanel reuses the cached outcome').toBe(
    1,
  );
});

const NAMED_COLOURS = [
  'aliceblue',
  'antiquewhite',
  'aqua',
  'aquamarine',
  'azure',
  'beige',
  'bisque',
  'black',
  'blanchedalmond',
  'blue',
  'blueviolet',
  'brown',
  'burlywood',
  'cadetblue',
  'chartreuse',
  'chocolate',
  'coral',
  'cornflowerblue',
  'cornsilk',
  'crimson',
  'currentcolor',
  'cyan',
  'darkblue',
  'darkcyan',
  'darkgoldenrod',
  'darkgray',
  'darkgreen',
  'darkgrey',
  'darkkhaki',
  'darkmagenta',
  'darkolivegreen',
  'darkorange',
  'darkorchid',
  'darkred',
  'darksalmon',
  'darkseagreen',
  'darkslateblue',
  'darkslategray',
  'darkslategrey',
  'darkturquoise',
  'darkviolet',
  'deeppink',
  'deepskyblue',
  'dimgray',
  'dimgrey',
  'dodgerblue',
  'firebrick',
  'floralwhite',
  'forestgreen',
  'fuchsia',
  'gainsboro',
  'ghostwhite',
  'gold',
  'goldenrod',
  'gray',
  'green',
  'greenyellow',
  'grey',
  'honeydew',
  'hotpink',
  'indianred',
  'indigo',
  'ivory',
  'khaki',
  'lavender',
  'lavenderblush',
  'lawngreen',
  'lemonchiffon',
  'lightblue',
  'lightcoral',
  'lightcyan',
  'lightgoldenrodyellow',
  'lightgray',
  'lightgreen',
  'lightgrey',
  'lightpink',
  'lightsalmon',
  'lightseagreen',
  'lightskyblue',
  'lightslategray',
  'lightslategrey',
  'lightsteelblue',
  'lightyellow',
  'lime',
  'limegreen',
  'linen',
  'magenta',
  'maroon',
  'mediumaquamarine',
  'mediumblue',
  'mediumorchid',
  'mediumpurple',
  'mediumseagreen',
  'mediumslateblue',
  'mediumspringgreen',
  'mediumturquoise',
  'mediumvioletred',
  'midnightblue',
  'mintcream',
  'mistyrose',
  'moccasin',
  'navajowhite',
  'navy',
  'oldlace',
  'olive',
  'olivedrab',
  'orange',
  'orangered',
  'orchid',
  'palegoldenrod',
  'palegreen',
  'paleturquoise',
  'palevioletred',
  'papayawhip',
  'peachpuff',
  'peru',
  'pink',
  'plum',
  'powderblue',
  'purple',
  'rebeccapurple',
  'red',
  'rosybrown',
  'royalblue',
  'saddlebrown',
  'salmon',
  'sandybrown',
  'seagreen',
  'seashell',
  'sienna',
  'silver',
  'skyblue',
  'slateblue',
  'slategray',
  'slategrey',
  'snow',
  'springgreen',
  'steelblue',
  'tan',
  'teal',
  'thistle',
  'tomato',
  'transparent',
  'turquoise',
  'violet',
  'wheat',
  'white',
  'whitesmoke',
  'yellow',
  'yellowgreen',
] as const;

function readSource(path: string): string {
  expect(existsSync(path), `${path} exists`).toBe(true);
  const source = readFileSync(path, 'utf8');
  expect(source.length, `${path} is non-empty`).toBeGreaterThan(0);
  return source;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function rawColourLiteralsIn(css: string): string[] {
  const source = stripComments(css);
  const found: string[] = [];
  for (const match of source.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    found.push(match[0]);
  }
  for (const match of source.matchAll(/\b(?:rgba?|hsla?)\s*\([^)]*\)/gi)) {
    found.push(match[0]);
  }
  for (const colour of NAMED_COLOURS) {
    const word = new RegExp(`(?<![a-z0-9-])${colour}(?![a-z0-9-])`, 'i');
    if (word.test(source)) {
      found.push(colour);
    }
  }
  return found;
}

function declaredTokensIn(css: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of stripComments(css).matchAll(/(--[a-z0-9-]+)\s*:/gi)) {
    const name = match[1];
    if (name !== undefined) {
      tokens.add(name);
    }
  }
  return tokens;
}

function varReferencesIn(css: string): string[] {
  const refs: string[] = [];
  for (const match of stripComments(css).matchAll(/var\(\s*(--[a-z0-9-]+)/gi)) {
    const name = match[1];
    if (name !== undefined) {
      refs.push(name);
    }
  }
  return refs;
}

function ruleSelectors(css: string): string[] {
  const flattened = stripComments(css).replace(/@(?:media|supports)[^{]*\{/g, '');
  const selectors: string[] = [];
  for (const match of flattened.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    const prelude = (match[1] ?? '').trim();
    if (prelude === '' || prelude.startsWith('@')) {
      continue;
    }
    for (const part of prelude.split(',')) {
      const selector = part.trim();
      if (selector !== '') {
        selectors.push(selector);
      }
    }
  }
  return selectors;
}

function unscopedSelectorsIn(css: string): string[] {
  return ruleSelectors(css).filter((selector) => !selector.startsWith('.'));
}

function scopedElementSelectorsIn(css: string): string[] {
  const found: string[] = [];
  for (const selector of ruleSelectors(css)) {
    if (!selector.startsWith('.')) {
      continue;
    }
    const tokens = selector.split(/[\s>+~]+/).filter((token) => token !== '');
    const hasElement = tokens.slice(1).some((token) => {
      const withoutPseudo = token.replace(/:.*$/, '');
      return /^[a-z][a-z0-9-]*$/i.test(withoutPseudo);
    });
    if (hasElement) {
      found.push(selector);
    }
  }
  return found;
}

function appearanceNoneIn(source: string): string[] {
  return [...stripComments(source).matchAll(/\b(?:-webkit-)?appearance\s*:\s*none\b/gi)].map(
    (match) => match[0],
  );
}

function hiddenDeclarationsIn(css: string): string[] {
  return [
    ...stripComments(css).matchAll(/\b(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/gi),
  ].map((match) => match[0]);
}

function ariaHiddenIn(source: string): string[] {
  return source.match(/aria-hidden/gi) ?? [];
}

test.describe('session surface source scans', () => {
  test('both CSS modules exist, reference only learner.css tokens, declare no token and contain no raw colour literal', () => {
    const modules: ReadonlyArray<readonly [string, string]> = [
      ['session.module.css', readSource(SESSION_MODULE_PATH)],
      ['note-document.module.css', readSource(NOTE_MODULE_PATH)],
    ];
    const declared = declaredTokensIn(readSource(LEARNER_CSS_PATH));

    for (const [name, css] of modules) {
      const refs = varReferencesIn(css);
      expect(refs.length, `${name} references learner tokens`).toBeGreaterThan(0);
      expect(
        refs.filter((token) => !declared.has(token)),
        `${name} references only tokens declared in learner.css`,
      ).toEqual([]);
      expect(
        refs.filter((token) => !token.startsWith('--learner-')),
        `${name} every var is a --learner- token`,
      ).toEqual([]);
      expect(
        [...declaredTokensIn(css)],
        `${name} declares no new custom property (P4V-no-new-tokens)`,
      ).toEqual([]);
      expect(rawColourLiteralsIn(css), `${name} raw colour literals`).toEqual([]);
    }

    // Positive controls: the scan catches each planted literal class.
    expect(rawColourLiteralsIn('.x { color: #333; }')).toContain('#333');
    expect(rawColourLiteralsIn('.x { background: rgba(0, 0, 0, 0.1); }').length).toBeGreaterThan(0);
    expect(rawColourLiteralsIn('.x { color: hsl(0 0% 0%); }').length).toBeGreaterThan(0);
    expect(rawColourLiteralsIn('.x { color: red; }')).toContain('red');
  });

  test('every selector in both modules is scoped under a class, with no bare or scoped element selector', () => {
    const modules: ReadonlyArray<readonly [string, string]> = [
      ['session.module.css', readSource(SESSION_MODULE_PATH)],
      ['note-document.module.css', readSource(NOTE_MODULE_PATH)],
    ];

    // Positive controls for both scans.
    expect(unscopedSelectorsIn('button { color: var(--learner-color-text); }')).toEqual(['button']);
    expect(scopedElementSelectorsIn('.panel label { color: var(--learner-color-text); }')).toEqual([
      '.panel label',
    ]);

    for (const [name, css] of modules) {
      expect(ruleSelectors(css).length, `${name} has at least one rule`).toBeGreaterThan(0);
      expect(unscopedSelectorsIn(css), `${name} bare element selectors outside a class`).toEqual(
        [],
      );
      expect(
        scopedElementSelectorsIn(css),
        `${name} avoids scoped element selectors entirely`,
      ).toEqual([]);
    }
  });

  test('keeps native control kinds, no appearance: none, no aria-hidden and no hidden status or alert', () => {
    const cssModules: ReadonlyArray<readonly [string, string]> = [
      ['session.module.css', readSource(SESSION_MODULE_PATH)],
      ['note-document.module.css', readSource(NOTE_MODULE_PATH)],
    ];
    const ask = readSource(ASK_PATH);
    const notes = readSource(NOTES_PATH);
    const moderation = readSource(MODERATION_PATH);
    const buildPanel = readSource(BUILD_PANEL_PATH);
    const page = readSource(PAGE_PATH);
    const wrapper = readSource(SESSION_WRAPPER_PATH);
    const sources: ReadonlyArray<readonly [string, string]> = [
      ['session.module.css', cssModules[0]?.[1] ?? ''],
      ['note-document.module.css', cssModules[1]?.[1] ?? ''],
      ['ask-panel.tsx', ask],
      ['notes-view.tsx', notes],
      ['moderation-controls.tsx', moderation],
      ['build-panel.tsx', buildPanel],
      ['session-wrapper.tsx', wrapper],
      ['sessions/[sessionId]/page.tsx', page],
    ];

    // Positive controls for appearance: none and hidden declarations.
    expect(appearanceNoneIn('.x { appearance: none; }')).toHaveLength(1);
    expect(appearanceNoneIn('.x { appearance:none; }')).toHaveLength(1);
    expect(appearanceNoneIn('.x { color: var(--learner-color-text); }')).toEqual([]);
    expect(hiddenDeclarationsIn('.x { display: none; }')).toHaveLength(1);
    expect(hiddenDeclarationsIn('.x { visibility: hidden; }')).toHaveLength(1);

    for (const [name, source] of sources) {
      expect(appearanceNoneIn(source), `${name} has no appearance: none`).toEqual([]);
      expect(ariaHiddenIn(source), `${name} has no aria-hidden`).toEqual([]);
    }
    for (const [name, css] of cssModules) {
      expect(css, `${name} sets no appearance property`).not.toMatch(/\bappearance\s*:/);
      expect(hiddenDeclarationsIn(css), `${name} hides no status or alert`).toEqual([]);
    }

    // Native kinds stay: one native textarea per form, original ids and input
    // types, submit/button types and anchors intact.
    expect((ask.match(/<textarea\b/g) ?? []).length, 'ask panel textarea count').toBe(1);
    expect(ask).toContain('id="ask-question"');
    expect(ask).not.toMatch(/<textarea[^>]*\btype=/);
    expect((moderation.match(/<textarea\b/g) ?? []).length, 'moderation textarea count').toBe(1);
    expect(moderation).toContain('id="moderation-report"');
    expect(moderation).not.toMatch(/<textarea[^>]*\btype=/);
    expect((ask.match(/type="submit"/g) ?? []).length, 'ask submit button').toBe(1);
    expect((moderation.match(/type="submit"/g) ?? []).length, 'report submit button').toBe(1);
    expect((moderation.match(/type="button"/g) ?? []).length, 'pause and resume buttons').toBe(2);
    expect((notes.match(/type="button"/g) ?? []).length, 'generate notes button').toBe(1);
    expect((buildPanel.match(/type="button"/g) ?? []).length, 'build lesson button').toBe(1);
    expect(buildPanel, 'build panel status region is a polite live region').toContain(
      'aria-live="polite"',
    );
    expect(buildPanel, 'build panel failed state exposes role=alert').toContain('role="alert"');
    for (const [name, source] of sources) {
      expect(source, `${name} rewrites no role to textbox/button/link`).not.toMatch(
        /role\s*=\s*"(?:textbox|button|link)"/,
      );
    }
    expect(ask).toContain('href={`/sessions/${sessionId}?atMs=${entry.answer.resume.atMs}`}');
    expect(ask).not.toContain('/player?at=');
    expect(notes).toContain('href={`/notes/${note.id}`}');
    expect(notes).toContain('href={source.url}');
    // T85 state regions: loading status with no controls, typed error alert and
    // Retry, and the ready player plus panels behind the wrapper.
    expect(wrapper).toContain('aria-label="Lesson"');
    expect(wrapper).toContain('role="status"');
    expect(wrapper).toContain('role="alert"');
    expect(wrapper).toContain('Retry');
    expect(wrapper).toContain('<StoredLessonPlayer');
    expect(wrapper).toContain('<BuildPanel');
    for (const state of ['loading', 'error', 'not-built', 'ready']) {
      expect(wrapper, `wrapper state ${state}`).toContain(`kind: '${state}'`);
    }
  });

  test('note-document.module.css is imported by notes-view.tsx and styles the shared NoteDocument with reusable document classes', () => {
    const notes = readSource(NOTES_PATH);
    const noteCss = readSource(NOTE_MODULE_PATH);

    expect(notes).toContain("import noteStyles from './note-document.module.css';");
    expect(notes).toContain('export function NoteDocument');

    const defined = new Set<string>();
    for (const match of noteCss.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
      const className = match[1];
      if (className !== undefined) {
        defined.add(className);
      }
    }
    const documentClasses = [
      'document',
      'title',
      'meta',
      'sectionHeading',
      'list',
      'item',
      'claimId',
      'claimText',
      'sourceTitle',
      'sourceUrl',
      'sourceText',
      'markdown',
    ];
    for (const className of documentClasses) {
      expect(defined.has(className), `note-document.module.css defines .${className}`).toBe(true);
      expect(notes, `NoteDocument applies noteStyles.${className}`).toContain(
        `noteStyles.${className}`,
      );
    }
    expect(noteCss, 'note module carries no session-specific selectors').not.toMatch(
      /\.(?:layout|panel|transcript|noteBlock|status|alert)\b/,
    );
  });
});

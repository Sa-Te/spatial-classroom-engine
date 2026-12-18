import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

// T61 browser and source evidence for /notes/[noteId]
// (docs/TECHNICAL_DESIGN.md §19, P4V-share-css, P4V-surface-css,
// P4V-note-document-css, P4V-no-new-tokens, P4V-layout-spec,
// P4V-native-controls, P4V-test-integrity). The layout assertions run against
// the production build at 1280x720 and 375x812 with the API stubbed by
// page.route so a real note document renders before any measurement. The
// source scans read the share shell files from disk and prove the new module
// restates no document rule and carries no document class selector.

const WEB_ROOT = process.cwd();
const SHARE_MODULE_PATH = join(WEB_ROOT, 'src/features/learner/note-share.module.css');
const DOCUMENT_MODULE_PATH = join(WEB_ROOT, 'src/features/learner/note-document.module.css');
const LEARNER_CSS_PATH = join(WEB_ROOT, 'src/features/learner/learner.css');
const SHARE_PATH = join(WEB_ROOT, 'src/features/learner/note-share.tsx');
const PAGE_PATH = join(WEB_ROOT, 'src/app/notes/[noteId]/page.tsx');
const NOTES_VIEW_PATH = join(WEB_ROOT, 'src/features/learner/notes-view.tsx');

const NOTE_ID = '4f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f75';
const LESSON_ID = '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f73';
const PACKET_ID = '3f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f74';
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
const LOADING_TEXT = 'Loading the shared note…';
const NOT_FOUND_MESSAGE = 'The shared note does not exist.';

const DOCUMENT_CLASS_NAMES = [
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
] as const;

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

function errorEnvelope(code: string, message: string): unknown {
  return {
    error: {
      code,
      message,
      requestId: 'req-t61-fixture',
      retryable: false,
    },
  };
}

interface StubCounts {
  notes: number;
  other: number;
}

/** Stubs every /api/v1 call the share page can make; no request reaches a server. */
async function stubNoteApi(
  page: Page,
  respond: () => Promise<{ status: number; body: unknown }>,
): Promise<StubCounts> {
  const counts: StubCounts = { notes: 0, other: 0 };
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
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
    if (method === 'GET' && pathname === `/api/v1/notes/${NOTE_ID}`) {
      counts.notes += 1;
      const { status, body } = await respond();
      await route.fulfill({
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return;
    }
    counts.other += 1;
    await route.fulfill({
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(errorEnvelope('NOT_FOUND', 'not stubbed by the note-layout spec')),
    });
  });
  return counts;
}

interface NonVacuityEvidence {
  readonly noteArticles: number;
  readonly noteHeadings: number;
  readonly noteMarkdownLength: number;
  readonly shareHeadings: number;
  readonly loadingParagraphs: number;
}

async function measureNonVacuity(page: Page): Promise<NonVacuityEvidence> {
  return page.evaluate((loadingText) => {
    const articles = document.querySelectorAll('article[aria-label^="Note "]');
    const firstArticle = articles[0];
    const share = document.querySelector('section[aria-label="Shared note"]');
    const loading = Array.from(document.querySelectorAll('main.learner-shell p')).filter(
      (paragraph) => (paragraph.textContent ?? '').trim() === loadingText,
    );
    return {
      noteArticles: articles.length,
      noteHeadings: firstArticle?.querySelectorAll('h3, h4').length ?? 0,
      noteMarkdownLength: (firstArticle?.querySelector('pre')?.textContent ?? '').length,
      shareHeadings: share?.querySelectorAll('h2').length ?? 0,
      loadingParagraphs: loading.length,
    };
  }, LOADING_TEXT);
}

/**
 * Opens the share page with a stubbed GET note response and proves the note
 * document is present with rendered markdown before any measurement, so an
 * empty page can never satisfy the layout assertions.
 */
async function openShareWithNote(page: Page, label: string): Promise<void> {
  const counts = await stubNoteApi(page, async () => ({ status: 200, body: noteView() }));
  await page.goto(`/notes/${NOTE_ID}`);
  await page.waitForLoadState('networkidle');
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Spatial Classroom Engine — shared note',
    }),
  ).toBeVisible();

  const article = page.getByRole('article', { name: `Note ${NOTE_ID}` });
  await expect(article, 'note document rendered').toBeVisible();
  await expect(article.getByRole('heading', { level: 3, name: NOTE_TITLE })).toBeVisible();
  await expect(article.getByRole('heading', { level: 4, name: SECTION_HEADING })).toBeVisible();
  await expect(article.locator('pre')).toContainText(
    'Earth’s axis is tilted at about 23.4 degrees.',
  );

  const evidence = await measureNonVacuity(page);
  console.log(`[T61 ${label}] non-vacuity ${JSON.stringify({ ...evidence, apiStubs: counts })}`);
  expect(evidence.noteArticles, 'note document present in the DOM before measuring').toBe(1);
  expect(evidence.noteHeadings, 'note title and section heading present before measuring').toBe(2);
  expect(evidence.noteMarkdownLength, 'rendered markdown present before measuring').toBeGreaterThan(
    0,
  );
  expect(evidence.shareHeadings, 'shared note heading present before measuring').toBe(1);
  expect(evidence.loadingParagraphs, 'loading paragraph is gone once the note rendered').toBe(0);
  expect(counts.notes, 'note GET stubbed once').toBe(1);
  expect(counts.other, 'no unstubbed API call').toBe(0);
}

interface TokenColours {
  accent: string;
  muted: string;
  text: string;
  focus: string;
  surface: string;
  background: string;
}

async function readTokenColours(page: Page): Promise<TokenColours> {
  return page.evaluate(() => {
    function tokenProperty(property: 'color' | 'backgroundColor', token: string): string {
      const probe = document.createElement('span');
      probe.style[property] = `var(${token})`;
      probe.style.position = 'absolute';
      document.body.appendChild(probe);
      const value = getComputedStyle(probe)[property];
      probe.remove();
      return value;
    }
    return {
      accent: tokenProperty('color', '--learner-color-accent'),
      muted: tokenProperty('color', '--learner-color-muted'),
      text: tokenProperty('color', '--learner-color-text'),
      focus: tokenProperty('color', '--learner-color-focus'),
      surface: tokenProperty('backgroundColor', '--learner-color-surface'),
      background: tokenProperty('backgroundColor', '--learner-color-background'),
    };
  });
}

interface BoxPresentation {
  readonly display: string;
  readonly visibility: string;
  readonly color: string;
  readonly backgroundColor: string;
  readonly borderLeftStyle: string;
  readonly borderLeftWidth: number;
  readonly borderLeftColor: string;
  readonly maxWidth: string;
  readonly limit65Px: number;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly textLength: number;
}

async function measurePresentation(locator: Locator): Promise<BoxPresentation> {
  return locator.evaluate((element) => {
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
    probe.style.width = '65ch';
    document.body.appendChild(probe);
    const limit65Px = probe.getBoundingClientRect().width;
    probe.remove();
    const rect = element.getBoundingClientRect();
    return {
      display: style.display,
      visibility: style.visibility,
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderLeftStyle: style.borderLeftStyle,
      borderLeftWidth: Number.parseFloat(style.borderLeftWidth),
      borderLeftColor: style.borderLeftColor,
      maxWidth: style.maxWidth,
      limit65Px,
      width: rect.width,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      textLength: (element.textContent ?? '').trim().length,
    };
  });
}

interface OverflowMetrics {
  readonly docScrollWidth: number;
  readonly docClientWidth: number;
  readonly bodyScrollWidth: number;
  readonly bodyClientWidth: number;
  readonly zeroWidth: string[];
}

async function measureOverflow(page: Page): Promise<OverflowMetrics> {
  return page.evaluate(() => {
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
        zeroWidth.push(`${element.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`}`);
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
}

function logOverflow(label: string, state: string, metrics: OverflowMetrics): void {
  console.log(
    `[T61 ${label}] overflow ${state} ${JSON.stringify({
      docScrollWidth: metrics.docScrollWidth,
      docClientWidth: metrics.docClientWidth,
      bodyScrollWidth: metrics.bodyScrollWidth,
      bodyClientWidth: metrics.bodyClientWidth,
      zeroWidthCount: metrics.zeroWidth.length,
      zeroWidth: metrics.zeroWidth,
    })}`,
  );
  expect(metrics.docScrollWidth, `${state} document scrollWidth equals clientWidth`).toBe(
    metrics.docClientWidth,
  );
  expect(metrics.bodyScrollWidth, `${state} body scrollWidth equals clientWidth`).toBe(
    metrics.bodyClientWidth,
  );
  expect(metrics.zeroWidth, `${state} no zero-width element inside the share surface`).toEqual([]);
}

function viewportSuite(label: string, viewport: { width: number; height: number }): void {
  test.describe(`note share surface at ${label}`, () => {
    test.use({ viewport });

    test('lays the shared note out as one bounded column with zero horizontal overflow and in-viewport controls', async ({
      page,
    }) => {
      await openShareWithNote(page, label);
      const viewportWidth = page.viewportSize()?.width ?? 0;
      expect(viewportWidth).toBeGreaterThan(0);

      const layout = await page.evaluate(() => {
        const share = document.querySelector('section[aria-label="Shared note"]');
        const article = document.querySelector('article[aria-label^="Note "]');
        if (!(share instanceof HTMLElement) || !(article instanceof HTMLElement)) {
          throw new Error('no share section or note document');
        }
        function measureCh(element: HTMLElement, ch: number): number {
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
          probe.style.width = `${ch}ch`;
          document.body.appendChild(probe);
          const width = probe.getBoundingClientRect().width;
          probe.remove();
          return width;
        }
        const shareStyle = getComputedStyle(share);
        const articleStyle = getComputedStyle(article);
        const heading = share.querySelector('h2');
        if (!(heading instanceof HTMLElement)) {
          throw new Error('no shared note heading');
        }
        const shareRect = share.getBoundingClientRect();
        const articleRect = article.getBoundingClientRect();
        const headingRect = heading.getBoundingClientRect();
        return {
          shareDisplay: shareStyle.display,
          shareDirection: shareStyle.flexDirection,
          shareMaxWidth: shareStyle.maxWidth,
          shareLimit68Px: measureCh(share, 68),
          shareWidth: shareRect.width,
          shareLeft: shareRect.left,
          articleMaxWidth: articleStyle.maxWidth,
          articleLimit68Px: measureCh(article, 68),
          articleWidth: articleRect.width,
          articleLeft: articleRect.left,
          headingTop: headingRect.top,
          headingBottom: headingRect.bottom,
          articleTop: articleRect.top,
        };
      });

      console.log(
        `[T61 ${label}] layout ${JSON.stringify({
          ...layout,
          shareMaxWidthPx: Number.parseFloat(layout.shareMaxWidth),
          articleMaxWidthPx: Number.parseFloat(layout.articleMaxWidth),
        })}`,
      );

      expect(layout.shareDisplay, 'share section display').toBe('flex');
      expect(layout.shareDirection, 'share section is one column').toBe('column');
      expect(layout.shareMaxWidth, 'share section max-width is bounded').not.toBe('none');
      const shareMaxWidthPx = Number.parseFloat(layout.shareMaxWidth);
      expect(
        Number.isFinite(shareMaxWidthPx),
        `share max-width ${layout.shareMaxWidth} is a length`,
      ).toBe(true);
      expect(shareMaxWidthPx, 'share max-width within 68ch').toBeLessThanOrEqual(
        layout.shareLimit68Px + 0.5,
      );
      expect(layout.shareWidth, 'share rendered width within 68ch').toBeLessThanOrEqual(
        layout.shareLimit68Px + 0.5,
      );

      expect(layout.articleMaxWidth, 'note document max-width is bounded').not.toBe('none');
      const articleMaxWidthPx = Number.parseFloat(layout.articleMaxWidth);
      expect(
        Number.isFinite(articleMaxWidthPx),
        `document max-width ${layout.articleMaxWidth} is a length`,
      ).toBe(true);
      expect(articleMaxWidthPx, 'note document max-width within 68ch').toBeLessThanOrEqual(
        layout.articleLimit68Px + 0.5,
      );
      expect(layout.articleWidth, 'note document rendered width within 68ch').toBeLessThanOrEqual(
        layout.articleLimit68Px + 0.5,
      );

      expect(layout.headingBottom, 'shared note heading has a rendered box').toBeGreaterThan(
        layout.headingTop,
      );
      expect(
        layout.articleTop,
        'note document starts below the section heading in the one column',
      ).toBeGreaterThanOrEqual(layout.headingBottom - 0.5);
      expect(
        Math.abs(layout.articleLeft - layout.shareLeft),
        'note document aligns to the one column',
      ).toBeLessThan(1);

      const overflow = await measureOverflow(page);
      logOverflow(label, 'note', overflow);

      const links = page.locator('main.learner-shell a');
      const linkCount = await links.count();
      expect(linkCount, 'the one http source link rendered').toBe(1);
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
          `[T61 ${label}] link ${JSON.stringify({
            index,
            x: Number(box.x.toFixed(1)),
            width: Number(box.width.toFixed(1)),
            height: Number(box.height.toFixed(1)),
            right: Number((box.x + box.width).toFixed(1)),
          })}`,
        );
      }

      const interactive = page.locator(
        'main.learner-shell button, main.learner-shell input, main.learner-shell select, main.learner-shell textarea',
      );
      expect(await interactive.count(), 'no form control exists on the share surface').toBe(0);
    });

    test('presents the loading state distinctly with tokens before the note document arrives', async ({
      page,
    }) => {
      let releaseLoading: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        releaseLoading = resolve;
      });
      const counts = await stubNoteApi(page, async () => {
        await gate;
        return { status: 200, body: noteView() };
      });
      const viewportWidth = page.viewportSize()?.width ?? 0;
      expect(viewportWidth).toBeGreaterThan(0);

      await page.goto(`/notes/${NOTE_ID}`, { waitUntil: 'domcontentloaded' });
      const loading = page.locator('main.learner-shell p').filter({ hasText: LOADING_TEXT });
      const article = page.getByRole('article', { name: `Note ${NOTE_ID}` });

      try {
        await expect(
          page.getByRole('heading', {
            level: 1,
            name: 'Spatial Classroom Engine — shared note',
          }),
        ).toBeVisible();
        await expect(loading.first(), 'loading paragraph rendered').toBeVisible();
        const loadingCount = await loading.count();
        const tokens = await readTokenColours(page);
        const metrics = await measurePresentation(loading.first());
        console.log(
          `[T61 ${label}] loading ${JSON.stringify({
            loadingCount,
            ...metrics,
          })}`,
        );

        expect(metrics.textLength, 'loading paragraph has text').toBeGreaterThan(0);
        expect(metrics.display, 'loading display').not.toBe('none');
        expect(metrics.visibility, 'loading visibility').not.toBe('hidden');
        expect(metrics.height, 'loading height').toBeGreaterThan(0);
        expect(metrics.width, 'loading width').toBeGreaterThan(0);
        expect(metrics.color, 'loading text uses the muted token').toBe(tokens.muted);
        expect(metrics.color, 'loading text is distinct from body text').not.toBe(tokens.text);
        expect(metrics.backgroundColor, 'loading surface uses the background token').toBe(
          tokens.background,
        );
        expect(metrics.borderLeftStyle, 'loading border style').not.toBe('none');
        expect(metrics.borderLeftWidth, 'loading border width').toBeGreaterThanOrEqual(2);
        expect(metrics.borderLeftColor, 'loading border uses the accent token').toBe(tokens.accent);
        expect(metrics.maxWidth, 'loading max-width is bounded').not.toBe('none');
        const maxWidthPx = Number.parseFloat(metrics.maxWidth);
        expect(Number.isFinite(maxWidthPx), `loading max-width ${metrics.maxWidth}`).toBe(true);
        expect(maxWidthPx, 'loading max-width within 65ch').toBeLessThanOrEqual(
          metrics.limit65Px + 0.5,
        );
        expect(metrics.width, 'loading rendered width within 65ch').toBeLessThanOrEqual(
          metrics.limit65Px + 0.5,
        );
        expect(metrics.left, 'loading left edge').toBeGreaterThanOrEqual(0);
        expect(metrics.right, 'loading right edge within viewport').toBeLessThanOrEqual(
          viewportWidth + 0.5,
        );
      } finally {
        releaseLoading();
      }

      await expect(article, 'note document rendered after loading').toBeVisible();
      const evidence = await measureNonVacuity(page);
      console.log(
        `[T61 ${label}] after-load non-vacuity ${JSON.stringify({ ...evidence, apiStubs: counts })}`,
      );
      expect(evidence.noteArticles, 'note document present after loading').toBe(1);
      expect(
        evidence.noteMarkdownLength,
        'rendered markdown present after loading',
      ).toBeGreaterThan(0);
      expect(evidence.loadingParagraphs, 'loading paragraph gone once the note rendered').toBe(0);
      const overflow = await measureOverflow(page);
      logOverflow(label, 'after-load', overflow);
    });

    test('renders the 404 error alert with tokens and no overflow', async ({ page }) => {
      const counts = await stubNoteApi(page, async () => ({
        status: 404,
        body: errorEnvelope('NOTE_NOT_FOUND', NOT_FOUND_MESSAGE),
      }));
      const viewportWidth = page.viewportSize()?.width ?? 0;
      expect(viewportWidth).toBeGreaterThan(0);

      await page.goto(`/notes/${NOTE_ID}`);
      await page.waitForLoadState('networkidle');
      // Next's route announcer is also role="alert"; scope to the learner surface.
      const surface = page.locator('main.learner-shell');
      const alert = surface.getByRole('alert');
      await expect(alert, '404 alert rendered').toBeVisible();
      await expect(alert).toContainText('NOTE_NOT_FOUND');
      await expect(alert).toContainText(NOT_FOUND_MESSAGE);
      expect(await surface.getByRole('alert').count(), 'one alert in the share surface').toBe(1);
      expect(
        await page.locator('article').count(),
        'no note article when the note is missing',
      ).toBe(0);
      expect(await page.locator('main.learner-shell pre').count(), 'no markdown pre on error').toBe(
        0,
      );

      const tokens = await readTokenColours(page);
      const metrics = await measurePresentation(alert);
      const overflow = await measureOverflow(page);
      console.log(
        `[T61 ${label}] 404 alert ${JSON.stringify({
          ...metrics,
          apiStubs: counts,
          overflow: {
            docScrollWidth: overflow.docScrollWidth,
            docClientWidth: overflow.docClientWidth,
            bodyScrollWidth: overflow.bodyScrollWidth,
            bodyClientWidth: overflow.bodyClientWidth,
            zeroWidthCount: overflow.zeroWidth.length,
          },
        })}`,
      );

      expect(metrics.textLength, 'alert has text').toBeGreaterThan(0);
      expect(metrics.display, 'alert display').not.toBe('none');
      expect(metrics.visibility, 'alert visibility').not.toBe('hidden');
      expect(metrics.height, 'alert height').toBeGreaterThan(0);
      expect(metrics.width, 'alert width').toBeGreaterThan(0);
      expect(metrics.color, 'alert text uses the text token').toBe(tokens.text);
      expect(metrics.backgroundColor, 'alert surface uses the surface token').toBe(tokens.surface);
      expect(
        metrics.backgroundColor,
        'alert surface is distinct from the page background',
      ).not.toBe(tokens.background);
      expect(metrics.borderLeftStyle, 'alert border style').not.toBe('none');
      expect(metrics.borderLeftWidth, 'alert border width').toBeGreaterThanOrEqual(2);
      expect(metrics.borderLeftColor, 'alert border uses the focus token').toBe(tokens.focus);
      expect(metrics.maxWidth, 'alert max-width is bounded').not.toBe('none');
      const maxWidthPx = Number.parseFloat(metrics.maxWidth);
      expect(Number.isFinite(maxWidthPx), `alert max-width ${metrics.maxWidth}`).toBe(true);
      expect(maxWidthPx, 'alert max-width within 65ch').toBeLessThanOrEqual(
        metrics.limit65Px + 0.5,
      );
      expect(metrics.width, 'alert rendered width within 65ch').toBeLessThanOrEqual(
        metrics.limit65Px + 0.5,
      );
      expect(metrics.left, 'alert left edge').toBeGreaterThanOrEqual(0);
      expect(metrics.right, 'alert right edge within viewport').toBeLessThanOrEqual(
        viewportWidth + 0.5,
      );
      expect(counts.notes, 'note GET stubbed once').toBe(1);
      expect(counts.other, 'no unstubbed API call').toBe(0);
      logOverflow(label, '404', overflow);
    });
  });
}

viewportSuite('1280x720', { width: 1280, height: 720 });
viewportSuite('375x812', { width: 375, height: 812 });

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

function documentClassSelectorsIn(css: string): string[] {
  const found: string[] = [];
  for (const selector of ruleSelectors(css)) {
    for (const className of DOCUMENT_CLASS_NAMES) {
      const pattern = new RegExp(`\\.${className}(?![a-zA-Z0-9_-])`);
      if (pattern.test(selector)) {
        found.push(`${selector} (${className})`);
      }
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

function roleRewritesIn(source: string): string[] {
  return [...source.matchAll(/role\s*=\s*"(?:textbox|button|link)"/g)].map((match) => match[0]);
}

test.describe('note share surface source scans', () => {
  test('note-share.module.css exists, uses only learner.css tokens, declares no token and has no raw colour literal', () => {
    const css = readSource(SHARE_MODULE_PATH);
    const declared = declaredTokensIn(readSource(LEARNER_CSS_PATH));
    const refs = varReferencesIn(css);

    expect(refs.length, 'module references learner tokens').toBeGreaterThan(0);
    expect(
      refs.filter((token) => !declared.has(token)),
      'module references only tokens declared in learner.css',
    ).toEqual([]);
    expect(
      refs.filter((token) => !token.startsWith('--learner-')),
      'module every var is a --learner- token',
    ).toEqual([]);
    expect(
      [...declaredTokensIn(css)],
      'module declares no new custom property (P4V-no-new-tokens)',
    ).toEqual([]);
    const selectors = ruleSelectors(css);
    expect(selectors, 'module has a rule for each share shell state').toEqual(
      expect.arrayContaining(['.share', '.loading', '.alert']),
    );

    // Positive controls: the scan catches each planted literal class.
    expect(rawColourLiteralsIn('.x { color: #333; }')).toContain('#333');
    expect(rawColourLiteralsIn('.x { background: rgba(0, 0, 0, 0.1); }').length).toBeGreaterThan(0);
    expect(rawColourLiteralsIn('.x { color: rgb(0, 0, 0); }').length).toBeGreaterThan(0);
    expect(rawColourLiteralsIn('.x { color: hsl(0 0% 0%); }').length).toBeGreaterThan(0);
    expect(rawColourLiteralsIn('.x { color: red; }')).toContain('red');
    expect(rawColourLiteralsIn(css), 'raw colour literals in the module').toEqual([]);
  });

  test('every selector in note-share.module.css is a single class with no bare or scoped element selector', () => {
    const css = readSource(SHARE_MODULE_PATH);

    // Positive controls for both scans.
    expect(unscopedSelectorsIn('p { color: var(--learner-color-text); }')).toEqual(['p']);
    expect(scopedElementSelectorsIn('.share p { color: var(--learner-color-text); }')).toEqual([
      '.share p',
    ]);

    expect(ruleSelectors(css).length, 'module has at least one rule').toBeGreaterThan(0);
    expect(unscopedSelectorsIn(css), 'bare element selectors outside a class').toEqual([]);
    expect(scopedElementSelectorsIn(css), 'class-only selectors in the share module').toEqual([]);
  });

  test('restates no note document rule and renders the document through NoteDocument', () => {
    const css = readSource(SHARE_MODULE_PATH);
    const notesView = readSource(NOTES_VIEW_PATH);
    const share = readSource(SHARE_PATH);
    const page = readSource(PAGE_PATH);
    const documentCss = readSource(DOCUMENT_MODULE_PATH);

    // Positive controls: the scan catches planted document class selectors.
    expect(documentClassSelectorsIn('.document { max-width: 68ch; }')).toEqual([
      '.document (document)',
    ]);
    expect(documentClassSelectorsIn('.claimText { margin: 0; }')).toEqual([
      '.claimText (claimText)',
    ]);
    expect(documentClassSelectorsIn('.share { display: flex; }')).toEqual([]);
    expect(documentClassSelectorsIn(documentCss).length, 'the document module defines them').toBe(
      DOCUMENT_CLASS_NAMES.length,
    );
    expect(
      documentClassSelectorsIn(css),
      'document class selectors restated in the share module',
    ).toEqual([]);
    for (const className of DOCUMENT_CLASS_NAMES) {
      expect(css, `note-share.module.css carries no .${className} selector`).not.toMatch(
        new RegExp(`\\.${className}(?![a-zA-Z0-9_-])`),
      );
    }

    expect(notesView).toContain("import noteStyles from './note-document.module.css';");
    expect(notesView).toContain('export function NoteDocument');
    expect(share).toContain("import { NoteDocument } from './notes-view';");
    expect(share).toContain('<NoteDocument note={note} />');
    expect(share).toContain("import styles from './note-share.module.css';");
    expect(share).toContain('className={styles.share}');
    expect(share).not.toContain('note-document.module.css');
    expect(share).not.toMatch(/noteStyles\./);
    expect(page).toContain("import styles from '@/features/learner/note-share.module.css';");
    expect(page).toContain('className={styles.loading}');
    expect(page).toContain('<NoteShare noteId={noteId} />');
  });

  test('keeps native elements, roles and names unchanged with no appearance: none, aria-hidden or hidden state', () => {
    const css = readSource(SHARE_MODULE_PATH);
    const share = readSource(SHARE_PATH);
    const page = readSource(PAGE_PATH);
    const sources: ReadonlyArray<readonly [string, string]> = [
      ['note-share.module.css', css],
      ['note-share.tsx', share],
      ['notes/[noteId]/page.tsx', page],
    ];

    // Positive controls.
    expect(appearanceNoneIn('.x { appearance: none; }')).toHaveLength(1);
    expect(appearanceNoneIn('.x { appearance:none; }')).toHaveLength(1);
    expect(appearanceNoneIn('.x { color: var(--learner-color-text); }')).toEqual([]);
    expect(hiddenDeclarationsIn('.x { display: none; }')).toHaveLength(1);
    expect(hiddenDeclarationsIn('.x { visibility: hidden; }')).toHaveLength(1);
    expect(ariaHiddenIn('aria-hidden="true"')).toHaveLength(1);
    expect(roleRewritesIn('<div role="button">')).toEqual(['role="button"']);

    for (const [name, source] of sources) {
      expect(appearanceNoneIn(source), `${name} has no appearance: none`).toEqual([]);
      expect(ariaHiddenIn(source), `${name} has no aria-hidden`).toEqual([]);
      expect(roleRewritesIn(source), `${name} rewrites no role`).toEqual([]);
      expect(source, `${name} has no inline style`).not.toContain('style={{');
    }
    expect(css, 'note-share.module.css sets no appearance property').not.toMatch(
      /\bappearance\s*:/,
    );
    expect(hiddenDeclarationsIn(css), 'no display:none or visibility:hidden').toEqual([]);

    expect(share).toContain('<section aria-label="Shared note" className={styles.share}>');
    expect(share).toContain('<h2>Shared note</h2>');
    expect(share).toContain(`<p role="alert" className={styles.alert}>`);
    expect(share).toContain(`<p className={styles.loading}>${LOADING_TEXT}</p>`);
    expect(share).not.toMatch(/<button\b/);
    expect(share).not.toContain('dangerouslySetInnerHTML');
    expect(share).not.toContain('innerHTML');
    expect(page).toContain(
      '<LearnerShell heading={<h1>Spatial Classroom Engine — shared note</h1>}>',
    );
    expect(page).not.toMatch(/<button\b/);
    expect(page).not.toContain('dangerouslySetInnerHTML');
    expect(page).not.toContain('innerHTML');
  });
});

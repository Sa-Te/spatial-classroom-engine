import { readFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// T38B browser evidence for the mounted /player route (docs/TECHNICAL_DESIGN.md
// §19, `P3-visual-proof`, `P3-drift`, `P3-blank-guard`). The spec runs against
// the production build on chromium only: no database, no API, no network beyond
// the page itself.

interface InstantState {
  readonly mode: 'live' | 'instant';
  readonly atMs: number;
  readonly framing: string | null;
}

interface CanvasEvidence {
  readonly width: number;
  readonly height: number;
  readonly drawingBufferWidth: number;
  readonly drawingBufferHeight: number;
}

/**
 * Reads the live canvas from the page. Returns a named reason string while the
 * canvas is missing, unsized, unlaid-out or without a WebGL context; the caller
 * turns that into the `WEBGL_UNAVAILABLE` failure.
 */
async function readCanvasEvidence(page: Page): Promise<CanvasEvidence | string> {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) {
      return 'no <canvas> element is mounted';
    }
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || canvas.width === 0 || canvas.height === 0) {
      return `canvas has zero size (drawing ${canvas.width}x${canvas.height}, layout ${rect.width}x${rect.height})`;
    }
    const webgl2 = canvas.getContext('webgl2');
    const webgl = webgl2 ?? canvas.getContext('webgl');
    if (webgl === null) {
      return 'canvas.getContext("webgl2") and canvas.getContext("webgl") both returned null';
    }
    if (webgl.isContextLost()) {
      return 'the WebGL context is lost';
    }
    if (webgl.drawingBufferWidth === 0 || webgl.drawingBufferHeight === 0) {
      return `the WebGL drawing buffer is zero (${webgl.drawingBufferWidth}x${webgl.drawingBufferHeight})`;
    }
    // R3F sizes the canvas to its container after the first ResizeObserver
    // pass; a canvas still at its 300x150 default is not the final frame.
    const container = canvas.parentElement;
    if (container !== null) {
      const containerRect = container.getBoundingClientRect();
      if (
        Math.abs(rect.width - containerRect.width) > 1 ||
        Math.abs(rect.height - containerRect.height) > 1
      ) {
        return `canvas is not laid out at its container size (canvas ${rect.width}x${rect.height}, container ${containerRect.width}x${containerRect.height})`;
      }
    }
    return {
      width: canvas.width,
      height: canvas.height,
      drawingBufferWidth: webgl.drawingBufferWidth,
      drawingBufferHeight: webgl.drawingBufferHeight,
    };
  });
}

/**
 * Fails with `WEBGL_UNAVAILABLE: <reason>` when no rendered WebGL canvas exists,
 * so a blank canvas can never become a golden. Returns the canvas evidence.
 */
async function assertWebGlCanvas(page: Page): Promise<CanvasEvidence> {
  const deadlineMs = Date.now() + 15_000;
  let lastFailure = 'no <canvas> element is mounted';
  for (;;) {
    const evidence = await readCanvasEvidence(page);
    if (typeof evidence !== 'string') {
      return evidence;
    }
    lastFailure = evidence;
    if (Date.now() >= deadlineMs) {
      throw new Error(`WEBGL_UNAVAILABLE: ${lastFailure}`);
    }
    await page.waitForTimeout(50);
  }
}

/** Waits two animation frames so the renderer has painted the settled canvas. */
async function waitForPaint(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      }),
  );
}

/**
 * Opens /player?at=<atMs>, waits for the typed debug handle and the paused
 * "Resume" control, and returns the store snapshot read from the page.
 */
async function gotoInstant(page: Page, atMs: number): Promise<InstantState> {
  await page.goto(`/player?at=${atMs}`);
  await page.waitForFunction(() => window.__scePlayer !== undefined, undefined, {
    timeout: 15_000,
  });
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
  const state = await page.evaluate(() => {
    const handle = window.__scePlayer;
    if (handle === undefined) {
      throw new Error('window.__scePlayer is missing on the instant route');
    }
    const snapshot = handle.store.getSnapshot();
    return { mode: handle.mode, atMs: snapshot.atMs, framing: snapshot.camera.framing };
  });
  return state;
}

function readGolden(testInfo: TestInfo, name: string): Buffer {
  const path = testInfo.snapshotPath(name);
  const bytes = readFileSync(path);
  expect(bytes.byteLength, `${name} is empty`).toBeGreaterThan(0);
  return bytes;
}

test('renders /player?at=1000 at wideSideProfile and matches the 1000 ms golden', async ({
  page,
}) => {
  const state = await gotoInstant(page, 1_000);
  expect(state.mode).toBe('instant');
  expect(state.atMs).toBe(1_000);
  expect(state.framing).toBe('wideSideProfile');

  const canvas = await assertWebGlCanvas(page);
  expect(canvas.width).toBeGreaterThan(0);
  expect(canvas.drawingBufferWidth).toBeGreaterThan(0);
  await waitForPaint(page);
  await expect(page).toHaveScreenshot('player-at-1000.png');
});

test('renders /player?at=4600 at closeUpFace and matches the 4600 ms golden', async ({ page }) => {
  const state = await gotoInstant(page, 4_600);
  expect(state.mode).toBe('instant');
  expect(state.atMs).toBe(4_600);
  expect(state.framing).toBe('closeUpFace');

  const canvas = await assertWebGlCanvas(page);
  expect(canvas.width).toBeGreaterThan(0);
  expect(canvas.drawingBufferWidth).toBeGreaterThan(0);
  await waitForPaint(page);
  await expect(page).toHaveScreenshot('player-at-4600.png');
});

test('the two instants differ in state and pixels, and the committed goldens differ in bytes', async ({
  page,
}, testInfo) => {
  const firstState = await gotoInstant(page, 1_000);
  expect(firstState.atMs).toBe(1_000);
  expect(firstState.framing).toBe('wideSideProfile');
  await assertWebGlCanvas(page);
  await waitForPaint(page);
  // The golden matcher retries until the painted frame matches; a raw
  // screenshot right after two rAFs can still catch a blank canvas on a slow
  // SwiftShader CI run, making both raw buffers identical.
  await expect(page).toHaveScreenshot('player-at-1000.png');
  const firstBuffer = await page.screenshot();

  const secondState = await gotoInstant(page, 4_600);
  expect(secondState.atMs).toBe(4_600);
  expect(secondState.framing).toBe('closeUpFace');
  await assertWebGlCanvas(page);
  await waitForPaint(page);
  await expect(page).toHaveScreenshot('player-at-4600.png');
  const secondBuffer = await page.screenshot();

  // T33: the two instants name two different framings, so a constant world or
  // one reused golden cannot satisfy both.
  expect(secondState.framing).not.toBe(firstState.framing);
  expect(Buffer.compare(firstBuffer, secondBuffer)).not.toBe(0);

  const firstGolden = readGolden(testInfo, 'player-at-1000.png');
  const secondGolden = readGolden(testInfo, 'player-at-4600.png');
  expect(Buffer.compare(firstGolden, secondGolden)).not.toBe(0);
});

test('live playback records 12 cues on the 3D page with worst-case drift within 50 ms', async ({
  page,
}, testInfo) => {
  await page.goto('/player');
  await page.waitForFunction(() => window.__scePlayer?.mode === 'live', undefined, {
    timeout: 15_000,
  });
  // Prove the drift is measured on the rendered 3D page, not a renderer-free loop.
  const canvas = await assertWebGlCanvas(page);
  expect(canvas.drawingBufferWidth).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Play' }).click();
  await page.waitForFunction(
    () => {
      const handle = window.__scePlayer;
      if (handle === undefined) {
        return false;
      }
      return handle.drift().cues.length === 12 && handle.store.getSnapshot().atMs >= 10_900;
    },
    undefined,
    { timeout: 40_000, polling: 100 },
  );

  const report = await page.evaluate(() => {
    const handle = window.__scePlayer;
    if (handle === undefined) {
      throw new Error('window.__scePlayer is missing after playback');
    }
    return handle.drift();
  });

  const worstCaseDriftMs = report.worstCaseDriftMs;
  console.log('[T38B] worstCaseDriftMs', worstCaseDriftMs, 'cues', report.cues.length);
  testInfo.annotations.push({
    type: 'worstCaseDriftMs',
    description: String(worstCaseDriftMs),
  });
  testInfo.annotations.push({ type: 'cueCount', description: String(report.cues.length) });
  testInfo.annotations.push({ type: 'driftSurface', description: '3d-page' });

  expect(report.cues).toHaveLength(12);
  expect(Number.isFinite(worstCaseDriftMs)).toBe(true);
  expect(worstCaseDriftMs).toBeLessThanOrEqual(50);
  expect(worstCaseDriftMs).toBe(Math.max(...report.cues.map((cue) => cue.driftMs)));
  expect(new Set(report.cues.map((cue) => cue.cueId)).size).toBe(12);

  const firstCue = report.cues[0];
  if (firstCue === undefined) {
    throw new Error('the drift report recorded no first cue');
  }
  expect(Object.keys(firstCue).sort()).toEqual(['appliedAtMs', 'cueId', 'driftMs', 'intendedMs']);
  expect(typeof firstCue.cueId).toBe('string');
  expect(firstCue.driftMs).toBe(firstCue.appliedAtMs - firstCue.intendedMs);
  for (const cue of report.cues) {
    expect(Number.isFinite(cue.intendedMs)).toBe(true);
    expect(Number.isFinite(cue.appliedAtMs)).toBe(true);
    expect(cue.driftMs).toBe(cue.appliedAtMs - cue.intendedMs);
    expect(cue.driftMs).toBeGreaterThanOrEqual(0);
  }
});

// T57 layout evidence (docs/TECHNICAL_DESIGN.md §19): the 3D canvas fills a
// 16:9 stage, the page stays free of horizontal overflow, and the controls sit
// below the stage with readable narration, 44 px targets and a visible focus
// outline. The skill/layout measurements are read from the rendered page.

test('sizes the 3D canvas to a 16:9 stage and keeps the page free of horizontal overflow', async ({
  page,
}) => {
  const state = await gotoInstant(page, 1_000);
  expect(state.mode).toBe('instant');
  const canvas = await assertWebGlCanvas(page);
  expect(canvas.drawingBufferWidth).toBeGreaterThan(0);

  const geometry = await page.evaluate(() => {
    const element = document.querySelector('canvas');
    if (!(element instanceof HTMLCanvasElement)) {
      throw new Error('no <canvas> element is mounted');
    }
    const rect = element.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
    };
  });

  expect(geometry.width).toBeGreaterThanOrEqual(1200);
  expect(geometry.height).toBeGreaterThanOrEqual(675);
  expect(Math.abs(geometry.width / geometry.height - 16 / 9)).toBeLessThan(0.02);
  expect(geometry.docScrollWidth).toBeLessThanOrEqual(geometry.docClientWidth);
  expect(geometry.bodyScrollWidth).toBeLessThanOrEqual(geometry.bodyClientWidth);
});

test('puts readable controls below the stage with 44 px targets and a visible focus outline', async ({
  page,
}) => {
  const state = await gotoInstant(page, 1_000);
  expect(state.mode).toBe('instant');
  await assertWebGlCanvas(page);

  const metrics = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) {
      throw new Error('no <canvas> element is mounted');
    }
    const section = document.querySelector('section[aria-label="Lesson player"]');
    if (!(section instanceof HTMLElement)) {
      throw new Error('no Lesson player section');
    }
    const narration = section.querySelector('p');
    if (!(narration instanceof HTMLElement)) {
      throw new Error('no narration paragraph');
    }
    const narrationStyle = getComputedStyle(narration);
    const narrationRect = narration.getBoundingClientRect();
    const buttons = Array.from(section.querySelectorAll('button')).map((button) => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
    const range = section.querySelector('input[type="range"]');
    if (!(range instanceof HTMLElement)) {
      throw new Error('no range control');
    }
    const rangeRect = range.getBoundingClientRect();
    return {
      stageBottom: canvas.getBoundingClientRect().bottom,
      controlsTop: section.getBoundingClientRect().top,
      narration: {
        width: narrationRect.width,
        maxWidth: narrationStyle.maxWidth,
        fontSize: parseFloat(narrationStyle.fontSize),
        lineHeightRatio:
          parseFloat(narrationStyle.lineHeight) / parseFloat(narrationStyle.fontSize),
      },
      buttons,
      range: { width: rangeRect.width, height: rangeRect.height },
    };
  });

  expect(metrics.controlsTop).toBeGreaterThanOrEqual(metrics.stageBottom);
  expect(metrics.narration.maxWidth).not.toBe('none');
  expect(metrics.narration.width).toBeLessThanOrEqual(720);
  expect(metrics.narration.fontSize).toBeGreaterThanOrEqual(16);
  expect(metrics.narration.lineHeightRatio).toBeGreaterThanOrEqual(1.4);
  expect(metrics.buttons.length).toBeGreaterThan(0);
  for (const button of metrics.buttons) {
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.height).toBeGreaterThanOrEqual(44);
  }
  expect(metrics.range.width).toBeGreaterThanOrEqual(44);
  expect(metrics.range.height).toBeGreaterThanOrEqual(44);

  // Keyboard focus must show an outline on every control in the panel.
  const focusStops: Array<{
    tag: string;
    outlineStyle: string;
    outlineWidth: number;
    outlineOffset: number;
  }> = [];
  for (let attempt = 0; attempt < 8 && focusStops.length < 3; attempt += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) {
        return null;
      }
      if (element.closest('section[aria-label="Lesson player"]') === null) {
        return null;
      }
      const style = getComputedStyle(element);
      return {
        tag: element.tagName,
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
        outlineOffset: parseFloat(style.outlineOffset),
      };
    });
    if (stop !== null) {
      focusStops.push(stop);
    }
  }

  expect(focusStops).toHaveLength(3);
  for (const stop of focusStops) {
    expect(stop.outlineStyle).not.toBe('none');
    expect(stop.outlineWidth).toBeGreaterThanOrEqual(2);
    expect(stop.outlineOffset).toBeGreaterThanOrEqual(2);
  }
});

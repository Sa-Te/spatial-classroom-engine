import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// T59 browser and source evidence for /start (docs/TECHNICAL_DESIGN.md §19,
// P4V-surface-css, P4V-layout-spec, P4V-native-controls, P4V-test-integrity).
// The layout assertions run against the production build at 1280x720 and
// 375x812; the source scans read the surface files from disk so the token,
// selector and native-control rules are enforced without a new vitest file.

const WEB_ROOT = process.cwd();
const MODULE_PATH = join(WEB_ROOT, 'src/features/learner/learner-entry.module.css');
const ENTRY_PATH = join(WEB_ROOT, 'src/features/learner/learner-entry.tsx');
const PAGE_PATH = join(WEB_ROOT, 'src/app/start/page.tsx');
const AGE_GATE_PATH = join(WEB_ROOT, 'src/features/learner/age-gate.tsx');
const LEARNER_CSS_PATH = join(WEB_ROOT, 'src/features/learner/learner.css');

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

function selectTagCount(source: string): number {
  return (source.match(/<select\b/g) ?? []).length;
}

async function openStart(page: Page): Promise<void> {
  await page.goto('/start');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('form', { name: 'Learner entry' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Teacher (optional)' })).toBeVisible();
}

function viewportSuite(
  label: string,
  viewport: { width: number; height: number },
  expectedGridTracks: 1 | 2,
): void {
  test.describe(`start surface at ${label}`, () => {
    test.use({ viewport });

    test('keeps horizontal overflow at zero and gives every surface element a non-zero width', async ({
      page,
    }) => {
      await openStart(page);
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
          // A native closed <select> reports 0 for its <option> children; they
          // are not layout boxes of the surface.
          if (element.tagName === 'OPTION') {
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

      expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.docClientWidth);
      expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.bodyClientWidth);
      expect(metrics.zeroWidth).toEqual([]);
    });

    test('keeps every control and the status region inside the viewport width', async ({
      page,
    }) => {
      await openStart(page);
      const viewportWidth = page.viewportSize()?.width ?? 0;
      expect(viewportWidth).toBeGreaterThan(0);

      const controls: ReadonlyArray<readonly [string, ReturnType<Page['getByRole']>]> = [
        ['Topic', page.getByRole('textbox', { name: 'Topic' })],
        ['Reading level', page.getByRole('combobox', { name: 'Reading level' })],
        ['Prior knowledge', page.getByRole('combobox', { name: 'Prior knowledge' })],
        ['Pace', page.getByRole('combobox', { name: 'Pace' })],
        ['Teacher (optional)', page.getByRole('combobox', { name: 'Teacher (optional)' })],
        ['16+ checkbox', page.getByRole('checkbox', { name: 'I confirm I am 16 or older.' })],
        ['Start session', page.getByRole('button', { name: 'Start session' })],
      ];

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
      }

      const checkbox = page.getByRole('checkbox', { name: 'I confirm I am 16 or older.' });
      await checkbox.check();
      await expect(checkbox).toBeChecked();

      const status = page.getByRole('status');
      await expect(status).toBeVisible();
      const statusBox = await status.boundingBox();
      expect(statusBox, 'status region has a bounding box').not.toBeNull();
      if (statusBox !== null) {
        expect(statusBox.x, 'status left edge').toBeGreaterThanOrEqual(0);
        expect(statusBox.width, 'status width').toBeGreaterThan(0);
        expect(statusBox.height, 'status height').toBeGreaterThan(0);
        expect(statusBox.x + statusBox.width, 'status right edge').toBeLessThanOrEqual(
          viewportWidth + 0.5,
        );
      }
    });

    test('places every label above its control with at least a 24px label target', async ({
      page,
    }) => {
      await openStart(page);
      const pairs = await page.evaluate(() => {
        const ids = [
          'entry-topic',
          'entry-reading-level',
          'entry-prior-knowledge',
          'entry-pace',
          'entry-teacher',
          'age-gate-accepted',
        ];
        return ids.map((id) => {
          const control = document.getElementById(id);
          if (!(control instanceof HTMLElement)) {
            throw new Error(`missing control ${id}`);
          }
          const label =
            control instanceof HTMLInputElement || control instanceof HTMLSelectElement
              ? control.labels?.[0]
              : undefined;
          if (!(label instanceof HTMLLabelElement)) {
            throw new Error(`missing label for ${id}`);
          }
          const labelRect = label.getBoundingClientRect();
          const controlRect = control.getBoundingClientRect();
          return {
            id,
            labelHeight: labelRect.height,
            labelWidth: labelRect.width,
            labelBottom: labelRect.bottom,
            controlTop: controlRect.top,
          };
        });
      });

      for (const pair of pairs) {
        expect(pair.labelHeight, `${pair.id} label height`).toBeGreaterThanOrEqual(24);
        expect(pair.labelWidth, `${pair.id} label width`).toBeGreaterThanOrEqual(24);
        expect(
          pair.controlTop,
          `${pair.id} label bottom ${pair.labelBottom} must sit above control top ${pair.controlTop}`,
        ).toBeGreaterThanOrEqual(pair.labelBottom - 0.5);
      }
    });

    test(`lays the three audience fields out as ${expectedGridTracks} column(s)`, async ({
      page,
    }) => {
      await openStart(page);
      const grid = await page.evaluate(() => {
        const reading = document.getElementById('entry-reading-level');
        const field = reading?.parentElement;
        const container = field?.parentElement;
        if (!(container instanceof HTMLElement)) {
          throw new Error('no field grid container');
        }
        const style = getComputedStyle(container);
        const tracks = style.gridTemplateColumns.split(' ').filter((token) => token !== '');
        const children = Array.from(container.children).map((child) => {
          const rect = child.getBoundingClientRect();
          return { top: rect.top, left: rect.left };
        });
        return { display: style.display, trackCount: tracks.length, children };
      });

      expect(grid.display, 'field grid display').toBe('grid');
      expect(grid.trackCount, 'field grid column count').toBe(expectedGridTracks);
      expect(grid.children).toHaveLength(3);

      const [first, second] = grid.children;
      if (first !== undefined && second !== undefined) {
        if (expectedGridTracks === 1) {
          expect(second.top, 'second field starts below the first').toBeGreaterThan(first.top);
          expect(Math.abs(second.left - first.left), 'single column left alignment').toBeLessThan(
            1,
          );
        } else {
          expect(Math.abs(second.top - first.top), 'two columns share a row').toBeLessThan(1);
          expect(second.left, 'second column sits right of the first').toBeGreaterThan(first.left);
        }
      }
    });

    test('bounds the 16+ statement and helper text to at most 65ch', async ({ page }) => {
      await openStart(page);
      const measures = await page.evaluate(() => {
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
        const prefixes = [
          ['statement', 'Age band: 16+.'],
          ['gateHelper', 'The age gate is an attestation'],
          ['intro', 'Pick a topic and an audience'],
        ] as const;
        return prefixes.map(([name, prefix]) => {
          const paragraph = Array.from(document.querySelectorAll('p')).find((element) =>
            (element.textContent ?? '').trim().startsWith(prefix),
          );
          if (!(paragraph instanceof HTMLElement)) {
            throw new Error(`missing paragraph ${name}`);
          }
          const style = getComputedStyle(paragraph);
          const limit = measureCh(paragraph, 65);
          const rect = paragraph.getBoundingClientRect();
          return { name, maxWidth: style.maxWidth, limit, width: rect.width };
        });
      });

      for (const row of measures) {
        expect(row.maxWidth, `${row.name} max-width`).not.toBe('none');
        const maxWidthPx = Number.parseFloat(row.maxWidth);
        expect(Number.isFinite(maxWidthPx), `${row.name} max-width ${row.maxWidth}`).toBe(true);
        expect(maxWidthPx, `${row.name} max-width within 65ch`).toBeLessThanOrEqual(
          row.limit + 0.5,
        );
        expect(row.width, `${row.name} rendered width within 65ch`).toBeLessThanOrEqual(
          row.limit + 0.5,
        );
      }
    });

    test('draws the token focus ring on keyboard focus and makes disabled submit distinguishable without colour', async ({
      page,
    }) => {
      await openStart(page);
      const tokenColours = await page.evaluate(() => {
        function tokenColour(token: string): string {
          const probe = document.createElement('span');
          probe.style.color = `var(${token})`;
          probe.style.position = 'absolute';
          document.body.appendChild(probe);
          const colour = getComputedStyle(probe).color;
          probe.remove();
          return colour;
        }
        return { focus: tokenColour('--learner-color-focus') };
      });

      const submit = page.getByRole('button', { name: 'Start session' });
      await expect(submit).toBeDisabled();
      const disabledStyle = await submit.evaluate((element) => {
        const style = getComputedStyle(element);
        return { opacity: style.opacity, cursor: style.cursor };
      });

      await page.keyboard.press('Tab');
      const stops: Array<{
        id: string;
        tag: string;
        outlineStyle: string;
        outlineWidth: number;
        outlineOffset: number;
        outlineColor: string;
      }> = [];

      async function recordStop(): Promise<{
        id: string;
        tag: string;
        outlineStyle: string;
        outlineWidth: number;
        outlineOffset: number;
        outlineColor: string;
      } | null> {
        return page.evaluate(() => {
          const active = document.activeElement;
          if (!(active instanceof HTMLElement)) {
            return null;
          }
          const style = getComputedStyle(active);
          return {
            id: active.id,
            tag: active.tagName,
            outlineStyle: style.outlineStyle,
            outlineWidth: Number.parseFloat(style.outlineWidth),
            outlineOffset: Number.parseFloat(style.outlineOffset),
            outlineColor: style.outlineColor,
          };
        });
      }

      let stop = await recordStop();
      expect(stop?.id, 'first Tab stop is the Topic input').toBe('entry-topic');
      if (stop !== null) {
        stops.push(stop);
      }

      for (let attempt = 0; attempt < 8; attempt += 1) {
        await page.keyboard.press('Tab');
        stop = await recordStop();
        if (stop === null) {
          continue;
        }
        stops.push(stop);
        if (stop.id === 'age-gate-accepted') {
          break;
        }
      }
      expect(stops[stops.length - 1]?.id, 'Tab reaches the checkbox').toBe('age-gate-accepted');

      await page.keyboard.press('Space');
      const checkbox = page.getByRole('checkbox', { name: 'I confirm I am 16 or older.' });
      await expect(checkbox).toBeChecked();
      await expect(submit).toBeEnabled();
      await page.keyboard.press('Tab');
      stop = await recordStop();
      expect(stop?.tag, 'Tab reaches the enabled submit button').toBe('BUTTON');
      if (stop !== null) {
        stops.push(stop);
      }

      for (const focusStop of stops) {
        expect(focusStop.outlineStyle, `${focusStop.tag}#${focusStop.id} outline style`).not.toBe(
          'none',
        );
        expect(focusStop.outlineWidth, `${focusStop.tag}#${focusStop.id} outline width`).toBe(2);
        expect(
          focusStop.outlineOffset,
          `${focusStop.tag}#${focusStop.id} outline offset`,
        ).toBeGreaterThanOrEqual(2);
        expect(
          focusStop.outlineColor,
          `${focusStop.tag}#${focusStop.id} outline uses --learner-color-focus`,
        ).toBe(tokenColours.focus);
      }

      const enabledStyle = await submit.evaluate((element) => {
        const style = getComputedStyle(element);
        return { opacity: style.opacity, cursor: style.cursor };
      });
      expect(
        Number(disabledStyle.opacity),
        'disabled opacity differs from enabled opacity',
      ).toBeLessThan(Number(enabledStyle.opacity));
      expect(disabledStyle.cursor, 'disabled cursor is not-allowed').toBe('not-allowed');
      expect(enabledStyle.cursor, 'enabled cursor is not not-allowed').not.toBe('not-allowed');

      const submitBox = await submit.boundingBox();
      expect(submitBox, 'submit has a bounding box').not.toBeNull();
      if (submitBox !== null) {
        expect(submitBox.width, 'submit width target').toBeGreaterThanOrEqual(24);
        expect(submitBox.height, 'submit height target').toBeGreaterThanOrEqual(24);
      }
    });

    test('presents the empty status and the error alert distinctly with tokens and without hiding them', async ({
      page,
    }) => {
      await openStart(page);
      const tokenColours = await page.evaluate(() => {
        function tokenColour(token: string): string {
          const probe = document.createElement('span');
          probe.style.color = `var(${token})`;
          probe.style.position = 'absolute';
          document.body.appendChild(probe);
          const colour = getComputedStyle(probe).color;
          probe.remove();
          return colour;
        }
        return {
          accent: tokenColour('--learner-color-accent'),
          focus: tokenColour('--learner-color-focus'),
          muted: tokenColour('--learner-color-muted'),
          text: tokenColour('--learner-color-text'),
        };
      });

      const checkbox = page.getByRole('checkbox', { name: 'I confirm I am 16 or older.' });
      await checkbox.check();
      await expect(checkbox).toBeChecked();

      const surface = page.locator('main.learner-shell');
      const status = surface.getByRole('status');
      await expect(status).toBeVisible();
      const statusMetrics = await status.evaluate((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          display: style.display,
          visibility: style.visibility,
          borderLeftStyle: style.borderLeftStyle,
          borderLeftWidth: Number.parseFloat(style.borderLeftWidth),
          borderLeftColor: style.borderLeftColor,
          color: style.color,
          height: rect.height,
          width: rect.width,
          text: (element.textContent ?? '').trim(),
        };
      });
      expect(statusMetrics.text, 'status is still empty after ticking only').toBe('');
      expect(statusMetrics.display, 'status display').not.toBe('none');
      expect(statusMetrics.visibility, 'status visibility').not.toBe('hidden');
      expect(statusMetrics.height, 'empty status keeps a visible box').toBeGreaterThan(0);
      expect(statusMetrics.width, 'empty status keeps a visible width').toBeGreaterThan(0);
      expect(statusMetrics.borderLeftStyle, 'status border style').not.toBe('none');
      expect(statusMetrics.borderLeftWidth, 'status border width').toBeGreaterThanOrEqual(2);
      expect(statusMetrics.borderLeftColor, 'status border uses accent token').toBe(
        tokenColours.accent,
      );
      expect(statusMetrics.color, 'status text uses muted token').toBe(tokenColours.muted);

      await page.getByRole('button', { name: 'Start session' }).click();
      // Next's route announcer is also role="alert"; scope to the learner surface.
      const alert = surface.getByRole('alert');
      await expect(alert).toBeVisible({ timeout: 10_000 });
      const alertMetrics = await alert.evaluate((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          display: style.display,
          visibility: style.visibility,
          borderLeftStyle: style.borderLeftStyle,
          borderLeftWidth: Number.parseFloat(style.borderLeftWidth),
          borderLeftColor: style.borderLeftColor,
          color: style.color,
          height: rect.height,
          width: rect.width,
          right: rect.right,
        };
      });
      expect(alertMetrics.display, 'alert display').not.toBe('none');
      expect(alertMetrics.visibility, 'alert visibility').not.toBe('hidden');
      expect(alertMetrics.height, 'alert height').toBeGreaterThan(0);
      expect(alertMetrics.width, 'alert width').toBeGreaterThan(0);
      expect(alertMetrics.borderLeftStyle, 'alert border style').not.toBe('none');
      expect(alertMetrics.borderLeftWidth, 'alert border width').toBeGreaterThanOrEqual(2);
      expect(alertMetrics.borderLeftColor, 'alert border uses focus token').toBe(
        tokenColours.focus,
      );
      expect(alertMetrics.color, 'alert text uses text token').toBe(tokenColours.text);
      const viewportWidth = page.viewportSize()?.width ?? 0;
      expect(alertMetrics.right, 'alert right edge within viewport').toBeLessThanOrEqual(
        viewportWidth + 0.5,
      );
    });
  });
}

viewportSuite('1280x720', { width: 1280, height: 720 }, 2);
viewportSuite('375x812', { width: 375, height: 812 }, 1);

test.describe('start surface source scans', () => {
  test('the CSS module exists, references only tokens declared in learner.css, and has no raw colour literal', () => {
    const css = readSource(MODULE_PATH);
    const learnerCss = readSource(LEARNER_CSS_PATH);
    const declared = declaredTokensIn(learnerCss);
    const refs = varReferencesIn(css);

    expect(refs.length, 'module references learner tokens').toBeGreaterThan(0);
    expect(
      refs.filter((name) => !declared.has(name)),
      'every var(--…) reference is declared in learner.css',
    ).toEqual([]);
    expect(css, 'focus ring consumes the focus token').toMatch(
      /var\(--learner-(?:focus-ring|color-focus)\)/,
    );

    expect(rawColourLiteralsIn('.x { color: #333; }')).toContain('#333');
    expect(rawColourLiteralsIn('.x { background: rgba(0, 0, 0, 0.1); }').length).toBeGreaterThan(0);
    expect(rawColourLiteralsIn('.x { color: hsl(0 0% 0%); }').length).toBeGreaterThan(0);
    expect(rawColourLiteralsIn('.x { color: red; }')).toContain('red');
    expect(rawColourLiteralsIn(css), 'raw colour literals in the module').toEqual([]);
  });

  test('every selector is scoped under a class and scoped element selectors stay inside the age-gate wrapper', () => {
    const css = readSource(MODULE_PATH);

    expect(unscopedSelectorsIn('button { color: var(--learner-color-text); }')).toEqual(['button']);
    expect(unscopedSelectorsIn(css), 'bare element selectors outside a class').toEqual([]);

    expect(scopedElementSelectorsIn('.field label { color: var(--learner-color-text); }')).toEqual([
      '.field label',
    ]);
    expect(scopedElementSelectorsIn('.gate label { color: var(--learner-color-text); }')).toEqual([
      '.gate label',
    ]);
    const scoped = scopedElementSelectorsIn(css);
    expect(scoped.length, 'age-gate internals are reached through .gate').toBeGreaterThan(0);
    for (const selector of scoped) {
      expect(
        selector,
        'element selectors are allowed only inside the .gate wrapper for out-of-scope age-gate.tsx',
      ).toMatch(/^\.gate\s/);
    }
  });

  test('keeps native control kinds, no appearance: none, no aria-hidden and no hidden status/alert declaration', () => {
    const css = readSource(MODULE_PATH);
    const entry = readSource(ENTRY_PATH);
    const page = readSource(PAGE_PATH);
    const ageGate = readSource(AGE_GATE_PATH);
    const sources: ReadonlyArray<readonly [string, string]> = [
      ['learner-entry.module.css', css],
      ['learner-entry.tsx', entry],
      ['start/page.tsx', page],
      ['age-gate.tsx', ageGate],
    ];

    expect(appearanceNoneIn('.x { appearance: none; }')).toHaveLength(1);
    expect(appearanceNoneIn('.x { appearance:none; }')).toHaveLength(1);
    expect(appearanceNoneIn('.x { color: var(--learner-color-text); }')).toEqual([]);
    for (const [name, source] of sources) {
      expect(appearanceNoneIn(source), `${name} has no appearance: none`).toEqual([]);
      expect(ariaHiddenIn(source), `${name} has no aria-hidden`).toEqual([]);
    }

    expect(selectTagCount('<select>')).toBe(1);
    expect(selectTagCount(entry), 'four native selects in the entry').toBe(4);
    expect(
      selectTagCount(entry.replace('<select', '<button type="button"')),
      'planted rewrite detected',
    ).toBe(3);
    expect(entry).toContain('type="text"');
    expect(entry).toContain('type="submit"');
    expect(entry).not.toContain('type="button"');
    expect(ageGate).toContain('type="checkbox"');
    expect(ageGate).not.toContain('type="text"');
    expect(selectTagCount(ageGate), 'age gate adds no select').toBe(0);

    expect(hiddenDeclarationsIn('.x { display: none; }')).toHaveLength(1);
    expect(hiddenDeclarationsIn('.x { visibility: hidden; }')).toHaveLength(1);
    expect(hiddenDeclarationsIn(css), 'no display:none or visibility:hidden').toEqual([]);
  });
});

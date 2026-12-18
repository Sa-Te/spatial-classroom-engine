import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The learner token contract (docs/TECHNICAL_DESIGN.md §19, P4V-tokens,
// P4V-goldens). This test reads learner.css from disk, parses the :root
// custom properties and computes every foreground/background contrast ratio
// from the parsed hex values with the WCAG relative luminance formula. No
// contrast table is hardcoded, so a pair added without a comment is still
// measured. The source scan also proves every element rule stays scoped under
// .learner-shell, which the player route never renders.

const WEB_ROOT = process.cwd();
const LEARNER_CSS = join(WEB_ROOT, 'src/features/learner/learner.css');

interface TokenDeclaration {
  value: string;
  comment: string;
}

interface CssRule {
  selector: string;
  body: string;
}

const REQUIRED_COLOURS = [
  'background',
  'surface',
  'text',
  'muted',
  'accent',
  'border',
  'focus',
] as const;
const BACKGROUND_COLOURS = new Set(['background', 'surface']);
const UI_COLOURS = new Set(['border', 'focus']);

function readLearnerCss(): string {
  return existsSync(LEARNER_CSS) ? readFileSync(LEARNER_CSS, 'utf8') : '';
}

function parseRootTokens(css: string): Map<string, TokenDeclaration> {
  const tokens = new Map<string, TokenDeclaration>();
  const root = /:root\s*\{([\s\S]*?)\}/.exec(css);
  if (root === null) {
    return tokens;
  }
  const block = root[1] ?? '';
  const declaration = /(--learner-[a-z0-9-]+)\s*:\s*([^;]+);(?:\s*\/\*\s*([\s\S]*?)\s*\*\/)?/g;
  for (const match of block.matchAll(declaration)) {
    const name = match[1];
    if (name === undefined) {
      continue;
    }
    tokens.set(name, {
      value: (match[2] ?? '').trim(),
      comment: (match[3] ?? '').trim(),
    });
  }
  return tokens;
}

function colourTokens(tokens: Map<string, TokenDeclaration>): Map<string, TokenDeclaration> {
  const colours = new Map<string, TokenDeclaration>();
  for (const [name, declaration] of tokens) {
    if (name.startsWith('--learner-color-')) {
      colours.set(name.slice('--learner-color-'.length), declaration);
    }
  }
  return colours;
}

function parseHex(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  const red = match?.[1];
  const green = match?.[2];
  const blue = match?.[3];
  if (red === undefined || green === undefined || blue === undefined) {
    throw new Error(`not a six-digit hex colour: ${hex}`);
  }
  return [Number.parseInt(red, 16), Number.parseInt(green, 16), Number.parseInt(blue, 16)];
}

function channelLuminance(channel: number): number {
  const sRgb = channel / 255;
  return sRgb <= 0.03928 ? sRgb / 12.92 : ((sRgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const [red, green, blue] = parseHex(hex);
  return (
    0.2126 * channelLuminance(red) +
    0.7152 * channelLuminance(green) +
    0.0722 * channelLuminance(blue)
  );
}

function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const first = relativeLuminance(foregroundHex);
  const second = relativeLuminance(backgroundHex);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function lengthToPx(value: string): number {
  const match = /^(\d*\.?\d+)(rem|px)$/.exec(value.trim());
  const amount = match?.[1];
  const unit = match?.[2];
  if (amount === undefined || unit === undefined) {
    throw new Error(`not a rem or px length: ${value}`);
  }
  return unit === 'rem' ? Number(amount) * 16 : Number(amount);
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function rulesOf(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const source = stripComments(css);
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf('{', cursor);
    if (open === -1) {
      break;
    }
    const selector = source.slice(cursor, open).trim();
    let depth = 1;
    let index = open + 1;
    while (index < source.length && depth > 0) {
      if (source[index] === '{') {
        depth += 1;
      } else if (source[index] === '}') {
        depth -= 1;
      }
      index += 1;
    }
    rules.push({ selector, body: source.slice(open + 1, index - 1) });
    cursor = index;
  }
  return rules;
}

function unscopedSelectors(css: string): string[] {
  const violations: string[] = [];
  for (const rule of rulesOf(css)) {
    if (rule.selector === ':root') {
      continue;
    }
    if (rule.selector.startsWith('@')) {
      violations.push(rule.selector);
      continue;
    }
    for (const part of rule.selector.split(',')) {
      const selector = part.trim();
      if (!/^\.learner-shell(?=$|[\s:.[>+~])/.test(selector)) {
        violations.push(selector);
      }
    }
  }
  return violations;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

describe('learner design tokens', () => {
  it('defines the required colour, type, spacing, radius and focus-ring tokens on :root', () => {
    const tokens = parseRootTokens(readLearnerCss());

    for (const colour of REQUIRED_COLOURS) {
      const token = tokens.get(`--learner-color-${colour}`);
      expect(token, `--learner-color-${colour}`).toBeDefined();
      expect(token?.value, `--learner-color-${colour}`).toMatch(/^#[0-9a-f]{6}$/i);
    }

    const sizeTokens = [...tokens.keys()].filter((name) => /^--learner-font-size-\d+$/.test(name));
    const lineHeightTokens = [...tokens.keys()].filter((name) =>
      /^--learner-line-height-\d+$/.test(name),
    );
    expect(sizeTokens).toHaveLength(4);
    expect(lineHeightTokens).toHaveLength(4);

    let previousSizePx = 0;
    for (const step of [1, 2, 3, 4]) {
      const size = tokens.get(`--learner-font-size-${step}`);
      const lineHeight = tokens.get(`--learner-line-height-${step}`);
      expect(size, `--learner-font-size-${step}`).toBeDefined();
      expect(lineHeight, `--learner-line-height-${step}`).toBeDefined();
      const sizePx = lengthToPx(size?.value ?? '');
      expect(sizePx, `--learner-font-size-${step}`).toBeGreaterThan(previousSizePx);
      previousSizePx = sizePx;
      expect(Number(lineHeight?.value), `--learner-line-height-${step}`).toBeGreaterThanOrEqual(1);
    }

    const spaceTokens = [...tokens.keys()]
      .filter((name) => /^--learner-space-\d+$/.test(name))
      .sort();
    expect(spaceTokens.length).toBeGreaterThanOrEqual(4);
    let previousSpacePx = 0;
    for (const name of spaceTokens) {
      const spacePx = lengthToPx(tokens.get(name)?.value ?? '');
      expect(spacePx, name).toBeGreaterThan(previousSpacePx);
      previousSpacePx = spacePx;
    }

    const radiusTokens = [...tokens.keys()].filter((name) => /^--learner-radius/.test(name));
    expect(radiusTokens).toEqual(['--learner-radius']);
    expect(lengthToPx(tokens.get('--learner-radius')?.value ?? '')).toBeGreaterThan(0);

    const focusRingTokens = [...tokens.keys()].filter((name) => /focus-ring/.test(name));
    expect(focusRingTokens).toEqual(['--learner-focus-ring']);
    expect(tokens.get('--learner-focus-ring')?.value).toMatch(
      /^2px solid var\(--learner-color-focus\)$/,
    );
  });

  it('computes >= 4.5 for every text pair and >= 3.0 for every UI pair from the parsed hex', () => {
    const colours = colourTokens(parseRootTokens(readLearnerCss()));
    const background = colours.get('background')?.value ?? '';
    const surface = colours.get('surface')?.value ?? '';
    expect(background, '--learner-color-background').toMatch(/^#[0-9a-f]{6}$/i);
    expect(surface, '--learner-color-surface').toMatch(/^#[0-9a-f]{6}$/i);

    const backgrounds = [
      ['background', background],
      ['surface', surface],
    ] as const;

    for (const [name, declaration] of colours) {
      if (BACKGROUND_COLOURS.has(name)) {
        continue;
      }
      const threshold = UI_COLOURS.has(name) ? 3 : 4.5;
      for (const [backgroundName, backgroundHex] of backgrounds) {
        const ratio = contrastRatio(declaration.value, backgroundHex);
        expect(
          ratio,
          `--learner-color-${name} on --learner-color-${backgroundName} (${declaration.value} on ${backgroundHex})`,
        ).toBeGreaterThanOrEqual(threshold);
      }
    }
  });

  it('records the computed contrast ratio in a comment beside every surface pair', () => {
    const colours = colourTokens(parseRootTokens(readLearnerCss()));
    const background = colours.get('background')?.value ?? '';
    const surface = colours.get('surface')?.value ?? '';
    expect(background, '--learner-color-background').toMatch(/^#[0-9a-f]{6}$/i);
    expect(surface, '--learner-color-surface').toMatch(/^#[0-9a-f]{6}$/i);

    for (const [name, declaration] of colours) {
      if (BACKGROUND_COLOURS.has(name)) {
        continue;
      }
      for (const [backgroundName, backgroundHex] of [
        ['background', background],
        ['surface', surface],
      ] as const) {
        const computed = contrastRatio(declaration.value, backgroundHex);
        const stated = new RegExp(`${backgroundName}\\s+(\\d+(?:\\.\\d+)?):1`, 'i').exec(
          declaration.comment,
        );
        expect(
          stated,
          `--learner-color-${name} comment must state the ${backgroundName} ratio: "${declaration.comment}"`,
        ).not.toBeNull();
        const statedRatio = Number(stated?.[1]);
        expect(
          Math.abs(statedRatio - computed),
          `--learner-color-${name} on ${backgroundName} states ${statedRatio}:1 but computes ${computed.toFixed(2)}:1`,
        ).toBeLessThanOrEqual(0.05);
      }
    }
  });

  it('flags any element selector outside .learner-shell and accepts the scoped form', () => {
    expect(unscopedSelectors('button { color: red; }')).toEqual(['button']);
    expect(unscopedSelectors('h1, .learner-shell h1 { color: red; }')).toEqual(['h1']);
    expect(unscopedSelectors('body .learner-shell { color: red; }')).toEqual([
      'body .learner-shell',
    ]);
    expect(unscopedSelectors('.learner-shell button { color: red; }')).toEqual([]);
    expect(unscopedSelectors(':root { --learner-color-text: #111111; }')).toEqual([]);
  });

  it('scopes every element rule under .learner-shell and keeps :root to custom properties only', () => {
    const css = readLearnerCss();
    expect(css.length).toBeGreaterThan(0);
    expect(unscopedSelectors(css)).toEqual([]);

    const rules = rulesOf(css);
    const root = rules.find((rule) => rule.selector === ':root');
    expect(root).toBeDefined();
    const declarations = (root?.body ?? '')
      .split(';')
      .map((declaration) => declaration.trim())
      .filter((declaration) => declaration.length > 0);
    expect(declarations.length).toBeGreaterThanOrEqual(14);
    for (const declaration of declarations) {
      expect(
        declaration.startsWith('--'),
        `:root holds only custom properties: ${declaration}`,
      ).toBe(true);
    }

    const scopedRules = rules.filter((rule) => rule.selector !== ':root');
    expect(scopedRules.length).toBeGreaterThanOrEqual(5);
  });

  it('applies the focus-ring token to a focus-visible rule scoped under the shell', () => {
    const rule = rulesOf(readLearnerCss()).find(
      (candidate) => candidate.selector === '.learner-shell :focus-visible',
    );
    expect(rule).toBeDefined();
    expect(rule?.body).toMatch(/outline\s*:\s*var\(--learner-focus-ring\)/);
  });

  it('is never imported by the player route, player components or the root layout', () => {
    const scanned = [
      ...sourceFiles(join(WEB_ROOT, 'src/app/player')),
      ...sourceFiles(join(WEB_ROOT, 'src/features/player')),
      join(WEB_ROOT, 'src/app/layout.tsx'),
      join(WEB_ROOT, 'src/app/globals.css'),
    ];
    expect(scanned.length).toBeGreaterThan(0);
    for (const file of scanned) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/learner\.css|learner-shell/);
    }
  });
});

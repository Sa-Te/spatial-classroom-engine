import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The provider seam (AGENTS.md §1.3, §1.15; frozen decision `P2-ports`): adapter
// code lives in `platform/` and is imported only by its consumer module. These
// three rules are what that sentence means in a diff, so they are enforced by a
// scan rather than by review attention.
//
// This file reads the tree with node:fs on purpose — it is the scanner, not a
// provider. Test files are excluded from the scan, which is also what keeps this
// file from flagging itself.

const SRC_DIR = fileURLToPath(new URL('../', import.meta.url));
const PLATFORM_SEGMENT = 'platform/';
// A specifier names the seam whether it stops at the directory (`../platform`)
// or names a file inside it (`../platform/llm/provider.js`). Matching the whole
// segment, not a trailing slash, is what closes the slash-less evasion.
const PLATFORM_SPECIFIER = /(^|\/)platform(\/|$)/;
const PLATFORM_DIR = join(SRC_DIR, 'platform');
const FORBIDDEN_MODULES = ['node:fs', 'node:http', 'node:https', 'node:net'];
const SDK_HINTS = ['openai', 'anthropic', '@google', 'groq', 'elevenlabs'];

interface SourceFile {
  /** Repo-relative, so a failure message names the file the way a reader does. */
  readonly path: string;
  readonly specifiers: readonly string[];
  readonly source: string;
}

function collectSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(fullPath);
    // Only shipped source: a test is allowed to import what it tests.
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [fullPath] : [];
  });
}

function specifiersIn(source: string): string[] {
  // `import 'openai'` is a real import and a real evasion: it has no `from`,
  // so the from-clause and dynamic-import forms both miss it.
  const importPattern = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;
  return [...source.matchAll(importPattern)].map((match) => match[1] ?? '');
}

function readSourceFile(path: string): SourceFile {
  const source = readFileSync(path, 'utf8');
  return {
    path: path.slice(SRC_DIR.length),
    specifiers: specifiersIn(source),
    source,
  };
}

const SOURCE_FILES: readonly SourceFile[] = collectSourceFiles(SRC_DIR).map(readSourceFile);

function isUnderPlatform(file: SourceFile): boolean {
  return file.path.startsWith(PLATFORM_SEGMENT);
}

const COMPOSITION_ROOT = 'index.ts';

/**
 * The composition root is the one place that assembles adapters, so it may
 * import `platform/`; every other module may not (`P2-ports`, corrected
 * 2026-12-05). Paths are relative to `src/`.
 */
function isBoundaryOffender(file: SourceFile, specifier: string): boolean {
  if (isUnderPlatform(file) || file.path === COMPOSITION_ROOT) {
    return false;
  }
  return PLATFORM_SPECIFIER.test(specifier);
}

function offendingImports(
  predicate: (file: SourceFile, specifier: string) => boolean,
): Array<{ file: string; specifier: string }> {
  return SOURCE_FILES.flatMap((file) =>
    file.specifiers
      .filter((specifier) => predicate(file, specifier))
      .map((specifier) => ({ file: file.path, specifier })),
  );
}

interface RawFetchOffender {
  readonly file: string;
  readonly label: string;
}

// Raw fetch-family calls are allowed only inside platform/ (`P6-ssrf`): a
// provider adapter reaches the network through the guarded fetch, and nothing
// else in the server reaches it at all. Text patterns, not an AST, because the
// rule has to catch a planted call in a one-file positive control and the
// source tree has no raw transport today.
const RAW_FETCH_PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: 'fetch(', pattern: /(?<![\w$])fetch\s*\(/ },
  { label: 'node-fetch', pattern: /['"]node-fetch['"]/ },
  { label: 'axios', pattern: /['"]axios['"]/ },
  { label: 'https.request(', pattern: /\bhttps\.request\s*\(/ },
  { label: 'http.request(', pattern: /\bhttp\.request\s*\(/ },
];

function rawFetchOffenders(files: readonly SourceFile[] = SOURCE_FILES): RawFetchOffender[] {
  return files.flatMap((file) => {
    if (isUnderPlatform(file)) return [];
    return RAW_FETCH_PATTERNS.filter(({ pattern }) => pattern.test(file.source)).map(
      ({ label }) => ({ file: file.path, label }),
    );
  });
}

describe('provider boundary', () => {
  it('scans a tree that actually contains the seam', () => {
    // A scan over zero files passes every rule below for the wrong reason.
    expect(SOURCE_FILES.length).toBeGreaterThan(0);
    expect(SOURCE_FILES.map((file) => file.path)).toContain(join('platform', 'llm', 'provider.ts'));
    expect(SOURCE_FILES.map((file) => file.path)).toContain(join('platform', 'tts', 'provider.ts'));
    // An extractor that returns [] for every file passes every rule below too,
    // so the positive control is that the tree really yields specifiers.
    expect(SOURCE_FILES.some((file) => file.specifiers.length > 0)).toBe(true);
  });

  it('extracts every import form the rules rely on', () => {
    const source = [
      "import x from 'openai';",
      "import 'node:fs';",
      "import 'node:https';",
      "import { db } from '../db/client.js';",
      "import y from '../platform';",
    ].join('\n');

    // Exact list, in source order: a form the pattern silently drops is the
    // evasion this test exists to catch, and it would pass `toEqual` only if
    // it were extracted.
    expect(specifiersIn(source)).toEqual([
      'openai',
      'node:fs',
      'node:https',
      '../db/client.js',
      '../platform',
    ]);
  });

  it('treats the platform directory as a path segment, not a substring', () => {
    expect(PLATFORM_SPECIFIER.test('../platform')).toBe(true);
    expect(PLATFORM_SPECIFIER.test('../platform/llm/provider.js')).toBe(true);
    expect(PLATFORM_SPECIFIER.test('@sce/platform')).toBe(true);
    // A sibling module whose name merely starts with the word is not the seam.
    expect(PLATFORM_SPECIFIER.test('./platform.ts')).toBe(false);
    expect(PLATFORM_SPECIFIER.test('./platform-utils.js')).toBe(false);
  });

  it('is imported only from inside platform/, except by the composition root', () => {
    expect(offendingImports(isBoundaryOffender)).toEqual([]);
  });

  it('exempts only index.ts from the platform-import rule', () => {
    const source = (path: string): SourceFile => ({ path, specifiers: [], source: '' });
    // The root assembles the graph, so its adapter imports are allowed.
    expect(isBoundaryOffender(source('index.ts'), './platform/llm/mock.js')).toBe(false);
    // A module importing the adapter is still an offender.
    expect(
      isBoundaryOffender(source('modules/build/build.routes.ts'), '../../platform/llm/mock.js'),
    ).toBe(true);
    // A nested file named like the root is not the root.
    expect(isBoundaryOffender(source('modules/index.ts'), '../platform/tts/mock.js')).toBe(true);
  });

  it('imports no node transport and no db module', () => {
    const offenders = offendingImports(
      (file, specifier) =>
        isUnderPlatform(file) &&
        (FORBIDDEN_MODULES.includes(specifier) || specifier.includes('db/')),
    );

    expect(offenders).toEqual([]);
  });

  it('imports no SDK, and no vendor-scoped package at all', () => {
    const offenders = offendingImports(
      (file, specifier) =>
        isUnderPlatform(file) &&
        (SDK_HINTS.some((hint) => specifier.includes(hint)) ||
          (specifier.startsWith('@') && !specifier.startsWith('@sce/'))),
    );

    expect(offenders).toEqual([]);
  });

  it('reads the whole platform directory, not only its root', () => {
    // Guards the recursion: a flattened scan would still pass the rules above.
    expect(
      readdirSync(PLATFORM_DIR, { withFileTypes: true }).some((entry) => entry.isDirectory()),
    ).toBe(true);
  });

  it('forbids raw fetch-family calls outside platform/', () => {
    expect(rawFetchOffenders()).toEqual([]);
  });

  it('catches every fetch-family form in non-platform source, with a positive control', () => {
    const planted: SourceFile = {
      path: 'modules/leak.ts',
      specifiers: [],
      source: [
        "import axios from 'axios';",
        "import fetch from 'node-fetch';",
        "import https from 'node:https';",
        "import http from 'node:http';",
        "import { guardedFetch } from '../platform/http/guarded-fetch.js';",
        "fetch('https://example.com/x');",
        'https.request({ host: "example.com" });',
        'http.request({ host: "example.com" });',
      ].join('\n'),
    };

    expect(rawFetchOffenders([planted]).map((offender) => offender.label)).toEqual([
      'fetch(',
      'node-fetch',
      'axios',
      'https.request(',
      'http.request(',
    ]);
    expect(
      rawFetchOffenders([planted]).every((offender) => offender.file === 'modules/leak.ts'),
    ).toBe(true);
  });

  it('allows fetch-family calls inside platform/', () => {
    const platformFile: SourceFile = {
      path: 'platform/http/adapter.ts',
      specifiers: [],
      source: "const response = await fetch('https://example.com/x');",
    };

    expect(rawFetchOffenders([platformFile])).toEqual([]);
  });

  it('does not flag fetch-named functions with a word prefix', () => {
    const clean: SourceFile = {
      path: 'modules/clean.ts',
      specifiers: [],
      source: 'guardedFetch(url); prefetch(); refetch();',
    };

    expect(rawFetchOffenders([clean])).toEqual([]);
  });
});

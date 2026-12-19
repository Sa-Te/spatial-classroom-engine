import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

// Vitest runs from apps/web; jsdom's import.meta.url is not a file: URL.
const WEB_SRC = join(process.cwd(), 'src');

interface ScannedFile {
  readonly path: string;
  readonly source: string;
}

/** Non-test source only: existing test files carry probe literals by design. */
function collectNonTestSources(directory: string): ScannedFile[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectNonTestSources(fullPath);
    if (!/\.(?:ts|tsx)$/.test(entry.name) || /\.test\.(?:ts|tsx)$/.test(entry.name)) return [];
    return [{ path: relative(WEB_SRC, fullPath), source: readFileSync(fullPath, 'utf8') }];
  });
}

const WEB_SOURCES = collectNonTestSources(WEB_SRC);

const ENV_READ =
  /(?:process\.env|import\.meta\.env)(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"`]([^'"`]+)['"`]\s*\])/g;

function envReadNames(source: string): string[] {
  return [...source.matchAll(ENV_READ)].map((match) => {
    const name = match[1] ?? match[2];
    if (name === undefined) {
      throw new Error(`environment read match had no variable name: ${match[0]}`);
    }
    return name;
  });
}

const API_KEY_LITERAL = /\b[A-Z][A-Z0-9_]*_API_KEY\b/g;
const NEXT_PUBLIC_API_KEY_LITERAL = /\bNEXT_PUBLIC_[A-Z0-9_]*_API_KEY\b/g;

function apiKeyLiteralHits(source: string): string[] {
  return source.match(API_KEY_LITERAL) ?? [];
}

function nextPublicApiKeyLiteralHits(source: string): string[] {
  return source.match(NEXT_PUBLIC_API_KEY_LITERAL) ?? [];
}

describe('web client secret and environment scan', () => {
  it('positive control catches a planted NEXT_PUBLIC_LLM_API_KEY literal', () => {
    const plantedName = ['NEXT_PUBLIC', 'LLM', 'API_KEY'].join('_');
    const planted = `const key = process.env.${plantedName};`;

    expect(apiKeyLiteralHits(planted)).toContain(plantedName);
    expect(nextPublicApiKeyLiteralHits(planted)).toContain(plantedName);
    expect(apiKeyLiteralHits('const base = process.env.NEXT_PUBLIC_API_BASE_URL;')).toEqual([]);
    expect(
      nextPublicApiKeyLiteralHits('const base = process.env.NEXT_PUBLIC_API_BASE_URL;'),
    ).toEqual([]);
  });

  it('reads only NEXT_PUBLIC_API_BASE_URL in non-test web source', () => {
    expect(WEB_SOURCES.length).toBeGreaterThan(0);
    expect(WEB_SOURCES.map((file) => file.path)).toContain(
      join('features', 'learner', 'learner-api.ts'),
    );

    const names = WEB_SOURCES.flatMap((file) => envReadNames(file.source));
    expect(names.length).toBeGreaterThan(0);
    expect([...new Set(names)]).toEqual(['NEXT_PUBLIC_API_BASE_URL']);
  });

  it('contains no API_KEY literal in non-test web source', () => {
    for (const file of WEB_SOURCES) {
      expect(apiKeyLiteralHits(file.source), file.path).toEqual([]);
      expect(nextPublicApiKeyLiteralHits(file.source), file.path).toEqual([]);
    }
  });
});

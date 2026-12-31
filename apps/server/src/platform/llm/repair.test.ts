import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { SourceSchema, type Source, type ZodType } from '@sce/contracts';

import { completeWithRepair } from './repair.js';
import {
  ProviderError,
  type LlmCallResult,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
  type ProviderErrorCode,
} from './provider.js';

// Test-local data only: no product fixture ships with the wrapper.
const aSource: Source = {
  id: 'src-1',
  url: 'https://example.org/axial-tilt',
  title: 'Axial tilt',
  publisher: 'Example Observatory',
  retrievedAt: '2026-12-01T00:00:00.000Z',
  excerpt: 'Earth rotates on an axis tilted 23.4 degrees from its orbital plane.',
};

const BASE_REQUEST: LlmRequest = {
  kind: 'research',
  promptVersion: 'research-v1',
  system: 'Answer with one source record.',
  user: 'produce the research artefact',
};

const ZERO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, estimatedCost: '0.000000' };

type ScriptedStep =
  | { readonly ok: true; readonly value: unknown; readonly usage?: LlmUsage }
  | { readonly ok: false; readonly error: unknown };

interface RecordedCall {
  readonly request: LlmRequest;
  readonly outputSchema: unknown;
}

/**
 * Scripted fake: a call with no scripted step fails loudly, so a wrapper that
 * makes a third call cannot pass by reusing the second answer.
 */
class ScriptedProvider implements LlmProvider {
  readonly calls: RecordedCall[] = [];
  private readonly steps: readonly ScriptedStep[];

  constructor(steps: readonly ScriptedStep[]) {
    this.steps = steps;
  }

  async complete<T>(request: LlmRequest, schema: ZodType<T>): Promise<LlmCallResult<T>> {
    const callIndex = this.calls.length;
    this.calls.push({ request, outputSchema: schema });
    const step = this.steps[callIndex];
    if (step === undefined) {
      throw new Error(
        `unexpected provider call ${callIndex + 1}: the repair bound allows at most two`,
      );
    }
    if (!step.ok) throw step.error;
    return {
      value: step.value as T,
      usage: step.usage ?? ZERO_USAGE,
    };
  }
}

function mismatch(message: string, usage?: LlmUsage): ProviderError {
  return new ProviderError('PROVIDER_SCHEMA_MISMATCH', message, usage);
}

describe('completeWithRepair — happy path', () => {
  it('returns the first value with attempts 1 and units 1 and records exactly one call', async () => {
    const provider = new ScriptedProvider([{ ok: true, value: aSource }]);

    const result = await completeWithRepair(provider, BASE_REQUEST, SourceSchema);

    expect(result).toEqual({ ok: true, value: aSource, attempts: 1, units: 1, usage: ZERO_USAGE });
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]?.request).toEqual(BASE_REQUEST);
    expect(provider.calls[0]?.request.promptVersion).toBe('research-v1');
    expect(provider.calls[0]?.outputSchema).toBe(SourceSchema);
  });
});

describe('completeWithRepair — one repair', () => {
  it('repairs a schema mismatch once with the same kind, schema and a :repair promptVersion', async () => {
    const firstFailure = mismatch('the reply did not match the required output');
    const provider = new ScriptedProvider([
      { ok: false, error: firstFailure },
      { ok: true, value: aSource },
    ]);

    const result = await completeWithRepair(provider, BASE_REQUEST, SourceSchema);

    expect(result).toEqual({ ok: true, value: aSource, attempts: 2, units: 2, usage: ZERO_USAGE });
    expect(provider.calls).toHaveLength(2);

    const firstCall = provider.calls[0];
    const repairCall = provider.calls[1];
    expect(firstCall?.request).toEqual(BASE_REQUEST);
    expect(repairCall?.request.kind).toBe(BASE_REQUEST.kind);
    expect(repairCall?.request.system).toBe(BASE_REQUEST.system);
    expect(repairCall?.request.promptVersion).toBe('research-v1:repair');
    expect(repairCall?.request.promptVersion.endsWith(':repair')).toBe(true);
    expect(repairCall?.request.user).toContain(BASE_REQUEST.user);
    expect(repairCall?.request.user).toContain(firstFailure.message);
    expect(repairCall?.outputSchema).toBe(SourceSchema);
  });

  it('caps the failure summary in the repair user string at 400 characters', async () => {
    const provider = new ScriptedProvider([
      { ok: false, error: mismatch('z'.repeat(50_000)) },
      { ok: true, value: aSource },
    ]);

    const result = await completeWithRepair(provider, BASE_REQUEST, SourceSchema);

    expect(result.ok).toBe(true);
    const repairUser = provider.calls[1]?.request.user ?? '';
    expect(repairUser.startsWith(BASE_REQUEST.user)).toBe(true);
    const summaryStart = repairUser.indexOf('z');
    expect(summaryStart).toBeGreaterThan(0);
    // A 50 000-character provider message becomes a numeric 400-character summary.
    expect(repairUser.slice(summaryStart).length).toBe(400);
    expect(repairUser).not.toContain('z'.repeat(401));
    expect(repairUser.length).toBeLessThan(BASE_REQUEST.user.length + 600);
  });
});

describe('completeWithRepair — usage across attempts', () => {
  it('carries the first call usage when the first attempt succeeds', async () => {
    const priced: LlmUsage = {
      inputTokens: 1000,
      outputTokens: 500,
      estimatedCost: '0.000900',
    };
    const provider = new ScriptedProvider([{ ok: true, value: aSource, usage: priced }]);

    const result = await completeWithRepair(provider, BASE_REQUEST, SourceSchema);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a value');
    expect(result.attempts).toBe(1);
    expect(result.units).toBe(1);
    expect(result.usage).toEqual(priced);
  });

  it('sums both calls into usage when a repair succeeds: 0.000900 + 0.001800 = 0.002700', async () => {
    const firstUsage: LlmUsage = {
      inputTokens: 1000,
      outputTokens: 500,
      estimatedCost: '0.000900',
    };
    const secondUsage: LlmUsage = {
      inputTokens: 2000,
      outputTokens: 1000,
      estimatedCost: '0.001800',
    };
    const provider = new ScriptedProvider([
      { ok: false, error: mismatch('first mismatch', firstUsage) },
      { ok: true, value: aSource, usage: secondUsage },
    ]);

    const result = await completeWithRepair(provider, BASE_REQUEST, SourceSchema);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a value');
    expect(result.attempts).toBe(2);
    expect(result.units).toBe(2);
    expect(result.usage).toEqual({
      inputTokens: 3000,
      outputTokens: 1500,
      estimatedCost: '0.002700',
    });
    expect(provider.calls).toHaveLength(2);
  });

  it('treats a failed call without usage as zero and still returns the repair usage', async () => {
    const secondUsage: LlmUsage = {
      inputTokens: 1000,
      outputTokens: 500,
      estimatedCost: '0.000900',
    };
    const provider = new ScriptedProvider([
      { ok: false, error: mismatch('first mismatch') },
      { ok: true, value: aSource, usage: secondUsage },
    ]);

    const result = await completeWithRepair(provider, BASE_REQUEST, SourceSchema);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a value');
    expect(result.usage).toEqual(secondUsage);
  });

  it('throws on a malformed estimatedCost instead of returning NaN', async () => {
    const provider = new ScriptedProvider([
      { ok: false, error: mismatch('first mismatch') },
      {
        ok: true,
        value: aSource,
        usage: { inputTokens: 10, outputTokens: 10, estimatedCost: 'free' },
      },
    ]);

    await expect(completeWithRepair(provider, BASE_REQUEST, SourceSchema)).rejects.toThrow(
      /estimatedCost/,
    );
  });

  it('throws on a malformed estimatedCost carried by the failed first call', async () => {
    const provider = new ScriptedProvider([
      {
        ok: false,
        error: mismatch('first mismatch', {
          inputTokens: 10,
          outputTokens: 10,
          estimatedCost: 'NaN',
        }),
      },
      { ok: true, value: aSource },
    ]);

    await expect(completeWithRepair(provider, BASE_REQUEST, SourceSchema)).rejects.toThrow(
      /estimatedCost/,
    );
  });
});

describe('completeWithRepair — exhausted', () => {
  it('returns REPAIR_EXHAUSTED naming attempts 2 and the provider code after exactly two calls', async () => {
    const provider = new ScriptedProvider([
      { ok: false, error: mismatch('first mismatch') },
      { ok: false, error: mismatch('second mismatch') },
    ]);

    const result = await completeWithRepair(provider, BASE_REQUEST, SourceSchema);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal, not a value');
    expect(result.refusal.code).toBe('REPAIR_EXHAUSTED');
    expect(result.refusal.attempts).toBe(2);
    expect(result.refusal.providerCode).toBe('PROVIDER_SCHEMA_MISMATCH');
    expect(result.refusal.message).toContain('2');
    expect(result.refusal.message).toContain('PROVIDER_SCHEMA_MISMATCH');
    expect(provider.calls).toHaveLength(2);
  });
});

describe('completeWithRepair — non-repairable refusals', () => {
  it.each(['PROVIDER_ABORTED', 'PROVIDER_NO_FIXTURE'] as const)(
    'rethrows %s unchanged after exactly one call and never repairs it',
    async (code: ProviderErrorCode) => {
      const expected = new ProviderError(code, `provider refused with ${code}`);
      const provider = new ScriptedProvider([
        { ok: false, error: expected },
        { ok: true, value: aSource },
      ]);

      await expect(completeWithRepair(provider, BASE_REQUEST, SourceSchema)).rejects.toBe(expected);
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0]?.request.promptVersion).toBe('research-v1');
    },
  );

  it('rethrows a repair-call abort unchanged rather than returning a refusal', async () => {
    const aborted = new ProviderError('PROVIDER_ABORTED', 'aborted during repair');
    const provider = new ScriptedProvider([
      { ok: false, error: mismatch('first mismatch') },
      { ok: false, error: aborted },
    ]);

    await expect(completeWithRepair(provider, BASE_REQUEST, SourceSchema)).rejects.toBe(aborted);
    expect(provider.calls).toHaveLength(2);
  });

  it('rethrows an unexpected non-provider error unchanged rather than repairing it', async () => {
    const unexpected = new Error('socket closed');
    const provider = new ScriptedProvider([
      { ok: false, error: unexpected },
      { ok: true, value: aSource },
    ]);

    await expect(completeWithRepair(provider, BASE_REQUEST, SourceSchema)).rejects.toBe(unexpected);
    expect(provider.calls).toHaveLength(1);
  });
});

// Wiring pin (frozen decisions `P6V-wiring`, `P6V-pins-updated`; amends
// `P6-repair-unwired-pin`): nothing under apps/server/src outside platform/
// imports repair.ts, and the DeepSeek adapter is the production caller that
// imports `completeWithRepair`. A planted import outside platform/ still fails.
const SRC_DIR = fileURLToPath(new URL('../../', import.meta.url));
const DEEPSEEK_FILE = 'platform/llm/deepseek.ts';

interface ScannedSource {
  /** Relative to apps/server/src, so a failure names the file a reader knows. */
  readonly path: string;
  readonly source: string;
}

interface RepairImport {
  readonly file: string;
  readonly specifier: string;
}

function collectNonTestSources(directory: string, root: string): ScannedSource[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectNonTestSources(fullPath, root);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    const path = fullPath.slice(root.length).replaceAll('\\', '/');
    return [{ path, source: readFileSync(fullPath, 'utf8') }];
  });
}

const SPECIFIER_PATTERN = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;

function specifiersIn(source: string): string[] {
  return [...source.matchAll(SPECIFIER_PATTERN)].map((match) => match[1] ?? '');
}

function isRepairSpecifier(specifier: string): boolean {
  return /(?:^|\/)repair(?:\.js)?$/.test(specifier);
}

function repairImportOffenders(files: readonly ScannedSource[]): RepairImport[] {
  return files
    .filter((file) => !file.path.startsWith('platform/'))
    .flatMap((file) =>
      specifiersIn(file.source)
        .filter(isRepairSpecifier)
        .map((specifier) => ({ file: file.path, specifier })),
    );
}

describe('wiring pin', () => {
  it('is imported by no file under apps/server/src outside platform/', () => {
    const files = collectNonTestSources(SRC_DIR, SRC_DIR);
    // A scan over zero files would satisfy the pin for the wrong reason.
    expect(files.length).toBeGreaterThan(0);
    expect(files.map((file) => file.path)).toContain('platform/llm/repair.ts');
    expect(files.some((file) => file.path === 'platform/llm/repair.test.ts')).toBe(false);
    expect(repairImportOffenders(files)).toEqual([]);
  });

  it('deepseek.ts is the production caller and imports completeWithRepair', () => {
    const files = collectNonTestSources(SRC_DIR, SRC_DIR);
    expect(files.map((file) => file.path)).toContain('platform/llm/repair.ts');
    const adapter = files.find((file) => file.path === DEEPSEEK_FILE);
    if (adapter === undefined) throw new Error(`expected ${DEEPSEEK_FILE} in the scan`);
    expect(specifiersIn(adapter.source).filter(isRepairSpecifier)).toEqual(['./repair.js']);
  });

  it('detects a planted import of repair.ts outside platform/', () => {
    const planted: ScannedSource[] = [
      {
        path: 'modules/build/build.routes.ts',
        source: "import { completeWithRepair } from '../platform/llm/repair.js';",
      },
      {
        path: 'platform/llm/some-adapter.ts',
        source: "import { completeWithRepair } from './repair.js';",
      },
    ];

    expect(repairImportOffenders(planted)).toEqual([
      {
        file: 'modules/build/build.routes.ts',
        specifier: '../platform/llm/repair.js',
      },
    ]);
  });
});

// Source fence (frozen decisions `P6-repair-accounting`, `P6-repair-fences`):
// the wrapper imports only the provider port and the shared schema type, reads
// no clock, uses no randomness and writes no row. The scan is a token scan, so
// its positive control carries every token it is supposed to catch.
const REPAIR_SOURCE = readFileSync(fileURLToPath(new URL('./repair.ts', import.meta.url)), 'utf8');
const ALLOWED_IMPORT_SPECIFIERS: ReadonlySet<string> = new Set(['./provider.js', '@sce/contracts']);

interface ForbiddenRule {
  readonly label: string;
  readonly pattern: RegExp;
}

const FORBIDDEN_SOURCE_RULES: readonly ForbiddenRule[] = [
  { label: 'db', pattern: /\bdb\b/i },
  { label: 'drizzle', pattern: /\bdrizzle\b/i },
  { label: 'ledger', pattern: /\bledger\b/i },
  { label: 'schema', pattern: /\bschema\b/i },
  { label: 'fetch', pattern: /(?<![\w$])fetch\s*\(/ },
  { label: 'clock', pattern: /\b(?:Date\.now|performance\.now|new\s+Date|clock)\b/i },
  {
    label: 'randomness',
    pattern: /\b(?:Math\.random|crypto\.randomUUID|crypto\.getRandomValues|random|randomness)\b/i,
  },
  { label: 'ledger insert', pattern: /\.insert\s*\(/ },
  { label: 'cost_entries', pattern: /\bcost_entries\b/ },
];

function foreignImportSpecifiers(source: string): string[] {
  return specifiersIn(source).filter((specifier) => !ALLOWED_IMPORT_SPECIFIERS.has(specifier));
}

function forbiddenSourceHits(source: string): string[] {
  return FORBIDDEN_SOURCE_RULES.filter(({ pattern }) => pattern.test(source)).map(
    ({ label }) => label,
  );
}

describe('repair.ts source fence', () => {
  it('imports only the provider port and the shared schema type', () => {
    expect(specifiersIn(REPAIR_SOURCE).length).toBeGreaterThan(0);
    expect(specifiersIn(REPAIR_SOURCE).sort()).toEqual(['./provider.js', '@sce/contracts']);
    expect(foreignImportSpecifiers(REPAIR_SOURCE)).toEqual([]);
  });

  it('contains no db, drizzle, ledger, schema, fetch, clock or randomness token', () => {
    expect(REPAIR_SOURCE.length).toBeGreaterThan(0);
    expect(forbiddenSourceHits(REPAIR_SOURCE)).toEqual([]);
  });

  it('writes no ledger row: no insert call and no cost or ledger import', () => {
    expect(foreignImportSpecifiers(REPAIR_SOURCE).filter((s) => /cost|ledger/.test(s))).toEqual([]);
    expect(REPAIR_SOURCE).not.toMatch(/\.insert\s*\(/);
    expect(REPAIR_SOURCE).not.toContain('cost_entries');
  });

  it('positive control catches every forbidden token and import in a planted source', () => {
    const planted = [
      "import { db } from '../../db/client.js';",
      "import { ledger } from '../../modules/cost/ledger.js';",
      "import { schema } from '../../db/schema.js';",
      "import { drizzle } from 'drizzle-orm';",
      'const rows = drizzle(db).insert(cost_entries).values({});',
      "await fetch('https://example.com');",
      'const now = Date.now();',
      'const id = Math.random();',
    ].join('\n');

    expect(foreignImportSpecifiers(planted)).toEqual([
      '../../db/client.js',
      '../../modules/cost/ledger.js',
      '../../db/schema.js',
      'drizzle-orm',
    ]);
    expect(forbiddenSourceHits(planted)).toEqual([
      'db',
      'drizzle',
      'ledger',
      'schema',
      'fetch',
      'clock',
      'randomness',
      'ledger insert',
      'cost_entries',
    ]);
  });
});

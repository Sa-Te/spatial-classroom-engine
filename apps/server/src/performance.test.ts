import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiErrorSchema, LessonViewSchema, SessionViewSchema } from '@sce/contracts';

/**
 * P6 performance measurements (docs/TECHNICAL_DESIGN.md §18; T75).
 *
 * The HTTP test measures build-to-ready over HTTP with mock providers: the
 * elapsed ms from `POST /api/v1/sessions/:id/build` to the lesson becoming
 * readable (`GET /api/v1/sessions/:id/lesson` returning 200). The browser-side
 * "first playable lesson frame" component is a P7 manual measurement on the
 * reference device (docs/TECHNICAL_DESIGN.md §18), and this file measures no
 * fps and claims none.
 *
 * The asset-budget tests drive `scripts/measure-assets.mjs` through synthetic
 * temp-directory trees; they need no build output and no database.
 */

const SCRIPT_PATH = fileURLToPath(new URL('../../../scripts/measure-assets.mjs', import.meta.url));
const BUILD_OUTPUT_RELATIVE = 'apps/web/.next/static';
const NOT_EXERCISED_PHRASE = 'budgets not exercised: zero custom assets';

interface PngDimensions {
  readonly width: number;
  readonly height: number;
}

interface AssetFile {
  readonly path: string;
  readonly kind: 'avatar' | 'texture' | 'other';
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly dimensionError: string | null;
}

interface AssetMeasurement {
  readonly root: string;
  readonly measuredDirectories: readonly string[];
  readonly counts: {
    readonly avatars: number;
    readonly textures: number;
    readonly other: number;
    readonly customAssets: number;
  };
  readonly bytes: {
    readonly avatars: number;
    readonly textures: number;
    readonly other: number;
    readonly totalTransfer: number;
  };
  readonly assets: readonly AssetFile[];
}

interface BudgetViolation {
  readonly budget: string;
  readonly file: string;
  readonly message: string;
}

interface BudgetVerdict {
  readonly status: 'not-exercised' | 'pass' | 'fail';
  readonly message: string;
  readonly violations: readonly BudgetViolation[];
}

interface MeasureAssetsModule {
  parsePngDimensions(bytes: Uint8Array): PngDimensions;
  measureBuiltAssets(root: string): AssetMeasurement;
  budgetStatus(measurement: AssetMeasurement): BudgetVerdict;
}

let measureAssets: MeasureAssetsModule;

async function loadMeasureAssets(): Promise<MeasureAssetsModule> {
  // The script is plain ESM with no type declarations; the dynamic import is
  // downcast to the small interface above instead of adding a declaration file.
  const loaded = (await import(SCRIPT_PATH)) as Partial<MeasureAssetsModule>;
  if (
    typeof loaded.parsePngDimensions !== 'function' ||
    typeof loaded.measureBuiltAssets !== 'function' ||
    typeof loaded.budgetStatus !== 'function'
  ) {
    throw new Error('scripts/measure-assets.mjs must export its three functions');
  }
  return loaded as MeasureAssetsModule;
}

const tempRoots: string[] = [];

function makeRepoRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'sce-assets-'));
  tempRoots.push(root);
  mkdirSync(join(root, BUILD_OUTPUT_RELATIVE), { recursive: true });
  return root;
}

function writeAsset(root: string, relativePath: string, bytes: Uint8Array): string {
  const fullPath = join(root, relativePath);
  mkdirSync(join(fullPath, '..'), { recursive: true });
  writeFileSync(fullPath, bytes);
  return relativePath;
}

/** A real PNG signature plus an IHDR chunk header: enough for the header parse. */
function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function runCli(root: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, '--root', root], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const MB = 1024 * 1024;

beforeAll(async () => {
  measureAssets = await loadMeasureAssets();
});

afterAll(() => {
  for (const root of tempRoots) rmSync(root, { recursive: true, force: true });
});

describe('asset-budget script (scripts/measure-assets.mjs)', () => {
  it('parses width and height from a PNG IHDR header and rejects non-PNG bytes', () => {
    const dims = measureAssets.parsePngDimensions(pngHeader(2048, 1024));
    expect(dims).toEqual({ width: 2048, height: 1024 });

    // A webp header cannot be read as a PNG, and a truncated buffer is refused
    // rather than read as zeros.
    expect(() =>
      measureAssets.parsePngDimensions(Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'ascii')),
    ).toThrow();
    expect(() => measureAssets.parsePngDimensions(Buffer.alloc(8))).toThrow();
  });

  it('fails the 10 MB total-transfer budget on an 11 MB asset, naming file and budget', () => {
    const root = makeRepoRoot();
    const file = writeAsset(
      root,
      `${BUILD_OUTPUT_RELATIVE}/models/earth.glb`,
      Buffer.alloc(11 * MB),
    );
    const measurement = measureAssets.measureBuiltAssets(root);
    expect(measurement.bytes.totalTransfer).toBeGreaterThanOrEqual(11 * MB);
    expect(measurement.counts.avatars).toBe(1);
    expect(measurement.counts.customAssets).toBe(1);

    const verdict = measureAssets.budgetStatus(measurement);
    expect(verdict.status).toBe('fail');
    const transfer = verdict.violations.find((violation) => violation.budget === 'total-transfer');
    expect(transfer).toBeDefined();
    expect(transfer?.file).toBe(file);
    expect(transfer?.message).toMatch(/10 MB/);
    expect(transfer?.message).toContain('earth.glb');
  });

  it('fails the 5 MB per-avatar budget on a 5.1 MB avatar, naming file and budget', () => {
    const root = makeRepoRoot();
    const file = writeAsset(
      root,
      `${BUILD_OUTPUT_RELATIVE}/avatars/teacher.glb`,
      Buffer.alloc(Math.ceil(5.1 * MB)),
    );
    const verdict = measureAssets.budgetStatus(measureAssets.measureBuiltAssets(root));
    expect(verdict.status).toBe('fail');
    const avatar = verdict.violations.find((violation) => violation.budget === 'avatar-size');
    expect(avatar).toBeDefined();
    expect(avatar?.file).toBe(file);
    expect(avatar?.message).toMatch(/5 MB/);
    // 5.1 MB is under the 10 MB total budget; only the avatar budget bites.
    expect(verdict.violations.some((violation) => violation.budget === 'total-transfer')).toBe(
      false,
    );
  });

  it('fails the 2048 px texture budget on a 4096x4096 PNG, naming file and budget', () => {
    const root = makeRepoRoot();
    const file = writeAsset(
      root,
      `${BUILD_OUTPUT_RELATIVE}/textures/rock.png`,
      pngHeader(4096, 4096),
    );
    const measurement = measureAssets.measureBuiltAssets(root);
    const texture = measurement.assets.find((asset) => asset.path === file);
    expect(texture).toMatchObject({ kind: 'texture', width: 4096, height: 4096 });
    expect(measurement.counts.textures).toBe(1);

    const verdict = measureAssets.budgetStatus(measurement);
    expect(verdict.status).toBe('fail');
    const dimension = verdict.violations.find(
      (violation) => violation.budget === 'texture-dimensions',
    );
    expect(dimension).toBeDefined();
    expect(dimension?.file).toBe(file);
    expect(dimension?.message).toMatch(/2048 px/);
    expect(dimension?.message).toContain('rock.png');
  });

  it('fails closed on a .webp texture whose dimensions cannot be parsed, naming the file', () => {
    const root = makeRepoRoot();
    const file = writeAsset(
      root,
      `${BUILD_OUTPUT_RELATIVE}/textures/floor.webp`,
      Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'ascii'),
    );
    const measurement = measureAssets.measureBuiltAssets(root);
    const texture = measurement.assets.find((asset) => asset.path === file);
    expect(texture).toMatchObject({ kind: 'texture', width: null, height: null });
    expect(texture?.dimensionError).toBeTruthy();

    const verdict = measureAssets.budgetStatus(measurement);
    // Fail closed: an unparseable texture is never assumed within budget.
    expect(verdict.status).toBe('fail');
    expect(verdict.violations).toHaveLength(1);
    const violation = verdict.violations[0];
    expect(violation?.budget).toBe('texture-dimensions');
    expect(violation?.file).toBe(file);
    expect(violation?.message).toMatch(/cannot be parsed/i);
    expect(violation?.message).toContain('floor.webp');
  });

  it('returns not-exercised (not pass) for a tree with only scaffolding and no custom art', () => {
    const root = makeRepoRoot();
    writeAsset(root, `${BUILD_OUTPUT_RELATIVE}/chunks/app.js`, Buffer.alloc(2048));
    writeAsset(root, 'apps/web/public/next.svg', Buffer.from('<svg></svg>', 'utf8'));

    const measurement = measureAssets.measureBuiltAssets(root);
    expect(measurement.counts).toEqual({ avatars: 0, textures: 0, other: 2, customAssets: 0 });
    expect(measurement.bytes.other).toBe(2048 + '<svg></svg>'.length);

    const verdict = measureAssets.budgetStatus(measurement);
    expect(verdict.status).toBe('not-exercised');
    expect(verdict.status).not.toBe('pass');
    expect(verdict.status).not.toBe('fail');
    expect(verdict.message).toBe(NOT_EXERCISED_PHRASE);
    expect(verdict.violations).toEqual([]);
  });

  it('prints the JSON report, the literal not-exercised phrase and exits 0 for zero custom assets', () => {
    const root = makeRepoRoot();
    writeAsset(root, `${BUILD_OUTPUT_RELATIVE}/chunks/app.js`, Buffer.alloc(1024));
    writeAsset(root, 'apps/web/public/globe.svg', Buffer.from('<svg/>', 'utf8'));

    const result = runCli(root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(NOT_EXERCISED_PHRASE);

    const report = JSON.parse(result.stdout) as {
      counts: { other: number; customAssets: number };
      status: string;
    };
    expect(report.counts).toMatchObject({ other: 2, customAssets: 0 });
    expect(report.status).toBe('not-exercised');
    // No pass or fail verdict is printed when no budget was exercised.
    expect(result.stdout).not.toMatch(/\b(pass|passed|fail|failed)\b/i);
  });

  it('exits 2 naming apps/web/.next/static when the build output directory is absent', () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), 'sce-assets-empty-'));
    tempRoots.push(emptyRoot);
    const result = runCli(emptyRoot);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(BUILD_OUTPUT_RELATIVE);

    // The library call fails closed too instead of reporting a clean zero.
    expect(() => measureAssets.measureBuiltAssets(emptyRoot)).toThrow(BUILD_OUTPUT_RELATIVE);
  });
});

/**
 * Time-to-playable over HTTP (OPEN-12 frozen row): p95 <= 60 s and p50 <= 30 s
 * from POST /api/v1/sessions/:id/build to the lesson becoming readable with
 * mock providers. The first-frame browser component is a P7 manual measurement
 * against GENEROUS_TEST_LIMITS so rate limiting cannot distort the sample.
 */
const SAMPLE_COUNT = 5;
// OPEN-12 (docs/ROADMAP.md P6 frozen decisions): p95 <= 60 s and p50 <= 30 s
// from POST /api/v1/sessions/:id/build to the lesson becoming readable.
const P95_THRESHOLD_MS = 60_000;
const P50_THRESHOLD_MS = 30_000;
const POLL_INTERVAL_MS = 25;
const POLL_DEADLINE_MS = 60_000;

interface LessonPollResult {
  readonly lesson: unknown;
  readonly elapsedMs: number;
}

function percentile(samplesMs: readonly number[], fraction: number): number {
  // Nearest-rank percentile: enough for n=5, documented so the printed number
  // is not an interpolation artefact.
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const rank = Math.ceil(fraction * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  const value = sorted[index];
  if (value === undefined) throw new Error('cannot take a percentile of zero samples');
  return value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('P6 time-to-playable over HTTP with mock providers', () => {
  // Imported lazily so the asset-budget tests need neither Postgres nor the app.
  let startServer: () => Promise<{ app: FastifyInstance; baseUrl: string }>;
  let closeDatabase: () => Promise<void>;

  beforeAll(async () => {
    const [{ buildApp }, { prepareTestDatabase, closeTestDatabase }, { GENEROUS_TEST_LIMITS }] =
      await Promise.all([
        import('./app.js'),
        import('./db/test-database.js'),
        import('./test-helpers/limits.js'),
      ]);
    const { DEV_LLM_FIXTURES } = await import('./platform/llm/dev-fixtures.js');
    const { MockLlmProvider } = await import('./platform/llm/mock.js');
    const { MockTtsProvider } = await import('./platform/tts/mock.js');

    const { db } = await prepareTestDatabase();
    closeDatabase = closeTestDatabase;
    startServer = async () => {
      const app = buildApp({
        isReady: async () => true,
        db,
        limits: GENEROUS_TEST_LIMITS,
        buildDeps: {
          db,
          llm: new MockLlmProvider(DEV_LLM_FIXTURES),
          tts: new MockTtsProvider('withWordTimings'),
          provider: 'mock',
          model: 'mock-llm-v1',
          promptVersion: 'build-v1',
          voiceId: 'teacher.maya',
        },
      });
      const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
      return { app, baseUrl };
    };
  });

  afterAll(async () => {
    await closeDatabase?.();
  });

  it(
    'runs n=5 sequential builds and meets OPEN-12 p95 <= 60 s and p50 <= 30 s',
    async () => {
      const { app, baseUrl } = await startServer();
      const samplesMs: number[] = [];
      try {
        for (let index = 0; index < SAMPLE_COUNT; index += 1) {
          const sessionResponse = await fetch(`${baseUrl}/api/v1/sessions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              topic: 'Why does Earth have seasons?',
              audience: {
                ageBand: '16+',
                readingLevel: 'intro',
                priorKnowledge: 'none',
                pace: 'standard',
              },
              ageGateAccepted: true,
            }),
          });
          expect(sessionResponse.status).toBe(201);
          const session = SessionViewSchema.parse(await sessionResponse.json());

          const startedAt = performance.now();
          const buildResponse = await fetch(`${baseUrl}/api/v1/sessions/${session.id}/build`, {
            method: 'POST',
          });
          expect(buildResponse.status).toBe(202);

          const result = await pollLesson(baseUrl, session.id, startedAt);
          const lesson = LessonViewSchema.parse(result.lesson);
          // Every build must reach a readable lesson; a silent timeout is a failure.
          expect(lesson.scenes.length).toBeGreaterThanOrEqual(2);
          expect(lesson.readyAt).not.toBeNull();
          samplesMs.push(result.elapsedMs);
        }
      } finally {
        await app.close();
      }

      expect(samplesMs).toHaveLength(SAMPLE_COUNT);
      for (const sample of samplesMs) expect(Number.isFinite(sample)).toBe(true);

      const p50Ms = percentile(samplesMs, 0.5);
      const p95Ms = percentile(samplesMs, 0.95);
      const sampleList = samplesMs.map((ms) => ms.toFixed(1)).join(', ');
      process.stdout.write(
        [
          `time-to-playable samples (ms, n=${SAMPLE_COUNT}): ${sampleList}`,
          `time-to-playable p50: ${p50Ms.toFixed(1)} ms (threshold ${P50_THRESHOLD_MS} ms)`,
          `time-to-playable p95: ${p95Ms.toFixed(1)} ms (threshold ${P95_THRESHOLD_MS} ms)`,
        ].join('\n') + '\n',
      );

      expect(p95Ms).toBeLessThanOrEqual(P95_THRESHOLD_MS);
      expect(p50Ms).toBeLessThanOrEqual(P50_THRESHOLD_MS);
    },
    SAMPLE_COUNT * POLL_DEADLINE_MS + 30_000,
  );

  async function pollLesson(
    baseUrl: string,
    sessionId: string,
    startedAt: number,
  ): Promise<LessonPollResult> {
    for (;;) {
      const response = await fetch(`${baseUrl}/api/v1/sessions/${sessionId}/lesson`);
      if (response.status === 200) {
        return { lesson: await response.json(), elapsedMs: performance.now() - startedAt };
      }
      if (response.status !== 404) {
        throw new Error(`unexpected lesson status ${response.status} for session ${sessionId}`);
      }
      const body = ApiErrorSchema.parse(await response.json());
      if (body.error.code !== 'LESSON_NOT_READY') {
        throw new Error(`lesson read failed with ${body.error.code} for session ${sessionId}`);
      }
      if (performance.now() - startedAt > POLL_DEADLINE_MS) {
        throw new Error(
          `build for session ${sessionId} did not become readable within ${POLL_DEADLINE_MS}ms`,
        );
      }
      await sleep(POLL_INTERVAL_MS);
    }
  }
});

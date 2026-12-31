import { readFileSync } from 'node:fs';

import { and, desc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiErrorSchema, CueSheetSchema, LessonViewSchema } from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase, readErrorField } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';
import { MockLlmProvider, type LlmFixtureRegistry } from '../../platform/llm/mock.js';
import { MockTtsProvider } from '../../platform/tts/mock.js';
import { runBuild, type BuildDeps } from '../builder/builder.js';
import { createSession } from '../session/session.js';

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;
const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'build-v1';
const VOICE_ID = 'teacher.maya';
const NOW = '2026-12-05T12:00:00.000Z';

/** A packet the real schema accepts; runResearch re-pins its topic and instant. */
const PACKET = {
  schemaVersion: 1,
  id: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: 'Why does Earth have seasons?' },
  researchedAt: '2024-01-01T00:00:00.000Z',
  claims: [
    {
      id: 'c1',
      text: 'Earth’s axis is tilted about 23.4 degrees.',
      numericValue: 23.4,
      unit: 'deg',
      websiteRefs: ['https://example.org/tilt'],
      confidence: 'verified',
    },
    {
      id: 'c2',
      text: 'The tilt points the same way throughout the orbit.',
      websiteRefs: ['https://example.org/tilt'],
      confidence: 'verified',
    },
  ],
  sources: [
    {
      id: 's1',
      url: 'https://example.org/tilt',
      title: 'Axial tilt',
      publisher: 'Example Observatory',
      retrievedAt: '2024-01-01T00:00:00.000Z',
      excerpt: 'Earth’s axis is tilted about 23.4 degrees from the orbital plane.',
    },
  ],
  misconceptions: [],
  unresolved: [],
};

/** Two briefs, so the served scene count is derived from the plan, not a constant. */
const PLAN = {
  schemaVersion: 1,
  id: 'plan-fixture-1',
  evidencePacketId: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: 'Why does Earth have seasons?' },
  audience: AUDIENCE,
  title: 'Why the seasons happen',
  objective: 'Explain that axial tilt, not distance, causes the seasons.',
  estimatedMinutes: 6,
  arc: {
    setup: ['Notice summer is hotter'],
    confrontation: ['Test the distance idea'],
    resolution: ['Tilt explains it'],
  },
  scenes: [
    {
      index: 0,
      idea: 'Earth leans',
      narrationText: 'Earth leans about twenty-three degrees.',
      evidenceClaimIds: ['c1'],
      participation: 'watch',
      durationTargetSec: 60,
    },
    {
      index: 1,
      idea: 'The lean never changes',
      narrationText: 'That lean stays fixed as Earth orbits.',
      evidenceClaimIds: ['c2'],
      participation: 'watch',
      durationTargetSec: 60,
    },
  ],
};

const SCENE = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  anchors: ['earth', 'earth.patch', 'teacher.hand.right', 'sun'],
  objects: [],
  lights: [{ id: 'sun', kind: 'sun' }],
  manipulables: [],
};

/**
 * The director pins the sheet's one utterance to `${sceneId}:u1`. Two word-
 * anchored teacher cues — lookAt before point, same target — so the stored sheet
 * carries atWord references that must resolve to the stored utterance key, plus
 * one offset camera cue to keep the sheet realistic.
 */
const SHEET = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  utterances: [],
  cues: [
    {
      id: 'c-look',
      track: 'teacher',
      primitive: 'teacher.lookAt',
      params: { target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 0 },
    },
    {
      id: 'c-point',
      track: 'teacher',
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 1 },
    },
    {
      id: 'c-camera',
      track: 'camera',
      primitive: 'camera.lockOff',
      params: { framing: 'wideSideProfile' },
      at: { offsetMs: 0 },
      motivation: 'hold the frame while the tilt is explained',
    },
  ],
};

function registry(overrides: Partial<LlmFixtureRegistry> = {}): LlmFixtureRegistry {
  return {
    research: { fixture: PACKET, schemaName: 'EvidencePacketSchema' },
    plan: { fixture: PLAN, schemaName: 'LessonPlanSchema' },
    compose: { fixture: SCENE, schemaName: 'SceneSpecSchema' },
    direct: { fixture: SHEET, schemaName: 'CueSheetSchema' },
    ...overrides,
  };
}

function depsFor(fixtures: LlmFixtureRegistry = registry()): BuildDeps {
  return {
    db,
    llm: new MockLlmProvider(fixtures),
    tts: new MockTtsProvider('withWordTimings'),
    provider: 'mock',
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now: () => new Date(NOW),
  };
}

let app: FastifyInstance;
let db: NodePgDatabase<typeof schema>;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  app = buildApp({ isReady: async () => true, db, limits: GENEROUS_TEST_LIMITS });
});

afterAll(async () => {
  await app?.close();
  await closeTestDatabase();
});

/** Creates a session, runs one build, and returns the session id. */
async function buildOnce(fixtures: LlmFixtureRegistry = registry()): Promise<string> {
  const session = await createSession(db, {
    topic: 'Why does Earth have seasons?',
    audience: AUDIENCE,
  });
  const result = await runBuild(session.id, depsFor(fixtures));
  if (!result.ok) throw new Error(`the build failed at ${result.code}`);
  return session.id;
}

async function lessonRow(sessionId: string, version: number) {
  const [row] = await db
    .select()
    .from(schema.lessons)
    .where(and(eq(schema.lessons.sessionId, sessionId), eq(schema.lessons.version, version)));
  return row;
}

async function getLesson(sessionId: string) {
  return app.inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/lesson` });
}

describe('GET /api/v1/sessions/:id/lesson', () => {
  it('serves the newest ready lesson, parsed by LessonViewSchema', async () => {
    const sessionId = await buildOnce();

    const response = await getLesson(sessionId);
    expect(response.statusCode).toBe(200);
    // The contract parses the whole body; the test does not restate every field.
    const view = LessonViewSchema.parse(response.json());
    expect(view.sessionId).toBe(sessionId);
    expect(view.version).toBe(1);
    expect(view.scenes).toHaveLength(PLAN.scenes.length);
    // Reused, not restated: the view carries the shipped plan shape.
    expect(view.plan).toEqual(PLAN);
  });

  it('answers 404 LESSON_NOT_READY when a session has no ready lesson', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });

    const response = await getLesson(session.id);
    expect(response.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('LESSON_NOT_READY');
  });

  it('treats a failed build (a lesson row with no ready_at) as not ready, not missing', async () => {
    const session = await createSession(db, {
      topic: 'Why does Earth have seasons?',
      audience: AUDIENCE,
    });
    const result = await runBuild(
      session.id,
      depsFor(
        registry({ compose: { fixture: { schemaVersion: 1 }, schemaName: 'SceneSpecSchema' } }),
      ),
    );
    expect(result.ok).toBe(false);

    const response = await getLesson(session.id);
    expect(response.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('LESSON_NOT_READY');
  });

  it('answers 404 SESSION_NOT_FOUND for a well-formed uuid with no row', async () => {
    const response = await getLesson('00000000-0000-4000-8000-000000000000');
    expect(response.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('SESSION_NOT_FOUND');
  });

  it('answers 400 VALIDATION_FAILED for a non-uuid before any query', async () => {
    const response = await getLesson('not-a-uuid');
    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
  });

  it('serves version 2 after a rebuild and leaves version 1 byte-unchanged', async () => {
    const sessionId = await buildOnce();

    const firstBefore = await lessonRow(sessionId, 1);
    expect(firstBefore?.status).toBe('ready');
    expect(LessonViewSchema.parse((await getLesson(sessionId)).json()).version).toBe(1);

    const second = await runBuild(sessionId, depsFor());
    expect(second.ok).toBe(true);

    // The old row is not mutated by the rebuild: same row, deep-equal.
    const firstAfter = await lessonRow(sessionId, 1);
    expect(firstAfter).toEqual(firstBefore);

    // The route serves the newest version.
    expect(LessonViewSchema.parse((await getLesson(sessionId)).json()).version).toBe(2);

    const versions = await db
      .select({ version: schema.lessons.version })
      .from(schema.lessons)
      .where(eq(schema.lessons.sessionId, sessionId))
      .orderBy(schema.lessons.version);
    expect(versions.map((row) => row.version)).toEqual([1, 2]);
  });

  it('selects by highest version, not by latest ready_at', async () => {
    const sessionId = await buildOnce();
    const first = await lessonRow(sessionId, 1);
    if (first === undefined) throw new Error('the first build wrote no lesson row');

    // Invert the ordering: version 1 becomes the newest by time, version 2 the
    // oldest, so a route that sorted on ready_at would return the wrong row.
    const later = new Date('2027-01-01T00:00:00.000Z');
    const earlier = new Date('2026-01-01T00:00:00.000Z');
    await db
      .update(schema.lessons)
      .set({ readyAt: later })
      .where(and(eq(schema.lessons.sessionId, sessionId), eq(schema.lessons.version, 1)));
    await db.insert(schema.lessons).values({
      sessionId,
      evidencePacketId: first.evidencePacketId,
      plan: first.plan,
      status: 'ready',
      durationMs: first.durationMs,
      readyAt: earlier,
      version: 2,
    });

    const rows = await db
      .select()
      .from(schema.lessons)
      .where(eq(schema.lessons.sessionId, sessionId))
      .orderBy(schema.lessons.version);
    const [v1, v2] = rows;
    expect(v1?.readyAt?.getTime()).toBeGreaterThan(v2?.readyAt?.getTime() ?? 0);

    const view = LessonViewSchema.parse((await getLesson(sessionId)).json());
    expect(view.version).toBe(2);
    expect(view.readyAt).toBe(earlier.toISOString());
  });

  it('resolves every atWord cue to a stored utterance_key in the same scene', async () => {
    const sessionId = await buildOnce();
    const [lesson] = await db
      .select()
      .from(schema.lessons)
      .where(eq(schema.lessons.sessionId, sessionId))
      .orderBy(desc(schema.lessons.version))
      .limit(1);
    if (lesson === undefined) throw new Error('the build wrote no lesson row');

    const scenes = await db
      .select()
      .from(schema.scenes)
      .where(eq(schema.scenes.lessonId, lesson.id));
    expect(scenes.length).toBeGreaterThan(0);

    let atWordCues = 0;
    for (const scene of scenes) {
      const sheet = CueSheetSchema.parse(scene.cueSheet);
      const utterances = await db
        .select()
        .from(schema.utterances)
        .where(eq(schema.utterances.sceneId, scene.id));
      const keys = new Set(utterances.map((utterance) => utterance.utteranceKey));

      // Positive control: the sheet's pinned utterance is the stored key, not the uuid.
      expect(sheet.utterances.map((utterance) => utterance.id)).toEqual(
        utterances.map((utterance) => utterance.utteranceKey),
      );

      for (const cue of sheet.cues) {
        if (!('utteranceId' in cue.at)) continue;
        atWordCues += 1;
        expect(keys.has(cue.at.utteranceId), `cue ${cue.id} -> ${cue.at.utteranceId}`).toBe(true);
      }
    }
    // The fixture guarantees atWord cues exist, so the loop above is not vacuous.
    expect(atWordCues).toBeGreaterThan(0);
  });

  it('applies migration 0004: utterances.utterance_key is NOT NULL', async () => {
    const { pool } = await prepareTestDatabase();
    const { rows } = await pool.query<{ is_nullable: string; data_type: string }>(
      `select is_nullable, data_type
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'utterances'
          and column_name = 'utterance_key'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.is_nullable).toBe('NO');
    expect(rows[0]?.data_type).toBe('text');
  });

  it('runs the real 0004 migration against a populated pre-0004 table and backfills the key', async () => {
    const { pool } = await prepareTestDatabase();
    // Read the shipped file, not a restatement: if the SQL regresses to a
    // single NOT NULL add, this test runs exactly that and the backfill fails.
    const sql = readFileSync(
      new URL('../../../drizzle/0004_lively_zeigeist.sql', import.meta.url),
      'utf8',
    );
    const statements = sql
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    // Three steps: add nullable, backfill, set NOT NULL. A different count means
    // the split no longer matches the file and the assertions below would be hollow.
    expect(statements).toHaveLength(3);

    const client = await pool.connect();
    try {
      // A dedicated schema, so `public` is never touched. `finally` drops it.
      await client.query('drop schema if exists mig_0004 cascade');
      await client.query('create schema mig_0004');
      await client.query('set search_path to mig_0004');
      await client.query('create table scenes (id uuid primary key, cue_sheet jsonb)');
      await client.query(
        'create table utterances (id uuid primary key, scene_id uuid references scenes(id))',
      );

      // 1. pinned-id path: the sheet names the utterance id the director pins.
      await client.query(
        `insert into scenes values ('11111111-1111-4111-8111-111111111111',
           '{"sceneId":"seasons/s1","utterances":[{"id":"seasons/s1:u1"}]}')`,
      );
      // 2. fallback path: an empty utterances array falls back to `${sceneId}:u1`.
      await client.query(
        `insert into scenes values ('22222222-2222-4222-8222-222222222222',
           '{"sceneId":"seasons/s2","utterances":[]}')`,
      );
      // 3. corrupt row: a null sheet has nothing to backfill from.
      await client.query(
        `insert into scenes values ('33333333-3333-4333-8333-333333333333', null)`,
      );
      await client.query(
        `insert into utterances values
           ('aaaaaaaa-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111'),
           ('bbbbbbbb-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'),
           ('cccccccc-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333')`,
      );

      // Add nullable, then backfill — the two steps that make the table populated-safe.
      await client.query(statements[0] ?? '');
      await client.query(statements[1] ?? '');
      const { rows } = await client.query<{ id: string; utterance_key: string | null }>(
        'select id, utterance_key from utterances order by id',
      );
      expect(rows.map((row) => row.utterance_key)).toEqual([
        'seasons/s1:u1',
        'seasons/s2:u1',
        null,
      ]);

      // The final SET NOT NULL must reject the corrupt null row with 23502.
      const failure = await captureFailure(() => client.query(statements[2] ?? ''));
      expect(readErrorField(failure, 'code')).toBe('23502');
    } finally {
      await client.query('set search_path to public');
      await client.query('drop schema if exists mig_0004 cascade');
      client.release();
    }
  });

  it('imports no builder, runner, ledger or pipeline stage and never writes', () => {
    const routeSource = readFileSync(new URL('./lesson.routes.ts', import.meta.url), 'utf8');
    const moduleSource = readFileSync(new URL('./lesson.ts', import.meta.url), 'utf8');

    // Positive control: the scan reads the real route and sees its own imports.
    const specifiers = specifiersIn(routeSource);
    expect(specifiers).toContain('./lesson.js');
    expect(specifiers).toContain('../session/session.js');
    expect(specifiers.filter(isForbiddenSpecifier)).toEqual([]);

    // Read-only: the queries live in lesson.ts, so the no-write scan covers both
    // the route and the module, and neither may name the dev database.
    for (const [name, source] of [
      ['./lesson.routes.ts', routeSource],
      ['./lesson.ts', moduleSource],
    ] as const) {
      expect(source, `${name} writes`).not.toMatch(/\.(insert|update|delete)\s*\(/);
      expect(source, `${name} names sce_dev`).not.toContain('sce_dev');
    }
  });
});

/** Returns the thrown value, or null when the operation succeeded. */
async function captureFailure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

/** A builder, runner, ledger or pipeline-stage path segment anywhere. */
function isForbiddenSpecifier(specifier: string): boolean {
  return /(builder|runner|ledger|research|planner|composer|director|validator)/i.test(specifier);
}

function specifiersIn(source: string): string[] {
  const importPattern = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;
  return [...source.matchAll(importPattern)].map((match) => match[1] ?? '');
}

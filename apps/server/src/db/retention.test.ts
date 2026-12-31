import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiErrorSchema,
  EvidencePacketSchema,
  LessonPlanSchema,
  LessonViewSchema,
  ModerationDecisionSchema,
  NoteViewSchema,
  SessionViewSchema,
  TutorAnswerSchema,
  type EvidencePacket,
  type LessonPlan,
} from '@sce/contracts';

import { buildApp } from '../app.js';
import * as schema from './schema.js';
import { closeTestDatabase, prepareTestDatabase } from './test-database.js';
import { GENEROUS_TEST_LIMITS } from '../test-helpers/limits.js';
import { MockLlmProvider } from '../platform/llm/mock.js';
import { MockTtsProvider } from '../platform/tts/mock.js';
import type { BuildDeps } from '../modules/builder/builder.js';
import { createSession } from '../modules/session/session.js';

type RetentionModule = typeof import('./retention.js');
type PurgeModule = typeof import('./purge-expired.js');

async function loadRetention(): Promise<RetentionModule | undefined> {
  try {
    return await import('./retention.js');
  } catch {
    return undefined;
  }
}

async function loadPurge(): Promise<PurgeModule | undefined> {
  try {
    return await import('./purge-expired.js');
  } catch {
    return undefined;
  }
}

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;
const TOPIC = 'Why does Earth have seasons?';
const NOW = '2026-12-20T12:00:00.000Z';
const MODEL = 'mock-llm-v1';
const PROMPT_VERSION = 'build-v1';
const VOICE_ID = 'teacher.maya';
const DAY_MS = 24 * 60 * 60 * 1000;
const CLAIM_ONE_TEXT = "Earth's axis is tilted about 23.4 degrees.";
const SOURCE_ONE = {
  id: 's1',
  url: 'https://example.org/tilt',
  title: 'Axial tilt',
  publisher: 'Example Observatory',
  retrievedAt: '2026-12-01T00:00:00.000Z',
  excerpt: "Earth's axis is tilted about 23.4 degrees from the orbital plane.",
};

const PACKET: EvidencePacket = EvidencePacketSchema.parse({
  schemaVersion: 1,
  id: 'packet-fixture-1',
  topic: { id: 'topic-fixture-1', rawText: TOPIC },
  researchedAt: '2026-12-01T00:00:00.000Z',
  claims: [
    {
      id: 'c1',
      text: CLAIM_ONE_TEXT,
      numericValue: 23.4,
      unit: 'deg',
      websiteRefs: [SOURCE_ONE.url],
      confidence: 'verified',
    },
  ],
  sources: [SOURCE_ONE],
  misconceptions: [],
  unresolved: [],
});

const PLAN_BASE = {
  schemaVersion: 1,
  id: 'plan-fixture-1',
  evidencePacketId: 'packet-fixture-1',
  topic: PACKET.topic,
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
  ],
};

const SCENE_0 = {
  idea: 'Earth leans',
  sceneSpec: {
    schemaVersion: 1,
    sceneId: 'seasons/s0',
    anchors: ['sun', 'earth'],
    objects: [],
    lights: [{ id: 'sun', kind: 'sun' }],
    manipulables: [],
  },
  cueSheet: {
    schemaVersion: 1,
    sceneId: 'seasons/s0',
    utterances: [
      {
        id: 'seasons/s0:u1',
        text: 'Earth leans about twenty-three degrees.',
        voiceId: VOICE_ID,
      },
    ],
    cues: [
      {
        id: 'c0-hold',
        track: 'camera',
        primitive: 'camera.lockOff',
        params: { framing: 'wideSideProfile' },
        at: { offsetMs: 0 },
        motivation: 'hold the frame while the tilt is explained',
      },
    ],
  },
  utteranceKey: 'seasons/s0:u1',
  utteranceText: 'Earth leans about twenty-three degrees.',
  durationMs: 5000,
};

const ANSWER_FIXTURE = {
  id: '11111111-1111-4111-8111-111111111111',
  answer: "Earth's tilt changes the angle of sunlight; distance from the Sun is not the cause.",
  groundedClaimIds: ['c1'],
  resume: { atMs: 4000 },
};

const SIGNAL = { kind: 'profanity', severity: 'low', detectorVersion: 'test-1' } as const;

const PURGE_TABLES = [
  'sessions',
  'topics',
  'evidence_packets',
  'lessons',
  'scenes',
  'utterances',
  'notes',
  'tutor_answers',
  'moderation_events',
  'cost_entries',
  'build_events',
  'consents',
] as const;
type PurgeTableName = (typeof PURGE_TABLES)[number];
type TableCounts = Readonly<Record<PurgeTableName, number>>;

const EXPECTED_ONE: Record<PurgeTableName, number> = {
  sessions: 1,
  topics: 1,
  evidence_packets: 1,
  lessons: 1,
  scenes: 1,
  utterances: 1,
  notes: 1,
  tutor_answers: 1,
  moderation_events: 1,
  cost_entries: 1,
  build_events: 1,
  consents: 1,
};

const ZERO_COUNTS: Record<PurgeTableName, number> = {
  sessions: 0,
  topics: 0,
  evidence_packets: 0,
  lessons: 0,
  scenes: 0,
  utterances: 0,
  notes: 0,
  tutor_answers: 0,
  moderation_events: 0,
  cost_entries: 0,
  build_events: 0,
  consents: 0,
};

let app: FastifyInstance;
let db: NodePgDatabase<typeof schema>;
let pool: Awaited<ReturnType<typeof prepareTestDatabase>>['pool'];
let baseUrl: string;
let liveSessionId: string;
let liveLessonId: string;
let livePacketId: string;
let liveNoteId: string;

function clockDaysAgo(days: number): () => Date {
  const at = Date.now() - days * DAY_MS;
  return () => new Date(at);
}

function noteFixture(
  lessonId: string,
  evidencePacketId: string,
  generatedAt = NOW,
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    lessonId,
    lessonVersion: 1,
    evidencePacketId,
    generatedAt,
    title: 'Why Earth has seasons',
    topic: TOPIC,
    sections: [{ heading: 'Tilt shapes sunlight', claimIds: ['c1'] }],
    claims: [{ claimId: 'c1', text: CLAIM_ONE_TEXT }],
    sources: [SOURCE_ONE],
  };
}

async function seedLiveSession(): Promise<string> {
  const session = await createSession(db, { topic: TOPIC, audience: AUDIENCE });
  return session.id;
}

async function seedExpiredSession(): Promise<{ id: string }> {
  const session = await createSession(
    db,
    { topic: TOPIC, audience: AUDIENCE },
    { now: clockDaysAgo(31) },
  );
  return { id: session.id };
}

/** Seeds packet, ready lesson, one scene and its utterance for any session id. */
async function seedReadyLessonFor(
  sessionId: string,
): Promise<{ lessonId: string; packetId: string }> {
  const [topic] = await db
    .select()
    .from(schema.topics)
    .where(eq(schema.topics.sessionId, sessionId));
  if (topic === undefined) throw new Error('session has no topic row');

  const [packet] = await db
    .insert(schema.evidencePackets)
    .values({
      topicId: topic.id,
      schemaVersion: PACKET.schemaVersion,
      researchedAt: new Date(NOW),
      payload: PACKET,
    })
    .returning();
  if (packet === undefined) throw new Error('insert into evidence_packets returned no row');

  const plan: LessonPlan = LessonPlanSchema.parse({ ...PLAN_BASE, evidencePacketId: packet.id });
  const [lesson] = await db
    .insert(schema.lessons)
    .values({
      sessionId,
      evidencePacketId: packet.id,
      plan,
      status: 'ready',
      durationMs: 0,
      readyAt: new Date(NOW),
      version: 1,
    })
    .returning();
  if (lesson === undefined) throw new Error('insert into lessons returned no row');

  const [scene] = await db
    .insert(schema.scenes)
    .values({
      lessonId: lesson.id,
      index: 0,
      idea: SCENE_0.idea,
      cueSheet: SCENE_0.cueSheet,
      sceneSpec: SCENE_0.sceneSpec,
    })
    .returning();
  if (scene === undefined) throw new Error('insert into scenes returned no row');

  await db.insert(schema.utterances).values({
    sceneId: scene.id,
    text: SCENE_0.utteranceText,
    voiceId: VOICE_ID,
    utteranceKey: SCENE_0.utteranceKey,
    startMs: 0,
    durationMs: SCENE_0.durationMs,
    wordTimings: null,
  });

  return { lessonId: lesson.id, packetId: packet.id };
}

async function insertNoteRow(lessonId: string, packetId: string): Promise<string> {
  const [note] = await db
    .insert(schema.notes)
    .values({
      lessonId,
      payload: noteFixture(lessonId, packetId),
      renderedMarkdown: '# Why Earth has seasons',
      renderedFormat: 'markdown',
    })
    .returning({ id: schema.notes.id });
  if (note === undefined) throw new Error('insert into notes returned no row');
  return note.id;
}

/** Inserts a legacy session with expires_at null directly by SQL, plus its topic. */
async function insertNullExpirySession(): Promise<string> {
  const inserted = await pool.query<{ id: string }>(
    `insert into sessions (audience_profile, sensitivity, state, budget_tokens)
     values ($1::jsonb, '{"flags": []}'::jsonb, 'queued', 60000)
     returning id`,
    [JSON.stringify(AUDIENCE)],
  );
  const row = inserted.rows[0];
  if (row === undefined) throw new Error('insert into sessions returned no row');
  await pool.query(
    `insert into topics (session_id, raw_text, normalised_intent, depth)
     values ($1, 'Legacy null expiry', 'Legacy null expiry', 1)`,
    [row.id],
  );
  return row.id;
}

/** One row in every session-owned table, so the cascade is proved table by table. */
async function seedFullExpiredSession(): Promise<{ id: string; lessonId: string }> {
  const session = await createSession(
    db,
    { topic: TOPIC, audience: AUDIENCE },
    { now: clockDaysAgo(31) },
  );
  const { lessonId, packetId } = await seedReadyLessonFor(session.id);
  await insertNoteRow(lessonId, packetId);
  await db.insert(schema.tutorAnswers).values({
    sessionId: session.id,
    lessonId,
    answer: 'Earth leans.',
    resumeAtMs: 0,
    groundedClaimIds: ['c1'],
  });
  await db.insert(schema.moderationEvents).values({
    sessionId: session.id,
    level: 'clear',
    signal: SIGNAL,
    action: 'none',
    reversible: true,
  });
  await db.insert(schema.costEntries).values({
    sessionId: session.id,
    provider: 'mock',
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    artefactKind: 'lesson',
    artefactId: lessonId,
    units: 1,
    estimatedCost: '0.000000',
  });
  await db.insert(schema.buildEvents).values({
    sessionId: session.id,
    seq: 1,
    state: 'ready',
    payload: {},
  });
  return { id: session.id, lessonId };
}

async function countsForSession(sessionId: string): Promise<TableCounts> {
  const { rows } = await pool.query<TableCounts>(
    `select
       (select count(*) from sessions where id = $1)::int as "sessions",
       (select count(*) from topics where session_id = $1)::int as "topics",
       (select count(*) from evidence_packets
          where topic_id in (select id from topics where session_id = $1))::int as "evidence_packets",
       (select count(*) from lessons where session_id = $1)::int as "lessons",
       (select count(*) from scenes
          where lesson_id in (select id from lessons where session_id = $1))::int as "scenes",
       (select count(*) from utterances
          where scene_id in (
            select id from scenes
            where lesson_id in (select id from lessons where session_id = $1)
          ))::int as "utterances",
       (select count(*) from notes
          where lesson_id in (select id from lessons where session_id = $1))::int as "notes",
       (select count(*) from tutor_answers where session_id = $1)::int as "tutor_answers",
       (select count(*) from moderation_events where session_id = $1)::int as "moderation_events",
       (select count(*) from cost_entries where session_id = $1)::int as "cost_entries",
       (select count(*) from build_events where session_id = $1)::int as "build_events",
       (select count(*) from consents where subject_id = $1)::int as "consents"`,
    [sessionId],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('the session count query returned no row');
  return row;
}

async function globalTableCounts(): Promise<TableCounts> {
  const { rows } = await pool.query<TableCounts>(
    `select ${PURGE_TABLES.map(
      (table) => `(select count(*) from ${table})::int as "${table}"`,
    ).join(', ')}`,
  );
  const row = rows[0];
  if (row === undefined) throw new Error('the global count query returned no row');
  return row;
}

async function tableCount(table: 'teachers' | 'app_meta'): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `select count(*)::int as "count" from ${table}`,
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`the ${table} count query returned no row`);
  return row.count;
}

function expectApiRefusal(
  response: { statusCode: number; json: () => unknown },
  status: number,
  code: string,
): void {
  expect(response.statusCode).toBe(status);
  const envelope = ApiErrorSchema.parse(response.json());
  expect(envelope.error.code).toBe(code);
  expect(envelope.error.retryable).toBe(false);
}

describe('retention module', () => {
  it('exports RETENTION_DAYS = 30 and expiresAtFor adds exactly 30 days', async () => {
    const retention = await loadRetention();
    expect(
      retention,
      'apps/server/src/db/retention.ts must exist and export its constants',
    ).toBeDefined();
    if (retention === undefined) return;

    expect(retention.RETENTION_DAYS).toBe(30);
    const created = new Date('2026-12-20T12:00:00.000Z');
    expect(retention.expiresAtFor(created).toISOString()).toBe('2027-01-19T12:00:00.000Z');
    // Negative case: a bad clock value must not produce an Invalid Date expiry.
    expect(() => retention.expiresAtFor(new Date('not a date'))).toThrow();
  });

  it('createSession writes expires_at from the injected clock, so a past clock is born expired', async () => {
    const created = new Date(Date.now() - 1000);
    const view = await createSession(
      db,
      { topic: TOPIC, audience: AUDIENCE },
      { now: () => created },
    );

    expect(view.createdAt).toBe(created.toISOString());
    expect(view.expiresAt).toBe(new Date(created.getTime() + 30 * DAY_MS).toISOString());

    const [sessionRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, view.id));
    expect(sessionRow?.createdAt.toISOString()).toBe(created.toISOString());
    expect(sessionRow?.expiresAt?.toISOString()).toBe(view.expiresAt);

    const bornExpired = await seedExpiredSession();
    const [expiredRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, bornExpired.id));
    expect(expiredRow?.expiresAt?.getTime()).toBeLessThan(Date.now());
  });
});

describe('purgeExpiredSessions', () => {
  it('--dry-run reports the same per-table counts and deletes nothing, then the purge removes the cascade', async () => {
    const purge = await loadPurge();
    expect(
      purge,
      'apps/server/src/db/purge-expired.ts must exist and export purgeExpiredSessions',
    ).toBeDefined();
    if (purge === undefined) return;

    // Clear any expired rows left by earlier tests so the seeded counts are exact.
    await purge.purgeExpiredSessions(db, { dryRun: false });

    const expired = await seedFullExpiredSession();
    const live = await seedLiveSession();
    await pool.query(`insert into app_meta (key, value) values ($1, 'keep')`, [
      `retention-${randomUUID()}`,
    ]);
    const teachersBefore = await tableCount('teachers');
    const appMetaBefore = await tableCount('app_meta');
    expect(teachersBefore).toBe(3);

    const before = await globalTableCounts();
    const dryRun = await purge.purgeExpiredSessions(db, { dryRun: true });
    expect(dryRun).toEqual(EXPECTED_ONE);
    expect(await globalTableCounts()).toEqual(before);

    const real = await purge.purgeExpiredSessions(db, { dryRun: false });
    expect(real).toEqual(dryRun);
    const after = await globalTableCounts();
    for (const table of PURGE_TABLES) {
      expect(before[table] - after[table], table).toBe(1);
    }

    // Every session-owned table is empty for the deleted session.
    expect(await countsForSession(expired.id)).toEqual(ZERO_COUNTS);
    // The live session, the three teachers rows and app_meta survive.
    expect(await countsForSession(live)).toMatchObject({ sessions: 1, topics: 1, consents: 1 });
    expect(await tableCount('teachers')).toBe(teachersBefore);
    expect(await tableCount('app_meta')).toBe(appMetaBefore);
  });

  it('is idempotent: a second run deletes zero rows and reports zero counts', async () => {
    const purge = await loadPurge();
    expect(purge, 'purge-expired module').toBeDefined();
    if (purge === undefined) return;

    await purge.purgeExpiredSessions(db, { dryRun: false });
    await seedFullExpiredSession();

    const first = await purge.purgeExpiredSessions(db, { dryRun: false });
    expect(first).toEqual(EXPECTED_ONE);
    const afterFirst = await globalTableCounts();

    const second = await purge.purgeExpiredSessions(db, { dryRun: false });
    expect(second).toEqual(ZERO_COUNTS);
    expect(await globalTableCounts()).toEqual(afterFirst);
  });

  it('never deletes a null-expiry session inserted by SQL', async () => {
    const purge = await loadPurge();
    expect(purge, 'purge-expired module').toBeDefined();
    if (purge === undefined) return;

    await purge.purgeExpiredSessions(db, { dryRun: false });
    const nullExpiryId = await insertNullExpirySession();
    const expired = await seedFullExpiredSession();
    const live = await seedLiveSession();

    const readNull = await app.inject({ method: 'GET', url: `/api/v1/sessions/${nullExpiryId}` });
    expect(SessionViewSchema.parse(readNull.json()).expiresAt).toBeNull();

    const result = await purge.purgeExpiredSessions(db, { dryRun: false });
    expect(result).toEqual(EXPECTED_ONE);

    const nullRows = await pool.query<{ expires_at: Date | null }>(
      `select expires_at from sessions where id = $1`,
      [nullExpiryId],
    );
    expect(nullRows.rowCount).toBe(1);
    expect(nullRows.rows[0]?.expires_at).toBeNull();
    const stillReadable = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/${nullExpiryId}`,
    });
    expect(stillReadable.statusCode).toBe(200);
    expect(SessionViewSchema.parse(stillReadable.json()).id).toBe(nullExpiryId);

    expect((await countsForSession(live)).sessions).toBe(1);
    expect((await countsForSession(expired.id)).sessions).toBe(0);
  });

  it('the CLI refuses to run when DATABASE_URL is unset, printing a named message and exiting non-zero', () => {
    const serverRoot = fileURLToPath(new URL('../../', import.meta.url));
    const tsxCli = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
    const purgeCli = fileURLToPath(new URL('./purge-expired.ts', import.meta.url));
    const env = { ...process.env };
    delete env['DATABASE_URL'];

    const result = spawnSync(process.execPath, [tsxCli, purgeCli], {
      cwd: serverRoot,
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });

    expect(result.status).not.toBeNull();
    expect(result.status).not.toBe(0);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).toContain('db:purge-expired');
    expect(output).toContain('DATABASE_URL');
    expect(output).toMatch(/refus/i);
  });

  it('the CLI prints the target database name and per-table counts and --dry-run deletes nothing', async () => {
    const purge = await loadPurge();
    expect(purge, 'purge-expired module').toBeDefined();
    if (purge === undefined) return;

    await purge.purgeExpiredSessions(db, { dryRun: false });
    await seedFullExpiredSession();
    const before = await globalTableCounts();

    const serverRoot = fileURLToPath(new URL('../../', import.meta.url));
    const tsxCli = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
    const purgeCli = fileURLToPath(new URL('./purge-expired.ts', import.meta.url));
    const configured = new URL(
      process.env['DATABASE_URL'] ?? 'postgres://sce:sce_dev_password@127.0.0.1:5432/sce_dev',
    );
    configured.hostname = '127.0.0.1';
    configured.pathname = '/sce_test';

    const result = spawnSync(process.execPath, [tsxCli, purgeCli, '--dry-run'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: configured.toString() },
      encoding: 'utf8',
      timeout: 20_000,
    });

    expect(result.status).toBe(0);
    const output = result.stdout;
    expect(output).toContain('Target database: sce_test');
    expect(output).toMatch(/dry run/i);
    for (const table of PURGE_TABLES) {
      expect(output, table).toContain(`${table}: 1`);
    }
    expect(await globalTableCounts()).toEqual(before);

    // Clean up so later tests start without an expired session.
    await purge.purgeExpiredSessions(db, { dryRun: false });
  });
});

describe('expired sessions are indistinguishable from unknown sessions', () => {
  it('GET /api/v1/sessions/:id returns SESSION_NOT_FOUND for an expired session and 200 for a live one', async () => {
    const expired = await seedExpiredSession();
    const before = await countsForSession(expired.id);
    const denied = await app.inject({ method: 'GET', url: `/api/v1/sessions/${expired.id}` });
    expectApiRefusal(denied, 404, 'SESSION_NOT_FOUND');
    expect(await countsForSession(expired.id)).toEqual(before);

    const live = await seedLiveSession();
    const ok = await app.inject({ method: 'GET', url: `/api/v1/sessions/${live}` });
    expect(ok.statusCode).toBe(200);
    expect(SessionViewSchema.parse(ok.json()).id).toBe(live);
  });

  it('POST /api/v1/sessions/:id/build returns SESSION_NOT_FOUND and writes zero rows for an expired session', async () => {
    const expired = await seedExpiredSession();
    const before = await countsForSession(expired.id);
    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${expired.id}/build`,
    });
    expectApiRefusal(denied, 404, 'SESSION_NOT_FOUND');
    expect(await countsForSession(expired.id)).toEqual(before);

    const live = await seedLiveSession();
    const ok = await app.inject({ method: 'POST', url: `/api/v1/sessions/${live}/build` });
    expect(ok.statusCode).toBe(202);
    expect(SessionViewSchema.parse(ok.json()).id).toBe(live);
  });

  it('GET /api/v1/sessions/:id/build/events returns SESSION_NOT_FOUND for an expired session and streams for a live one', async () => {
    const expired = await seedExpiredSession();
    const before = await countsForSession(expired.id);
    const denied = await fetch(`${baseUrl}/api/v1/sessions/${expired.id}/build/events`);
    try {
      expect(denied.status).toBe(404);
      const envelope = ApiErrorSchema.parse(await denied.json());
      expect(envelope.error.code).toBe('SESSION_NOT_FOUND');
    } finally {
      if (!denied.bodyUsed) await denied.body?.cancel();
    }
    expect(await countsForSession(expired.id)).toEqual(before);

    const live = await seedLiveSession();
    const build = await app.inject({ method: 'POST', url: `/api/v1/sessions/${live}/build` });
    expect(build.statusCode).toBe(202);
    const stream = await fetch(`${baseUrl}/api/v1/sessions/${live}/build/events`);
    expect(stream.status).toBe(200);
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const body = await stream.text();
    expect(body).toContain('event: failed');
  });

  it('GET /api/v1/sessions/:id/lesson returns SESSION_NOT_FOUND for an expired session even with a ready lesson', async () => {
    const expired = await seedExpiredSession();
    await seedReadyLessonFor(expired.id);
    const before = await countsForSession(expired.id);
    const denied = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/${expired.id}/lesson`,
    });
    expectApiRefusal(denied, 404, 'SESSION_NOT_FOUND');
    expect(await countsForSession(expired.id)).toEqual(before);

    const ok = await app.inject({ method: 'GET', url: `/api/v1/sessions/${liveSessionId}/lesson` });
    expect(ok.statusCode).toBe(200);
    expect(LessonViewSchema.parse(ok.json()).id).toBe(liveLessonId);
  });

  it('POST /api/v1/sessions/:id/questions returns SESSION_NOT_FOUND and writes zero rows for an expired session', async () => {
    const expired = await seedExpiredSession();
    await seedReadyLessonFor(expired.id);
    const before = await countsForSession(expired.id);
    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${expired.id}/questions`,
      payload: { text: 'Why is it hotter in July?', atMs: 4000 },
    });
    expectApiRefusal(denied, 404, 'SESSION_NOT_FOUND');
    expect(await countsForSession(expired.id)).toEqual(before);

    const ok = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${liveSessionId}/questions`,
      payload: { text: 'Why is it hotter in July?', atMs: 4000 },
    });
    expect(ok.statusCode).toBe(200);
    expect(TutorAnswerSchema.parse(ok.json()).groundedClaimIds).toEqual(['c1']);
  });

  it('POST /api/v1/sessions/:id/notes returns SESSION_NOT_FOUND and writes zero rows for an expired session', async () => {
    const expired = await seedExpiredSession();
    await seedReadyLessonFor(expired.id);
    const before = await countsForSession(expired.id);
    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${expired.id}/notes`,
    });
    expectApiRefusal(denied, 404, 'SESSION_NOT_FOUND');
    expect(await countsForSession(expired.id)).toEqual(before);

    const ok = await app.inject({ method: 'POST', url: `/api/v1/sessions/${liveSessionId}/notes` });
    expect(ok.statusCode).toBe(201);
    expect(NoteViewSchema.parse(ok.json()).payload.sections.length).toBeGreaterThan(0);
  });

  it('POST /api/v1/sessions/:id/signals returns SESSION_NOT_FOUND and writes zero rows for an expired session', async () => {
    const expired = await seedExpiredSession();
    const before = await countsForSession(expired.id);
    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${expired.id}/signals`,
      payload: SIGNAL,
    });
    expectApiRefusal(denied, 404, 'SESSION_NOT_FOUND');
    expect(await countsForSession(expired.id)).toEqual(before);

    const ok = await app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${liveSessionId}/signals`,
      payload: SIGNAL,
    });
    expect(ok.statusCode).toBe(200);
    expect(ModerationDecisionSchema.parse(ok.json()).reversible).toBe(true);
  });

  it('GET /api/v1/notes/:id returns NOTE_NOT_FOUND when the note session is expired and 200 for a live note', async () => {
    const expired = await seedExpiredSession();
    const { lessonId, packetId } = await seedReadyLessonFor(expired.id);
    const noteId = await insertNoteRow(lessonId, packetId);
    const before = await countsForSession(expired.id);
    const denied = await app.inject({ method: 'GET', url: `/api/v1/notes/${noteId}` });
    expectApiRefusal(denied, 404, 'NOTE_NOT_FOUND');
    expect(await countsForSession(expired.id)).toEqual(before);
    // The read filter hides the note; it does not delete it.
    const stillStored = await db
      .select({ id: schema.notes.id })
      .from(schema.notes)
      .where(eq(schema.notes.id, noteId));
    expect(stillStored).toHaveLength(1);

    const ok = await app.inject({ method: 'GET', url: `/api/v1/notes/${liveNoteId}` });
    expect(ok.statusCode).toBe(200);
    expect(NoteViewSchema.parse(ok.json()).id).toBe(liveNoteId);
  });
});

describe('a null expires_at is treated as live', () => {
  it('reads a session inserted by SQL with expires_at null through GET /sessions/:id', async () => {
    const id = await insertNullExpirySession();
    const [row] = await db.select().from(schema.sessions).where(eq(schema.sessions.id, id));
    expect(row?.expiresAt).toBeNull();

    const response = await app.inject({ method: 'GET', url: `/api/v1/sessions/${id}` });
    expect(response.statusCode).toBe(200);
    const view = SessionViewSchema.parse(response.json());
    expect(view.id).toBe(id);
    expect(view.expiresAt).toBeNull();
  });
});

// The expiry comparison lives in one module. This scan keeps every other
// non-test source file from inventing its own expires_at comparison.
const SRC_DIR = fileURLToPath(new URL('../', import.meta.url));
const RETENTION_PATH = join('db', 'retention.ts');
const EXPIRY_NAME = /\bexpiresAt\b|\bexpires_at\b/;
const COMPARISON_TOKENS = /(<=|>=|===|!==|==|!=|<|>|\b(?:lt|lte|gt|gte|eq|ne)\(|now\(\))/;

function expiryComparisonHits(source: string): string[] {
  return source.split('\n').flatMap((line, index) => {
    if (!EXPIRY_NAME.test(line)) return [];
    // `=>` is an arrow, not a greater-than comparison.
    const scrubbed = line.replace(/=>/g, ' ');
    return COMPARISON_TOKENS.test(scrubbed) ? [`line ${index + 1}: ${line.trim()}`] : [];
  });
}

interface ScannedFile {
  readonly path: string;
  readonly source: string;
}

function collectScannedFiles(directory: string): ScannedFile[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectScannedFiles(fullPath);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    return [{ path: fullPath.slice(SRC_DIR.length), source: readFileSync(fullPath, 'utf8') }];
  });
}

const SCANNED_FILES = collectScannedFiles(SRC_DIR);

function fileAt(path: string): ScannedFile {
  const file = SCANNED_FILES.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error(`expected ${path} in the source scan`);
  return file;
}

describe('the expiry predicate has one owner', () => {
  it('positive control: the scanner flags a hand-written expires_at comparison', () => {
    expect(expiryComparisonHits('if (session.expiresAt <= new Date()) return;')).toHaveLength(1);
    expect(expiryComparisonHits('sql`${schema.sessions.expiresAt} < now()`')).toHaveLength(1);
    expect(expiryComparisonHits('where eq(schema.sessions.expiresAt, date)')).toHaveLength(1);
    // Benign lines are not flagged.
    expect(expiryComparisonHits('expiresAt: session.expiresAt?.toISOString() ?? null,')).toEqual(
      [],
    );
    expect(
      expiryComparisonHits("expiresAt: timestamp('expires_at', { withTimezone: true }),"),
    ).toEqual([]);
    const benignArrow = 'const pick = (row) => row.expiresAt;';
    expect(expiryComparisonHits(benignArrow)).toEqual([]);
  });

  it('no source file outside retention.ts contains its own expires_at comparison', () => {
    expect(SCANNED_FILES.length).toBeGreaterThan(10);
    expect(SCANNED_FILES.map((file) => file.path)).toContain(RETENTION_PATH);

    const hits = SCANNED_FILES.filter((file) => file.path !== RETENTION_PATH).flatMap((file) =>
      expiryComparisonHits(file.source).map((hit) => `${file.path}: ${hit}`),
    );
    expect(hits).toEqual([]);
  });

  it('every session read path uses the shared live-session predicate and the purge uses the expiry predicate', () => {
    for (const path of [
      join('modules', 'session', 'session.ts'),
      join('modules', 'lesson', 'lesson.ts'),
      join('modules', 'notes', 'notes.service.ts'),
    ]) {
      const file = fileAt(path);
      expect(file.source, path).toMatch(/from\s+'[^']*db\/retention\.js'/);
      expect(file.source, path).toMatch(/isLiveSession\s*\(/);
    }

    const purge = fileAt(join('db', 'purge-expired.ts'));
    expect(purge.source).toMatch(/from\s+'\.\/retention\.js'/);
    expect(purge.source).toMatch(/isExpiredSession\s*\(/);
    expect(purge.source).not.toMatch(/\bexpiresAt\b|\bexpires_at\b/);
  });
});

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  pool = prepared.pool;

  liveSessionId = await seedLiveSession();
  const ready = await seedReadyLessonFor(liveSessionId);
  liveLessonId = ready.lessonId;
  livePacketId = ready.packetId;
  liveNoteId = await insertNoteRow(liveLessonId, livePacketId);

  const llm = new MockLlmProvider({
    tutor: { fixture: ANSWER_FIXTURE, schemaName: 'TutorAnswerSchema' },
    notes: {
      fixture: noteFixture(liveLessonId, livePacketId),
      schemaName: 'NoteArtifactSchema',
    },
  });
  const buildDeps: BuildDeps = {
    db,
    llm,
    tts: new MockTtsProvider('withWordTimings'),
    provider: 'mock',
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
    now: () => new Date(NOW),
  };

  app = buildApp({ isReady: async () => true, db, buildDeps, limits: GENEROUS_TEST_LIMITS });
  baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
});

afterAll(async () => {
  await app?.close();
  await closeTestDatabase();
});

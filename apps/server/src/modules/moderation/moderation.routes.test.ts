import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiErrorSchema,
  ModerationDecisionSchema,
  ModerationLevelSchema,
  type ModerationDecision,
  type ModerationLevel,
} from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';
import { createSession } from '../session/session.js';

const AUDIENCE = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
} as const;
const VALID_SIGNAL = {
  kind: 'profanity',
  severity: 'low',
  detectorVersion: 'detector-v1',
} as const;
const UNKNOWN_SESSION_ID = '00000000-0000-4000-8000-000000000000';
const FORBIDDEN_KEYS = [
  'media',
  'audio',
  'video',
  'frames',
  'image',
  'dataUrl',
  'base64',
  'url',
  'transcript',
  'text',
  'rawText',
] as const;
const ACTION_BY_LEVEL: Record<ModerationLevel, 'none' | 'warn' | 'mute' | 'pause'> = {
  clear: 'none',
  warned: 'warn',
  muted: 'mute',
  paused: 'pause',
};

let db: NodePgDatabase<typeof schema>;
let pool: Awaited<ReturnType<typeof prepareTestDatabase>>['pool'];

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  pool = prepared.pool;
});

afterAll(async () => {
  await closeTestDatabase();
});

function appFor(): FastifyInstance {
  return buildApp({ isReady: async () => true, db, limits: GENEROUS_TEST_LIMITS });
}

async function seedSession(): Promise<string> {
  const session = await createSession(db, {
    topic: 'Why does Earth have seasons?',
    audience: AUDIENCE,
  });
  return session.id;
}

async function insertEvent(
  sessionId: string,
  level: ModerationLevel,
  createdAt?: string,
): Promise<void> {
  await db.insert(schema.moderationEvents).values({
    sessionId,
    level,
    signal: VALID_SIGNAL,
    action: ACTION_BY_LEVEL[level],
    reversible: true,
    ...(createdAt === undefined ? {} : { createdAt: new Date(createdAt) }),
  });
}

async function postSignal(
  app: FastifyInstance,
  sessionId: string,
  payload?: object | string,
): Promise<{ statusCode: number; json: () => unknown }> {
  const url = `/api/v1/sessions/${sessionId}/signals`;
  if (payload === undefined) {
    return app.inject({ method: 'POST', url });
  }
  if (typeof payload === 'string') {
    return app.inject({
      method: 'POST',
      url,
      payload,
      headers: { 'content-type': 'application/json' },
    });
  }
  return app.inject({ method: 'POST', url, payload });
}

interface TableCounts {
  moderation_events: number;
  cost_entries: number;
  notes: number;
  tutor_answers: number;
  sessions: number;
  build_events: number;
}

async function tableCounts(): Promise<TableCounts> {
  const { rows } = await pool.query<TableCounts>(
    `select
       (select count(*) from moderation_events)::int as moderation_events,
       (select count(*) from cost_entries)::int as cost_entries,
       (select count(*) from notes)::int as notes,
       (select count(*) from tutor_answers)::int as tutor_answers,
       (select count(*) from sessions)::int as sessions,
       (select count(*) from build_events)::int as build_events`,
  );
  const row = rows[0];
  if (row === undefined) throw new Error('the count query returned no row');
  return row;
}

/** Every refusal asserts status, code, ApiErrorSchema envelope and unchanged table counts. */
async function expectRefusal(
  request: () => Promise<{ statusCode: number; json: () => unknown }>,
  status: number,
  code: string,
  messageIncludes: readonly string[] = [],
): Promise<void> {
  const before = await tableCounts();
  const response = await request();
  expect(response.statusCode).toBe(status);
  const parsed = ApiErrorSchema.safeParse(response.json());
  expect(parsed.success, JSON.stringify(response.json())).toBe(true);
  if (!parsed.success) return;
  const { error } = parsed.data;
  expect(error.code).toBe(code);
  expect(error.retryable).toBe(false);
  expect(error.requestId.length).toBeGreaterThan(0);
  for (const fragment of messageIncludes) {
    expect(error.message).toContain(fragment);
  }
  expect(await tableCounts()).toEqual(before);
}

function expectDecision(
  response: { statusCode: number; json: () => unknown },
  expected: ModerationDecision,
): ModerationDecision {
  expect(response.statusCode).toBe(200);
  const decision = ModerationDecisionSchema.parse(response.json());
  expect(decision).toEqual(expected);
  return decision;
}

describe('POST /api/v1/sessions/:id/signals — previous level', () => {
  it('starts from clear when the session has no moderation_events rows', async () => {
    const sessionId = await seedSession();
    const app = appFor();
    try {
      const before = await tableCounts();
      const response = await postSignal(app, sessionId, VALID_SIGNAL);
      expectDecision(response, { level: 'warned', action: 'warn', reversible: true });
      const after = await tableCounts();
      expect(after.moderation_events).toBe(before.moderation_events + 1);
      expect(after.cost_entries).toBe(before.cost_entries);
      expect(after.sessions).toBe(before.sessions);
    } finally {
      await app.close();
    }
  });

  it('escalates from muted after warned then muted rows were recorded', async () => {
    const sessionId = await seedSession();
    await insertEvent(sessionId, 'warned');
    await insertEvent(sessionId, 'muted');
    const app = appFor();
    try {
      const response = await postSignal(app, sessionId, {
        kind: 'profanity',
        severity: 'medium',
        detectorVersion: 'detector-v1',
      });
      expectDecision(response, { level: 'paused', action: 'pause', reversible: true });
    } finally {
      await app.close();
    }
  });

  it('uses the highest-ranked previous level, not the newest row by created_at', async () => {
    const sessionId = await seedSession();
    await insertEvent(sessionId, 'muted', '2026-12-16T12:00:00.000Z');
    await insertEvent(sessionId, 'warned', '2026-12-16T12:00:01.000Z');
    const app = appFor();
    try {
      const response = await postSignal(app, sessionId, {
        kind: 'profanity',
        severity: 'medium',
        detectorVersion: 'detector-v1',
      });
      expectDecision(response, { level: 'paused', action: 'pause', reversible: true });
      const rows = await db
        .select()
        .from(schema.moderationEvents)
        .where(eq(schema.moderationEvents.sessionId, sessionId));
      const newest = rows.find((row) => row.level === 'paused');
      expect(newest?.action).toBe('pause');
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/sessions/:id/signals — sensitivity', () => {
  it('escalates one level further for a session whose sensitivity carries non-empty string flags', async () => {
    const emptySessionId = await seedSession();
    const flaggedSessionId = await seedSession();
    await db
      .update(schema.sessions)
      .set({ sensitivity: { flags: ['elevated'] } })
      .where(eq(schema.sessions.id, flaggedSessionId));
    const app = appFor();
    try {
      const emptyDecision = expectDecision(await postSignal(app, emptySessionId, VALID_SIGNAL), {
        level: 'warned',
        action: 'warn',
        reversible: true,
      });
      const flaggedDecision = expectDecision(
        await postSignal(app, flaggedSessionId, VALID_SIGNAL),
        {
          level: 'muted',
          action: 'mute',
          reversible: true,
        },
      );
      const levels = ModerationLevelSchema.options;
      expect(levels.indexOf(flaggedDecision.level) - levels.indexOf(emptyDecision.level)).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('treats malformed sensitivity jsonb as empty flags', async () => {
    const malformed: unknown[] = [
      { flags: 'elevated' },
      { flags: ['elevated', 7] },
      { flags: null },
      ['elevated'],
      {},
    ];
    const app = appFor();
    try {
      for (const shape of malformed) {
        const sessionId = await seedSession();
        await db
          .update(schema.sessions)
          .set({ sensitivity: shape })
          .where(eq(schema.sessions.id, sessionId));
        expectDecision(await postSignal(app, sessionId, VALID_SIGNAL), {
          level: 'warned',
          action: 'warn',
          reversible: true,
        });
      }
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/sessions/:id/signals — strict body', () => {
  it('rejects every media-shaped or unknown key with 400 VALIDATION_FAILED naming the key and zero rows', async () => {
    const sessionId = await seedSession();
    const app = appFor();
    try {
      for (const key of FORBIDDEN_KEYS) {
        await expectRefusal(
          () => postSignal(app, sessionId, { ...VALID_SIGNAL, [key]: 'SENTINEL_MEDIA' }),
          400,
          'VALIDATION_FAILED',
          [key],
        );
      }
      await expectRefusal(
        () => postSignal(app, sessionId, { ...VALID_SIGNAL, extra: true }),
        400,
        'VALIDATION_FAILED',
        ['extra'],
      );
      // Body validation precedes the session lookup even for an unknown session.
      await expectRefusal(
        () =>
          postSignal(app, UNKNOWN_SESSION_ID, {
            ...VALID_SIGNAL,
            media: 'SENTINEL_MEDIA',
          }),
        400,
        'VALIDATION_FAILED',
        ['media'],
      );
    } finally {
      await app.close();
    }
  });

  it('rejects missing fields, unknown enum values and a data-URL detectorVersion naming the path', async () => {
    const sessionId = await seedSession();
    const app = appFor();
    try {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ severity: 'low', detectorVersion: 'detector-v1' }, 'kind'],
        [{ kind: 'profanity', detectorVersion: 'detector-v1' }, 'severity'],
        [{ kind: 'profanity', severity: 'low' }, 'detectorVersion'],
        [{ kind: 'unknown_kind', severity: 'low', detectorVersion: 'detector-v1' }, 'kind'],
        [{ kind: 'profanity', severity: 'extreme', detectorVersion: 'detector-v1' }, 'severity'],
        [
          {
            kind: 'profanity',
            severity: 'low',
            detectorVersion: 'data:image/png;base64,AAAA',
          },
          'detectorVersion',
        ],
      ];
      for (const [body, field] of cases) {
        await expectRefusal(() => postSignal(app, sessionId, body), 400, 'VALIDATION_FAILED', [
          field,
        ]);
      }
    } finally {
      await app.close();
    }
  });

  it('rejects empty, non-object and absent bodies with 400 VALIDATION_FAILED and zero rows', async () => {
    const sessionId = await seedSession();
    const app = appFor();
    try {
      await expectRefusal(() => postSignal(app, sessionId), 400, 'VALIDATION_FAILED');
      await expectRefusal(() => postSignal(app, sessionId, '{}'), 400, 'VALIDATION_FAILED', [
        'kind',
      ]);
      await expectRefusal(() => postSignal(app, sessionId, '[]'), 400, 'VALIDATION_FAILED');
      await expectRefusal(
        () => postSignal(app, sessionId, '"just a string"'),
        400,
        'VALIDATION_FAILED',
      );
      await expectRefusal(() => postSignal(app, sessionId, 'null'), 400, 'VALIDATION_FAILED');
      await expectRefusal(() => postSignal(app, sessionId, '123'), 400, 'VALIDATION_FAILED');
    } finally {
      await app.close();
    }
  });

  it('rejects a non-uuid path and an unknown session uuid with the ApiErrorSchema envelope, writing zero rows', async () => {
    const app = appFor();
    try {
      await expectRefusal(
        () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/sessions/not-a-uuid/signals',
            payload: VALID_SIGNAL,
          }),
        400,
        'VALIDATION_FAILED',
      );
      await expectRefusal(
        () => postSignal(app, UNKNOWN_SESSION_ID, VALID_SIGNAL),
        404,
        'SESSION_NOT_FOUND',
        [UNKNOWN_SESSION_ID],
      );
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/sessions/:id/signals — success and row shape', () => {
  it('returns 200 with a parsed ModerationDecision and inserts exactly one moderation_events row', async () => {
    const sessionId = await seedSession();
    const app = appFor();
    try {
      const beforeCounts = await tableCounts();
      const [sessionBefore] = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));

      const response = await postSignal(app, sessionId, VALID_SIGNAL);
      const decision = expectDecision(response, {
        level: 'warned',
        action: 'warn',
        reversible: true,
      });

      const afterCounts = await tableCounts();
      expect(afterCounts.moderation_events).toBe(beforeCounts.moderation_events + 1);
      expect(afterCounts.cost_entries).toBe(beforeCounts.cost_entries);
      expect(afterCounts.notes).toBe(beforeCounts.notes);
      expect(afterCounts.tutor_answers).toBe(beforeCounts.tutor_answers);
      expect(afterCounts.sessions).toBe(beforeCounts.sessions);
      expect(afterCounts.build_events).toBe(beforeCounts.build_events);

      const [sessionAfter] = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      expect(sessionAfter).toEqual(sessionBefore);

      const rows = await db
        .select()
        .from(schema.moderationEvents)
        .where(eq(schema.moderationEvents.sessionId, sessionId));
      expect(rows).toHaveLength(1);
      const row = rows[0];
      if (row === undefined) throw new Error('expected one moderation_events row');
      expect(Object.keys(row).sort()).toEqual(
        ['id', 'sessionId', 'level', 'signal', 'action', 'reversible', 'createdAt'].sort(),
      );
      expect(row.id.length).toBeGreaterThan(0);
      expect(row.sessionId).toBe(sessionId);
      expect(row.level).toBe(decision.level);
      expect(row.action).toBe(decision.action);
      expect(row.reversible).toBe(true);
      expect(row.createdAt).toBeInstanceOf(Date);

      const storedSignal = row.signal as Record<string, unknown>;
      expect(Object.keys(storedSignal).sort()).toEqual(['detectorVersion', 'kind', 'severity']);
      expect(storedSignal).toEqual(VALID_SIGNAL);

      const { rows: columns } = await pool.query<{ column_name: string }>(
        `select column_name
           from information_schema.columns
          where table_schema = 'public' and table_name = 'moderation_events'
          order by ordinal_position`,
      );
      expect(columns.map((column) => column.column_name)).toEqual([
        'id',
        'session_id',
        'level',
        'signal',
        'action',
        'reversible',
        'created_at',
      ]);
    } finally {
      await app.close();
    }
  });

  it('writes the event and returns 200 action none when the ladder maps a signal to none', async () => {
    const sessionId = await seedSession();
    await insertEvent(sessionId, 'warned');
    const app = appFor();
    try {
      const before = await tableCounts();
      const response = await postSignal(app, sessionId, VALID_SIGNAL);
      expectDecision(response, { level: 'warned', action: 'none', reversible: true });

      const after = await tableCounts();
      expect(after.moderation_events).toBe(before.moderation_events + 1);
      expect(after.cost_entries).toBe(before.cost_entries);
      expect(after.notes).toBe(before.notes);
      expect(after.tutor_answers).toBe(before.tutor_answers);
      expect(after.sessions).toBe(before.sessions);

      const rows = await db
        .select()
        .from(schema.moderationEvents)
        .where(eq(schema.moderationEvents.sessionId, sessionId));
      expect(rows).toHaveLength(2);
      const noneRows = rows.filter((row) => row.action === 'none');
      expect(noneRows).toHaveLength(1);
      expect(noneRows[0]?.level).toBe('warned');
      expect(noneRows[0]?.reversible).toBe(true);
      expect(noneRows[0]?.signal).toEqual(VALID_SIGNAL);
    } finally {
      await app.close();
    }
  });
});

// Guarded so missing files are assertion failures in the scan tests, not a
// module-level crash that hides the route-test red.
const SERVICE_SOURCE = readSource('./moderation.service.ts');
const ROUTES_SOURCE = readSource('./moderation.routes.ts');
const LADDER_SOURCE = readSource('./ladder.ts');

function readSource(relativePath: string): string {
  const url = new URL(relativePath, import.meta.url);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
}

const IMPORT_SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;

function specifiersIn(source: string): string[] {
  return [...source.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? '');
}

function nonTestModerationSources(): Array<[string, string]> {
  return readdirSync(new URL('.', import.meta.url))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name): [string, string] => [name, readSource(`./${name}`)]);
}

describe('moderation module source scan', () => {
  it('reads the real service, route and ladder files, so no scan passes vacuously', () => {
    expect(SERVICE_SOURCE).toContain('export async function recordSignal');
    expect(SERVICE_SOURCE).toContain('schema.moderationEvents');
    expect(SERVICE_SOURCE).toContain('decide(');
    expect(ROUTES_SOURCE).toContain("'/api/v1/sessions/:id/signals'");
    expect(ROUTES_SOURCE).toContain('ModerationSignalSchema.safeParse');
    expect(ROUTES_SOURCE).toContain('getSession(');
    expect(LADDER_SOURCE).toContain('export function decide');
  });

  it('imports ModerationSignalSchema at runtime, calls decide from ./ladder.js and restates no ladder table', () => {
    expect(specifiersIn(SERVICE_SOURCE)).toContain('@sce/contracts');
    expect(specifiersIn(SERVICE_SOURCE)).toContain('./ladder.js');
    expect(SERVICE_SOURCE).toContain('ModerationSignalSchema');
    expect(SERVICE_SOURCE).toContain('ModerationDecisionSchema.parse');
    expect(SERVICE_SOURCE).toContain('ModerationLevelSchema');
    expect(ROUTES_SOURCE).toContain('ModerationSignalSchema');
    expect(ROUTES_SOURCE).toContain('ModerationDecisionSchema');
    expect(specifiersIn(ROUTES_SOURCE)).toContain('@sce/contracts');
    expect(specifiersIn(ROUTES_SOURCE)).toContain('./moderation.service.js');
    expect(specifiersIn(ROUTES_SOURCE)).toContain('../session/session.js');

    for (const [name, source] of [
      ['moderation.service.ts', SERVICE_SOURCE],
      ['moderation.routes.ts', ROUTES_SOURCE],
    ] as const) {
      expect(source.length, name).toBeGreaterThan(0);
      expect(source, name).not.toMatch(/LEVEL_RANK|ESCALATION_TABLE|NEXT_LEVEL|LEVEL_ACTION/);
      expect(source, name).not.toMatch(/\b(?:kind|severity)\s*(?:===|!==|==|!=)/);
      expect(source, name).not.toMatch(
        /['"](?:low|medium|high|profanity|harassment|sexual_content|self_harm|off_topic)['"]/,
      );
    }
  });

  it('contains no remove or removed literal in any non-test moderation module file', () => {
    const sources = nonTestModerationSources();
    const names = sources.map(([name]) => name).sort();
    expect(names).toEqual(
      expect.arrayContaining(['ladder.ts', 'moderation.routes.ts', 'moderation.service.ts']),
    );
    for (const [name, source] of sources) {
      expect(source.length, name).toBeGreaterThan(0);
      expect(source, name).not.toMatch(/remove/i);
    }
  });

  it('contains no console, logger or request.log and no media or transcript field in any non-test moderation module file', () => {
    const sources = nonTestModerationSources();
    const names = sources.map(([name]) => name).sort();
    expect(names).toEqual(
      expect.arrayContaining(['ladder.ts', 'moderation.routes.ts', 'moderation.service.ts']),
    );
    for (const [name, source] of sources) {
      expect(source.length, name).toBeGreaterThan(0);
      expect(source, name).not.toMatch(/console\./);
      expect(source, name).not.toContain('logger');
      expect(source, name).not.toContain('request.log');
      expect(source, name).not.toMatch(
        /\b(?:media|audio|video|frames|image|dataUrl|base64|url|transcript|text|rawText)\b/i,
      );
    }
  });

  it('writes exactly one moderation_events row and no ledger or other table', () => {
    expect((SERVICE_SOURCE.match(/\.insert\s*\(/g) ?? []).length).toBe(1);
    expect(SERVICE_SOURCE).toContain('insert(schema.moderationEvents)');
    expect(ROUTES_SOURCE).not.toContain('.insert');
    expect(SERVICE_SOURCE).not.toContain('costEntries');
    expect(SERVICE_SOURCE).not.toContain('recordCost');
    expect(SERVICE_SOURCE).not.toContain('schema.notes');
    expect(SERVICE_SOURCE).not.toContain('schema.tutorAnswers');
    for (const [name, source] of [
      ['moderation.service.ts', SERVICE_SOURCE],
      ['moderation.routes.ts', ROUTES_SOURCE],
    ] as const) {
      const forbidden = specifiersIn(source).filter((specifier) =>
        /(cost|ledger|notes|tutor|builder|executor|runner)/i.test(specifier),
      );
      expect(forbidden, name).toEqual([]);
      expect(source, name).not.toMatch(/\.(update|delete)\s*\(/);
    }
    expect(ROUTES_SOURCE).not.toMatch(/\.get\s*\(/);
    expect((ROUTES_SOURCE.match(/app\.post\s*\(/g) ?? []).length).toBe(1);
  });
});

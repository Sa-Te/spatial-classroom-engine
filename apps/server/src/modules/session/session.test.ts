import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiErrorSchema,
  ConsentViewSchema,
  SessionViewSchema,
  type AudienceProfile,
  type SessionView,
} from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';
import { registerSessionRoutes } from './session.routes.js';

const AUDIENCE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
};

const TOPIC = 'Why is it hotter in July?';
const FIXED_GRANTED_AT = new Date('2026-12-16T10:00:00.000Z');
// Built from fragments so the source scan in this file does not flag itself.
const AGE_GATE_PURPOSE = ['age', 'gate'].join('_');

let app: FastifyInstance;
let db: NodePgDatabase<typeof schema>;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  app = buildApp({ isReady: async () => true, db, limits: GENEROUS_TEST_LIMITS });
});

afterAll(async () => {
  // Optional chain: when `beforeAll` fails on an unreachable database there is
  // no app to close, and the named `DatabaseUnreachableError` must stand alone.
  await app?.close();
  await closeTestDatabase();
});

async function rowCounts(): Promise<{ sessions: number; topics: number; consents: number }> {
  const [sessionRows, topicRows, consentRows] = await Promise.all([
    db.select({ id: schema.sessions.id }).from(schema.sessions),
    db.select({ id: schema.topics.id }).from(schema.topics),
    db.select({ id: schema.consents.id }).from(schema.consents),
  ]);
  return {
    sessions: sessionRows.length,
    topics: topicRows.length,
    consents: consentRows.length,
  };
}

describe('POST /api/v1/sessions', () => {
  it('creates a queued session and its topic, returning a validated view', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: true },
    });

    expect(response.statusCode).toBe(201);
    const view: SessionView = SessionViewSchema.parse(response.json());
    expect(view.state).toBe('queued');
    expect(view.topic).toBe(TOPIC);
    expect(view.audience).toEqual(AUDIENCE);
    // P6-retention: the view carries created_at + 30 days, written by createSession.
    expect(view.expiresAt).not.toBeNull();
    expect(Date.parse(view.expiresAt ?? '') - Date.parse(view.createdAt)).toBe(
      30 * 24 * 60 * 60 * 1000,
    );

    const [sessionRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, view.id));
    // The documented placeholders (TECHNICAL_DESIGN §13): no T20 input writes these.
    expect(sessionRow?.state).toBe('queued');
    expect(sessionRow?.budgetTokens).toBe(60_000);
    expect(sessionRow?.sensitivity).toEqual({ flags: [] });

    const [topicRow] = await db
      .select()
      .from(schema.topics)
      .where(eq(schema.topics.sessionId, view.id));
    expect(topicRow).toMatchObject({
      rawText: TOPIC,
      normalisedIntent: TOPIC,
      depth: 1,
    });
  });

  it('rejects a missing or empty topic with a typed 400', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { audience: AUDIENCE, ageGateAccepted: true },
    });

    expect(missing.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(missing.json()).error.code).toBe('VALIDATION_FAILED');

    const empty = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { topic: '', audience: AUDIENCE, ageGateAccepted: true },
    });

    expect(empty.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(empty.json()).error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects an audience outside the contract with a typed 400', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      // `pace` is a closed set; a shallower check would accept this.
      payload: {
        topic: TOPIC,
        audience: { ...AUDIENCE, pace: 'fast' },
        ageGateAccepted: true,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects an unknown body field with a typed 400', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      // §14 says the body is strict; a dropped extra key would hide it.
      payload: { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: true, extra: true },
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects a non-object body with the gate error before shape validation', async () => {
    const before = await rowCounts();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: [],
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('AGE_GATE_REQUIRED');
    expect(await rowCounts()).toEqual(before);
  });

  it.each([
    ['missing ageGateAccepted', { topic: TOPIC, audience: AUDIENCE }],
    ['ageGateAccepted false', { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: false }],
    ['ageGateAccepted string true', { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: 'true' }],
    ['ageGateAccepted number 1', { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: 1 }],
  ])('refuses %s with 400 AGE_GATE_REQUIRED and writes zero rows', async (_label, payload) => {
    const before = await rowCounts();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload,
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('AGE_GATE_REQUIRED');
    expect(await rowCounts()).toEqual(before);
  });

  it('checks the gate before topic, audience and teacherId validation', async () => {
    const before = await rowCounts();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: {
        topic: '',
        audience: { ...AUDIENCE, pace: 'fast' },
        teacherId: 'teacher.unknown',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('AGE_GATE_REQUIRED');
    expect(await rowCounts()).toEqual(before);
  });

  it('records the consent in one transaction with the injected clock and the new session id', async () => {
    const clockedApp = Fastify({ logger: false });
    registerSessionRoutes(clockedApp, db, { now: () => FIXED_GRANTED_AT });

    try {
      const response = await clockedApp.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: true },
      });

      expect(response.statusCode).toBe(201);
      const view = SessionViewSchema.parse(response.json());

      const sessionRows = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, view.id));
      expect(sessionRows).toHaveLength(1);

      const topicRows = await db
        .select()
        .from(schema.topics)
        .where(eq(schema.topics.sessionId, view.id));
      expect(topicRows).toHaveLength(1);

      const consentRows = await db
        .select()
        .from(schema.consents)
        .where(eq(schema.consents.subjectId, view.id));
      expect(consentRows).toHaveLength(1);
      const consentRow = consentRows[0];
      if (consentRow === undefined) {
        throw new Error('insert into consents returned no row');
      }

      expect(consentRow.subjectId).toBe(view.id);
      expect(consentRow.purpose).toBe(AGE_GATE_PURPOSE);
      expect(consentRow.version).toBe('1');
      expect(consentRow.grantedAt.toISOString()).toBe(FIXED_GRANTED_AT.toISOString());
      expect(consentRow.withdrawnAt).toBeNull();

      const consentView = ConsentViewSchema.parse({
        subjectId: consentRow.subjectId,
        purpose: consentRow.purpose,
        version: consentRow.version,
        grantedAt: consentRow.grantedAt.toISOString(),
      });
      expect(consentView.subjectId).toBe(view.id);
    } finally {
      await clockedApp.close();
    }
  });

  it.each(['birthDate', 'dateOfBirth', 'dob', 'age'])(
    'rejects the unsupported field %s with 400 VALIDATION_FAILED',
    async (field) => {
      const before = await rowCounts();

      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: {
          topic: TOPIC,
          audience: AUDIENCE,
          ageGateAccepted: true,
          [field]: field === 'age' ? 17 : '2000-01-01',
        },
      });

      expect(response.statusCode).toBe(400);
      const error = ApiErrorSchema.parse(response.json()).error;
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.message).toContain(field);
      expect(await rowCounts()).toEqual(before);
    },
  );

  it('defaults teacherId to teacher.maya and persists it in sessions.teacher_id', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: true },
    });

    expect(response.statusCode).toBe(201);
    const view = SessionViewSchema.parse(response.json());
    const [sessionRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, view.id));
    expect(sessionRow?.teacherId).toBe('teacher.maya');
  });

  it('persists a valid non-default teacherId in sessions.teacher_id', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: {
        topic: TOPIC,
        audience: AUDIENCE,
        ageGateAccepted: true,
        teacherId: 'teacher.sol',
      },
    });

    expect(response.statusCode).toBe(201);
    const view = SessionViewSchema.parse(response.json());
    const [sessionRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, view.id));
    expect(sessionRow?.teacherId).toBe('teacher.sol');
  });

  it('rejects an unknown teacherId with 400 VALIDATION_FAILED naming teacherId and writes zero rows', async () => {
    const before = await rowCounts();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: {
        topic: TOPIC,
        audience: AUDIENCE,
        ageGateAccepted: true,
        teacherId: 'teacher.unknown',
      },
    });

    expect(response.statusCode).toBe(400);
    const error = ApiErrorSchema.parse(response.json()).error;
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toContain('teacherId');
    expect(await rowCounts()).toEqual(before);
  });

  it('rejects an empty teacherId with 400 VALIDATION_FAILED naming teacherId and writes zero rows', async () => {
    const before = await rowCounts();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: {
        topic: TOPIC,
        audience: AUDIENCE,
        ageGateAccepted: true,
        teacherId: '',
      },
    });

    expect(response.statusCode).toBe(400);
    const error = ApiErrorSchema.parse(response.json()).error;
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toContain('teacherId');
    expect(await rowCounts()).toEqual(before);
  });

  it('rejects a non-string teacherId with 400 VALIDATION_FAILED naming teacherId and writes zero rows', async () => {
    const before = await rowCounts();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: {
        topic: TOPIC,
        audience: AUDIENCE,
        ageGateAccepted: true,
        teacherId: 42,
      },
    });

    expect(response.statusCode).toBe(400);
    const error = ApiErrorSchema.parse(response.json()).error;
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toContain('teacherId');
    expect(await rowCounts()).toEqual(before);
  });

  it('keeps the SessionView at six fields with no teacherId', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: {
        topic: TOPIC,
        audience: AUDIENCE,
        ageGateAccepted: true,
        teacherId: 'teacher.sol',
      },
    });

    expect(response.statusCode).toBe(201);
    const body: unknown = response.json();
    expect(body).not.toHaveProperty('teacherId');
    const view = SessionViewSchema.parse(body);
    expect(Object.keys(view).sort()).toEqual([
      'audience',
      'createdAt',
      'expiresAt',
      'id',
      'state',
      'topic',
    ]);
  });
});

describe('GET /api/v1/sessions/:id', () => {
  it('returns the created session, parsed by the view schema', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { topic: TOPIC, audience: AUDIENCE, ageGateAccepted: true },
    });
    const createdView = SessionViewSchema.parse(created.json());

    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/${createdView.id}`,
    });

    expect(fetched.statusCode).toBe(200);
    expect(SessionViewSchema.parse(fetched.json())).toEqual(createdView);
  });

  it('returns SESSION_NOT_FOUND for a well-formed uuid with no row', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/sessions/${randomUUID()}`,
    });

    expect(response.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('SESSION_NOT_FOUND');
  });

  it('returns a typed 400 for a non-uuid id instead of a Postgres cast error', async () => {
    // Asked directly, Postgres refuses the text, so without the parameter guard
    // the route's rejection would surface to the client as a 500.
    await expect(
      db.select().from(schema.sessions).where(eq(schema.sessions.id, 'not-a-uuid')),
    ).rejects.toThrow();

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/sessions/not-a-uuid',
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
  });
});

// The gate is server-authoritative: no environment variable or feature flag
// can turn it off (P4-dod-5). These scans keep the forbidden tokens out of the
// test file's own bytes by assembling them from fragments.
const SRC_DIR = fileURLToPath(new URL('../../', import.meta.url));
const PROCESS_ENV = ['process', 'env'].join('.');
const GATE_PURPOSE_TOKEN = ['age', 'gate'].join('_');
const GATE_DISABLED_FLAG_TOKEN = ['AGE', 'GATE', 'DISABLED'].join('_');
const SKIP_GATE_FLAG_TOKEN = ['skip', 'Age', 'Gate'].join('');
const DISABLE_GATE_FLAG_TOKEN = ['disable', 'Age', 'Gate'].join('');
const GATE_FLAG_TOKENS = [
  GATE_PURPOSE_TOKEN,
  GATE_DISABLED_FLAG_TOKEN,
  SKIP_GATE_FLAG_TOKEN,
  DISABLE_GATE_FLAG_TOKEN,
] as const;
const ALLOWED_PURPOSE_LINE = `purpose: '${GATE_PURPOSE_TOKEN}',`;
const ALLOWED_PURPOSE_CHECK_LINE = `check('consents_purpose_check', sql\`\${table.purpose} = '${GATE_PURPOSE_TOKEN}'\`),`;

interface AllowedConsentPurposeLine {
  readonly path: string;
  readonly line: string;
}

const ALLOWED_CONSENT_PURPOSE_LINES: readonly AllowedConsentPurposeLine[] = [
  { path: join('modules', 'session', 'session.ts'), line: ALLOWED_PURPOSE_LINE },
  { path: join('db', 'schema.ts'), line: ALLOWED_PURPOSE_CHECK_LINE },
  { path: join('db', 'schema.test.ts'), line: ALLOWED_PURPOSE_LINE },
];

interface ScannedFile {
  readonly path: string;
  readonly source: string;
}

function collectTypeScriptFiles(directory: string): ScannedFile[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectTypeScriptFiles(fullPath);
    return entry.name.endsWith('.ts')
      ? [{ path: fullPath.slice(SRC_DIR.length), source: readFileSync(fullPath, 'utf8') }]
      : [];
  });
}

/**
 * The consent purpose literal is required by the database check, so only the
 * exact consent-purpose lines in the named files are legitimate occurrences.
 * Any other occurrence, even one naming `purpose`, is a bypass-flag candidate.
 */
function isAllowedConsentPurposeLine(path: string, line: string): boolean {
  const trimmed = line.trim();
  return ALLOWED_CONSENT_PURPOSE_LINES.some(
    (allowed) => allowed.path === path && allowed.line === trimmed,
  );
}

function gateFlagHits(source: string, path = ''): string[] {
  return source.split('\n').flatMap((line, index) =>
    GATE_FLAG_TOKENS.filter((token) => {
      if (!line.includes(token)) return false;
      return !(token === GATE_PURPOSE_TOKEN && isAllowedConsentPurposeLine(path, line));
    }).map((token) => `line ${index + 1}: ${token}`),
  );
}

function processEnvHits(source: string): number[] {
  return source
    .split('\n')
    .flatMap((line, index) => (line.includes(PROCESS_ENV) ? [index + 1] : []));
}

const SOURCE_FILES = collectTypeScriptFiles(SRC_DIR);

describe('the 16+ gate cannot be bypassed by an env var or flag', () => {
  it('positive control: the scanner detects a probe carrying the generated tokens and process.env', () => {
    const purposeOnlyBypass = `if (input.purpose === '${GATE_PURPOSE_TOKEN}') return;`;
    const probe = [
      `if (${PROCESS_ENV}.${GATE_DISABLED_FLAG_TOKEN} === '1') return;`,
      `if (${PROCESS_ENV}.${GATE_DISABLED_FLAG_TOKEN} === '1' && purpose === 'create') return;`,
      `const ${SKIP_GATE_FLAG_TOKEN} = true;`,
      `const ${SKIP_GATE_FLAG_TOKEN} = input.purpose === '${GATE_PURPOSE_TOKEN}';`,
      purposeOnlyBypass,
      `const ${DISABLE_GATE_FLAG_TOKEN} = true;`,
      `const ${GATE_PURPOSE_TOKEN}Flag = true;`,
    ].join('\n');

    const hits = gateFlagHits(probe);
    for (const token of GATE_FLAG_TOKENS) {
      expect(
        hits.some((hit) => hit.includes(token)),
        token,
      ).toBe(true);
    }
    expect(hits).toContain(`line 5: ${GATE_PURPOSE_TOKEN}`);
    expect(probe).toContain(PROCESS_ENV);
    expect(processEnvHits(probe)).toHaveLength(2);
    expect(gateFlagHits('const topic = "seasons";')).toEqual([]);
    expect(gateFlagHits(ALLOWED_PURPOSE_LINE, join('modules', 'session', 'session.ts'))).toEqual(
      [],
    );
    expect(
      gateFlagHits(ALLOWED_PURPOSE_LINE, join('modules', 'session', 'session.routes.ts')),
    ).toEqual([`line 1: ${GATE_PURPOSE_TOKEN}`]);
  });

  it('reads no process.env in the session module', () => {
    const moduleSource = readFileSync(new URL('./session.ts', import.meta.url), 'utf8');
    const routeSource = readFileSync(new URL('./session.routes.ts', import.meta.url), 'utf8');

    expect(processEnvHits(moduleSource)).toEqual([]);
    expect(processEnvHits(routeSource)).toEqual([]);
  });

  it('contains no gate-bypass flag token anywhere under apps/server/src', () => {
    // Non-vacuous: the tree really contains the session module being guarded.
    expect(SOURCE_FILES.length).toBeGreaterThan(0);
    expect(SOURCE_FILES.map((file) => file.path)).toContain(
      join('modules', 'session', 'session.ts'),
    );
    expect(SOURCE_FILES.map((file) => file.path)).toContain(
      join('modules', 'session', 'session.routes.ts'),
    );

    const hits = SOURCE_FILES.flatMap((file) =>
      gateFlagHits(file.source, file.path).map((hit) => `${file.path}: ${hit}`),
    );
    expect(hits).toEqual([]);
  });
});

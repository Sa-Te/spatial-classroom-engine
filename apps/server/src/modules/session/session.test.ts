import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiErrorSchema,
  SessionViewSchema,
  type AudienceProfile,
  type SessionView,
} from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';

const AUDIENCE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
};

const TOPIC = 'Why is it hotter in July?';

let app: FastifyInstance;
let db: NodePgDatabase<typeof schema>;

beforeAll(async () => {
  const prepared = await prepareTestDatabase();
  db = prepared.db;
  app = buildApp({ isReady: async () => true, db });
});

afterAll(async () => {
  // Optional chain: when `beforeAll` fails on an unreachable database there is
  // no app to close, and the named `DatabaseUnreachableError` must stand alone.
  await app?.close();
  await closeTestDatabase();
});

describe('POST /api/v1/sessions', () => {
  it('creates a queued session and its topic, returning a validated view', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { topic: TOPIC, audience: AUDIENCE },
    });

    expect(response.statusCode).toBe(201);
    const view: SessionView = SessionViewSchema.parse(response.json());
    expect(view.state).toBe('queued');
    expect(view.topic).toBe(TOPIC);
    expect(view.audience).toEqual(AUDIENCE);
    expect(view.expiresAt).toBeNull();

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
      payload: { audience: AUDIENCE },
    });

    expect(missing.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(missing.json()).error.code).toBe('VALIDATION_FAILED');

    const empty = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { topic: '', audience: AUDIENCE },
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
      payload: { topic: TOPIC, audience: AUDIENCE, extra: true },
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects a body that is not an object with a typed 400', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: [],
    });

    expect(response.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
  });
});

describe('GET /api/v1/sessions/:id', () => {
  it('returns the created session, parsed by the view schema', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { topic: TOPIC, audience: AUDIENCE },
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

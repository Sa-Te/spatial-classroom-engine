import { readFileSync } from 'node:fs';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import * as schema from './db/schema.js';
import { GENEROUS_TEST_LIMITS } from './test-helpers/limits.js';

const DEFAULT_ORIGIN = 'http://localhost:3000';
const SECOND_ORIGIN = 'https://app.example';
const FOREIGN_ORIGIN = 'http://evil.example';
const SESSION_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';

const ORIGINAL_CORS_ORIGINS = process.env.CORS_ORIGINS;

beforeEach(() => {
  delete process.env.CORS_ORIGINS;
});

afterEach(() => {
  if (ORIGINAL_CORS_ORIGINS === undefined) {
    delete process.env.CORS_ORIGINS;
  } else {
    process.env.CORS_ORIGINS = ORIGINAL_CORS_ORIGINS;
  }
});

/**
 * A minimal in-memory stand-in for the drizzle chain the teachers route uses.
 * The CORS suite must not touch Postgres, so it provides one seeded TeacherView
 * row through `select().from().orderBy()` and nothing else.
 */
function fakeTeachersDb(): NodePgDatabase<typeof schema> {
  const rows: Array<typeof schema.teachers.$inferSelect> = [
    {
      id: 'teacher.maya',
      displayName: 'Maya',
      archetype: 'warm Socratic explainer',
      voiceId: 'voice.maya',
      registerByAge: { '16+': 'Warm Socratic register for learners aged sixteen and over.' },
      style: 'Warm, questioning tone.',
      avatarRef: 'procedural.teacher.a',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  ];

  const query = {
    from: () => query,
    orderBy: async () => rows,
  };

  const db = {
    select: () => query,
  };

  return db as unknown as NodePgDatabase<typeof schema>;
}

function teachersApp(): FastifyInstance {
  return buildApp({
    isReady: async () => true,
    db: fakeTeachersDb(),
    limits: GENEROUS_TEST_LIMITS,
  });
}

function headerValue(response: LightMyRequestResponse, name: string): string | undefined {
  const value = response.headers[name];
  if (Array.isArray(value)) {
    return value.join(', ');
  }
  if (value === undefined) {
    return undefined;
  }
  return String(value);
}

function accessControlHeaders(response: LightMyRequestResponse): string[] {
  return Object.keys(response.headers).filter((name) =>
    name.toLowerCase().startsWith('access-control-'),
  );
}

describe('CORS allowlist for the learner web origin', () => {
  it('allows GET /api/v1/teachers from the default learner origin with Vary: Origin', async () => {
    const app = teachersApp();

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/teachers',
        headers: { origin: DEFAULT_ORIGIN },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject([{ id: 'teacher.maya' }]);
      expect(headerValue(response, 'access-control-allow-origin')).toBe(DEFAULT_ORIGIN);
      expect(headerValue(response, 'vary') ?? '').toMatch(/\bOrigin\b/i);
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('answers an allowed OPTIONS preflight on /api/v1/sessions instead of 404', async () => {
    const app = teachersApp();

    try {
      const response = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/sessions',
        headers: {
          origin: DEFAULT_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(headerValue(response, 'access-control-allow-origin')).toBe(DEFAULT_ORIGIN);
      expect(headerValue(response, 'access-control-allow-methods')).toBe('GET, POST, OPTIONS');
      expect(headerValue(response, 'access-control-allow-methods') ?? '').toMatch(/\bPOST\b/);
      expect(headerValue(response, 'access-control-allow-headers')).toBe(
        'Content-Type, Last-Event-ID',
      );
      expect(headerValue(response, 'access-control-allow-headers')?.toLowerCase() ?? '').toContain(
        'content-type',
      );
      expect(headerValue(response, 'access-control-max-age')).toBe('600');
      expect(headerValue(response, 'vary') ?? '').toMatch(/\bOrigin\b/i);
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('allows a preflight requesting content-type and last-event-id with no wildcard and no credentials', async () => {
    const app = teachersApp();

    try {
      const response = await app.inject({
        method: 'OPTIONS',
        url: `/api/v1/sessions/${SESSION_ID}/build/events`,
        headers: {
          origin: DEFAULT_ORIGIN,
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'content-type, last-event-id',
        },
      });

      expect(response.statusCode).toBe(204);
      const allowOrigin = headerValue(response, 'access-control-allow-origin');
      expect(allowOrigin).toBe(DEFAULT_ORIGIN);
      expect(allowOrigin).not.toBe('*');
      const allowHeaders = headerValue(response, 'access-control-allow-headers') ?? '';
      expect(allowHeaders).toBe('Content-Type, Last-Event-ID');
      expect(allowHeaders.toLowerCase()).toContain('content-type');
      expect(allowHeaders.toLowerCase()).toContain('last-event-id');
      expect(allowHeaders).not.toContain('*');
      expect(headerValue(response, 'access-control-allow-methods')).toBe('GET, POST, OPTIONS');
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
      expect(accessControlHeaders(response)).not.toContain('access-control-allow-credentials');
    } finally {
      await app.close();
    }
  });

  it('emits no allow-origin for a foreign origin on GET or preflight', async () => {
    const app = teachersApp();

    try {
      const getResponse = await app.inject({
        method: 'GET',
        url: '/api/v1/teachers',
        headers: { origin: FOREIGN_ORIGIN },
      });
      expect(getResponse.statusCode).toBe(200);
      expect(getResponse.headers['access-control-allow-origin']).toBeUndefined();
      // @fastify/cors sets Vary: Origin from the configured list on every
      // response, including a disallowed origin (pinned, T56).
      expect(headerValue(getResponse, 'vary')).toBe('Origin');

      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/sessions',
        headers: {
          origin: FOREIGN_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
      // A disallowed origin is not a preflight at all: the wildcard OPTIONS
      // route falls through to notFound (pinned, T56).
      expect(preflight.statusCode).toBe(404);
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('leaves requests without an Origin header unchanged with no access-control headers', async () => {
    const app = teachersApp();

    try {
      const live = await app.inject({ method: 'GET', url: '/health/live' });
      expect(live.statusCode).toBe(200);
      expect(live.json()).toMatchObject({ status: 'ok', service: 'sce-server' });
      expect(accessControlHeaders(live)).toEqual([]);
      // Vary: Origin is the plugin's list-origin cache signal; it is not an
      // access-control-* header and carries no origin permission.
      expect(headerValue(live, 'vary')).toBe('Origin');

      const teachers = await app.inject({ method: 'GET', url: '/api/v1/teachers' });
      expect(teachers.statusCode).toBe(200);
      expect(accessControlHeaders(teachers)).toEqual([]);

      const missing = await app.inject({ method: 'GET', url: '/api/v1/nope' });
      expect(missing.statusCode).toBe(404);
      expect(accessControlHeaders(missing)).toEqual([]);

      const noOriginOptions = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/teachers',
      });
      expect(noOriginOptions.statusCode).toBe(404);
      expect(accessControlHeaders(noOriginOptions)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('keeps an unknown path at 404 while still allowing an allowed origin to read it', async () => {
    const app = teachersApp();

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/nope',
        headers: { origin: DEFAULT_ORIGIN },
      });

      expect(response.statusCode).toBe(404);
      expect(headerValue(response, 'access-control-allow-origin')).toBe(DEFAULT_ORIGIN);
      expect(headerValue(response, 'vary') ?? '').toMatch(/\bOrigin\b/i);
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('parses a custom CORS_ORIGINS list, trimming entries and dropping blanks', async () => {
    process.env.CORS_ORIGINS = ` ${DEFAULT_ORIGIN} , , ${SECOND_ORIGIN} `;
    const app = teachersApp();

    try {
      for (const origin of [DEFAULT_ORIGIN, SECOND_ORIGIN]) {
        const response = await app.inject({
          method: 'GET',
          url: '/api/v1/teachers',
          headers: { origin },
        });
        expect(response.statusCode).toBe(200);
        expect(headerValue(response, 'access-control-allow-origin')).toBe(origin);
      }

      const foreign = await app.inject({
        method: 'GET',
        url: '/api/v1/teachers',
        headers: { origin: FOREIGN_ORIGIN },
      });
      expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('falls back to the default origin when CORS_ORIGINS is blank or only whitespace', async () => {
    process.env.CORS_ORIGINS = ' ,  , ';
    const app = teachersApp();

    try {
      const allowed = await app.inject({
        method: 'GET',
        url: '/api/v1/teachers',
        headers: { origin: DEFAULT_ORIGIN },
      });
      expect(headerValue(allowed, 'access-control-allow-origin')).toBe(DEFAULT_ORIGIN);

      const foreign = await app.inject({
        method: 'GET',
        url: '/api/v1/teachers',
        headers: { origin: SECOND_ORIGIN },
      });
      expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('never emits a wildcard or credentials header even when CORS_ORIGINS is "*"', async () => {
    process.env.CORS_ORIGINS = '*';
    const app = teachersApp();

    try {
      const defaultResponse = await app.inject({
        method: 'GET',
        url: '/api/v1/teachers',
        headers: { origin: DEFAULT_ORIGIN },
      });
      expect(headerValue(defaultResponse, 'access-control-allow-origin')).toBe(DEFAULT_ORIGIN);
      expect(headerValue(defaultResponse, 'access-control-allow-origin')).not.toBe('*');
      expect(accessControlHeaders(defaultResponse)).not.toContain(
        'access-control-allow-credentials',
      );

      const foreign = await app.inject({
        method: 'GET',
        url: '/api/v1/teachers',
        headers: { origin: FOREIGN_ORIGIN },
      });
      expect(foreign.headers['access-control-allow-origin']).toBeUndefined();

      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/sessions',
        headers: {
          origin: FOREIGN_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      expect(accessControlHeaders(preflight)).not.toContain('access-control-allow-origin');
    } finally {
      await app.close();
    }
  });

  it('registers CORS before every route and never configures a wildcard or credentials', () => {
    const source = readFileSync(new URL('./app.ts', import.meta.url), 'utf8');

    const corsIndex = source.indexOf('app.register(cors');
    expect(corsIndex).toBeGreaterThan(-1);
    expect(source.indexOf("app.get('/health/live'")).toBeGreaterThan(corsIndex);

    expect(source).not.toMatch(/origin:\s*true/);
    expect(source).not.toMatch(/origin:\s*['"]\*['"]/);
    expect(source).not.toMatch(/credentials:\s*true/);
    expect(source).not.toMatch(/access-control-allow-credentials/i);
    expect(source).toContain("allowedHeaders: ['Content-Type', 'Last-Event-ID']");
    expect(source).not.toMatch(/allowedHeaders:[^\n]*\*/);
  });
});

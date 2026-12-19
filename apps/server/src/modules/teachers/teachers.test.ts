import { existsSync, readFileSync } from 'node:fs';

import { asc } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TeacherViewSchema, type TeacherView } from '@sce/contracts';

import { buildApp } from '../../app.js';
import * as schema from '../../db/schema.js';
import { closeTestDatabase, prepareTestDatabase } from '../../db/test-database.js';
import { GENEROUS_TEST_LIMITS } from '../../test-helpers/limits.js';

/** Signed persona set (`P4-personas`), in ascending id order. */
const SIGNED_IDS = ['teacher.maya', 'teacher.nia', 'teacher.sol'];

/**
 * Brand, franchise and real-person names that must never appear in persona
 * text (AGENTS.md §1.2 invariant 14, ADR 0013). Includes the three examples
 * AGENTS names because a list that omits them proves nothing about those.
 */
const RESERVED_WORDS = [
  'spider-man',
  'spiderman',
  'elsa',
  'goku',
  'batman',
  'superman',
  'wonder woman',
  'iron man',
  'avengers',
  'marvel',
  'disney',
  'pixar',
  'mickey',
  'harry potter',
  'hogwarts',
  'pokemon',
  'pikachu',
  'naruto',
  'doraemon',
  'barbie',
  'star wars',
  'yoda',
  'darth vader',
  'mario',
  'sonic',
  'hello kitty',
  'einstein',
  'newton',
  'curie',
  'tesla',
  'socrates',
  'plato',
  'aristotle',
  'shakespeare',
  'youtube',
  'tiktok',
  'netflix',
  'openai',
  'chatgpt',
  'google',
];

const MIGRATION_PATH = new URL('../../../drizzle/0006_seed_teachers.sql', import.meta.url);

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

function toView(row: typeof schema.teachers.$inferSelect): TeacherView {
  return TeacherViewSchema.parse({
    id: row.id,
    displayName: row.displayName,
    archetype: row.archetype,
    voiceId: row.voiceId,
    registerByAge: row.registerByAge,
    style: row.style,
    avatarRef: row.avatarRef,
  });
}

function reservedHits(text: string): string[] {
  const lower = text.toLowerCase();
  return RESERVED_WORDS.filter((word) => lower.includes(word));
}

function textColumns(row: typeof schema.teachers.$inferSelect): string[] {
  return [
    row.id,
    row.displayName,
    row.archetype,
    row.voiceId,
    row.style,
    row.avatarRef,
    JSON.stringify(row.registerByAge),
  ];
}

describe('teachers seed (migration 0006)', () => {
  it('seeds exactly the three signed personas, each valid under TeacherViewSchema', async () => {
    const rows = await db.select().from(schema.teachers).orderBy(asc(schema.teachers.id));

    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.id)).toEqual(SIGNED_IDS);

    for (const row of rows) {
      expect(row.id, 'id shape').toMatch(/^teacher\.[a-z]+$/);
      const view = toView(row);
      expect(Object.keys(view.registerByAge)).toEqual(['16+']);
      // Non-empty fields are enforced by TeacherViewSchema; assert one value so
      // a schema that suddenly accepted '' would not slip through silently.
      expect(view.displayName.trim().length).toBeGreaterThan(0);
      expect(view.registerByAge['16+'].trim().length).toBeGreaterThan(0);
      expect(view.style.trim().length).toBeGreaterThan(0);
    }
  });

  it('has no reservation word in any text column of any seeded row', async () => {
    // Positive control: the scanner must catch a known-bad text before it is
    // trusted to report an empty hit list for the real rows.
    expect(reservedHits('A note about Spider-Man, Elsa and Goku.').sort()).toEqual(
      ['elsa', 'goku', 'spider-man'].sort(),
    );

    const rows = await db.select().from(schema.teachers);
    expect(rows).toHaveLength(3);

    for (const row of rows) {
      for (const text of textColumns(row)) {
        expect(reservedHits(text), `reserved word in ${row.id}: ${text}`).toEqual([]);
      }
    }
  });

  it('re-executing the seed SQL keeps the count at three (ON CONFLICT DO NOTHING)', async () => {
    expect(existsSync(MIGRATION_PATH), 'migration 0006 exists').toBe(true);
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    expect(statements).toHaveLength(1);

    const { pool } = await prepareTestDatabase();
    await pool.query(statements[0] ?? '');

    const rows = await db.select().from(schema.teachers).orderBy(asc(schema.teachers.id));
    expect(rows.map((row) => row.id)).toEqual(SIGNED_IDS);
  });
});

describe('GET /api/v1/teachers', () => {
  it('returns 200 with the three TeacherViews ordered by id ascending', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/teachers' });

    expect(response.statusCode).toBe(200);
    const body: unknown = response.json();
    expect(Array.isArray(body)).toBe(true);
    const teachers = (body as unknown[]).map((item) => TeacherViewSchema.parse(item));
    expect(teachers.map((teacher) => teacher.id)).toEqual(SIGNED_IDS);
  });

  it('has no other verb and no /api/v1/teachers/:id route', async () => {
    // HEAD would be auto-exposed by Fastify for a GET route unless explicitly
    // disabled; OPTIONS must not be handled without CORS either.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const) {
      const response = await app.inject({ method, url: '/api/v1/teachers' });
      expect(response.statusCode, `${method} /api/v1/teachers`).toBe(404);
    }

    const byId = await app.inject({ method: 'GET', url: '/api/v1/teachers/teacher.maya' });
    expect(byId.statusCode).toBe(404);
  });

  it('is read-only and imports no LLM provider', () => {
    const routePath = new URL('./teachers.routes.ts', import.meta.url);
    const modulePath = new URL('./teachers.ts', import.meta.url);
    expect(existsSync(routePath), 'teachers.routes.ts exists').toBe(true);
    expect(existsSync(modulePath), 'teachers.ts exists').toBe(true);

    const routeSource = readFileSync(routePath, 'utf8');
    const moduleSource = readFileSync(modulePath, 'utf8');

    const specifiers = specifiersIn(routeSource);
    expect(specifiers).toContain('./teachers.js');
    expect(specifiers.filter((specifier) => /(llm|provider)/i.test(specifier))).toEqual([]);

    for (const [name, source] of [
      ['./teachers.routes.ts', routeSource],
      ['./teachers.ts', moduleSource],
    ] as const) {
      expect(source, `${name} writes`).not.toMatch(/\.(insert|update|delete)\s*\(/);
    }
  });
});

function specifiersIn(source: string): string[] {
  const importPattern = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;
  return [...source.matchAll(importPattern)].map((match) => match[1] ?? '');
}

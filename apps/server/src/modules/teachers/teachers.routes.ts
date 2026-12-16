import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';

import type { TeacherView } from '@sce/contracts';

import * as schema from '../../db/schema.js';
import { listTeachers } from './teachers.js';

/**
 * The read-only teachers route (§14, T44): GET /api/v1/teachers returns every
 * seeded persona ordered by id. No auth, pagination, filter or LLM call, and no
 * other verb or by-id route.
 */
export function registerTeachersRoutes(
  app: FastifyInstance,
  db: NodePgDatabase<typeof schema>,
): void {
  // exposeHeadRoute: false keeps Fastify from auto-registering HEAD, so the
  // route exists for GET only (T44 Done when).
  app.route({
    method: 'GET',
    url: '/api/v1/teachers',
    exposeHeadRoute: false,
    handler: async (): Promise<TeacherView[]> => listTeachers(db),
  });
}

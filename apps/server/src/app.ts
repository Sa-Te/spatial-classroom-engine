import cors from '@fastify/cors';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import Fastify, { type FastifyInstance } from 'fastify';
import type { HealthResponse } from '@sce/contracts';

import * as schema from './db/schema.js';
import { registerBuildRoutes } from './modules/build/build.routes.js';
import type { BuildDeps } from './modules/builder/builder.js';
import { registerLessonRoutes } from './modules/lesson/lesson.routes.js';
import { registerModerationRoutes } from './modules/moderation/moderation.routes.js';
import { registerNotesRoutes } from './modules/notes/notes.routes.js';
import { registerSessionRoutes } from './modules/session/session.routes.js';
import { registerTeachersRoutes } from './modules/teachers/teachers.routes.js';
import { registerTutorRoutes } from './modules/tutor/tutor.routes.js';

export interface BuildAppOptions {
  isReady: () => Promise<boolean>;
  /**
   * Optional so a health-only caller needs no database. When present, the
   * session routes are registered against this exact client — one connection
   * pool for the whole server, not a second one the routes own.
   */
  db?: NodePgDatabase<typeof schema>;
  /**
   * The composition root supplies providers; without them the build routes are
   * not registered, the same way session routes need a database.
   */
  buildDeps?: BuildDeps;
}

const SERVICE_NAME = 'sce-server';
const SERVICE_VERSION = process.env.APP_VERSION ?? '0.0.0';
const DEFAULT_CORS_ORIGINS = ['http://localhost:3000'];

/**
 * The browser origins allowed to call this API (T56). `CORS_ORIGINS` is
 * untrusted env input: comma separated, trimmed, blank and wildcard entries
 * dropped, falling back to the local learner web origin when nothing remains.
 */
function allowedOrigins(raw = process.env.CORS_ORIGINS): string[] {
  const parsed = (raw ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== '*');

  return parsed.length > 0 ? parsed : [...DEFAULT_CORS_ORIGINS];
}

export function buildApp({ isReady, db, buildDeps }: BuildAppOptions): FastifyInstance {
  const app = Fastify({ logger: false });

  // Registered before every route, including the health routes, so even an
  // unknown path's 404 carries CORS headers for an allowed browser origin.
  const origins = allowedOrigins();
  app.register(cors, {
    // A function rather than the raw list: the plugin's wildcard OPTIONS route
    // must call notFound when no Origin is sent, keeping a no-Origin OPTIONS at
    // its previous 404 instead of a strict-preflight 400.
    origin: (origin, callback) => {
      if (origin === undefined || !origins.includes(origin)) {
        callback(null, false);
        return;
      }
      callback(null, origin);
    },
    credentials: false,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    maxAge: 600,
  });

  app.get('/health/live', async (): Promise<HealthResponse> => {
    return {
      status: 'ok',
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
    };
  });

  app.get('/health/ready', async (_request, reply): Promise<HealthResponse> => {
    let database: 'up' | 'down' = 'down';

    try {
      database = (await isReady()) ? 'up' : 'down';
    } catch {
      database = 'down';
    }

    if (database === 'down') {
      reply.code(503);
    }

    return {
      status: database === 'up' ? 'ok' : 'degraded',
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      database,
    };
  });

  if (db !== undefined) {
    registerSessionRoutes(app, db);
    // Read-only and db-only: no provider is needed to serve seeded personas.
    registerTeachersRoutes(app, db);
    // Read-only and db-only: no provider is needed to serve a stored lesson.
    registerLessonRoutes(app, db);
    // Signals need the database and the session lookup only, no provider.
    registerModerationRoutes(app, db);
  }

  if (buildDeps !== undefined) {
    registerBuildRoutes(app, buildDeps);
  }

  if (db !== undefined && buildDeps !== undefined) {
    // The tutor needs a stored ready lesson and the mock LLM port; the provider
    // is wired at this composition root, never inside the module.
    registerTutorRoutes(app, db, {
      llm: buildDeps.llm,
      model: buildDeps.model,
      promptVersion: buildDeps.promptVersion,
    });
    // Notes routes (generation and the share read) are registered together
    // under db + buildDeps, like the tutor route; the clock stays injected.
    registerNotesRoutes(app, db, {
      llm: buildDeps.llm,
      model: buildDeps.model,
      promptVersion: buildDeps.promptVersion,
      now: buildDeps.now,
    });
  }

  return app;
}

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import Fastify, { type FastifyInstance } from 'fastify';
import type { HealthResponse } from '@sce/contracts';

import * as schema from './db/schema.js';
import { registerSessionRoutes } from './modules/session/session.routes.js';

export interface BuildAppOptions {
  isReady: () => Promise<boolean>;
  /**
   * Optional so a health-only caller needs no database. When present, the
   * session routes are registered against this exact client — one connection
   * pool for the whole server, not a second one the routes own.
   */
  db?: NodePgDatabase<typeof schema>;
}

const SERVICE_NAME = 'sce-server';
const SERVICE_VERSION = process.env.APP_VERSION ?? '0.0.0';

export function buildApp({ isReady, db }: BuildAppOptions): FastifyInstance {
  const app = Fastify({ logger: false });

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
  }

  return app;
}

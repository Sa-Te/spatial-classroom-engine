import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import Fastify, { type FastifyInstance } from 'fastify';
import type { HealthResponse } from '@sce/contracts';

import * as schema from './db/schema.js';
import { createLogger, type Logger } from './logging.js';
import { registerBuildRoutes } from './modules/build/build.routes.js';
import type { BuildDeps } from './modules/builder/builder.js';
import { registerLessonRoutes } from './modules/lesson/lesson.routes.js';
import { registerModerationRoutes } from './modules/moderation/moderation.routes.js';
import { registerNotesRoutes } from './modules/notes/notes.routes.js';
import { registerSessionRoutes } from './modules/session/session.routes.js';
import { registerTeachersRoutes } from './modules/teachers/teachers.routes.js';
import { registerTutorRoutes } from './modules/tutor/tutor.routes.js';
import {
  BUILD_EVENTS_ROUTE,
  PRODUCTION_LIMITS,
  rateLimitConfigFor,
  type RequestLimits,
} from './security/limits.js';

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
  /**
   * Explicit limits (P6-limits). Defaults to `PRODUCTION_LIMITS`; tests pass
   * generous positive values from one helper rather than disabling a check.
   */
  limits?: RequestLimits;
  /**
   * Request logger (P6-log). Defaults to `createLogger()` on stdout; tests
   * inject a logger built with a captured sink and a fixed clock.
   */
  logger?: Logger;
}

const SERVICE_NAME = 'sce-server';
const SERVICE_VERSION = process.env.APP_VERSION ?? '0.0.0';
const DEFAULT_CORS_ORIGINS = ['http://localhost:3000'];

const PAYLOAD_TOO_LARGE = 'PAYLOAD_TOO_LARGE';
const RATE_LIMITED = 'RATE_LIMITED';
const REQUEST_TIMEOUT = 'REQUEST_TIMEOUT';

interface MappedError {
  readonly statusCode: number;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * One envelope for every Fastify or plugin error, so an `FST_ERR_*` body is
 * never surfaced (P6-limit-codes). Unmapped errors keep their status but only
 * a stable code and a generic message leave the server.
 */
function mapRequestError(error: unknown): MappedError {
  const record = asRecord(error);
  const rawStatus = record?.['statusCode'];
  const statusCode =
    typeof rawStatus === 'number' &&
    Number.isInteger(rawStatus) &&
    rawStatus >= 400 &&
    rawStatus <= 599
      ? rawStatus
      : 500;
  const rawCode = record?.['code'];
  const errorCode = typeof rawCode === 'string' ? rawCode : undefined;

  if (errorCode === 'FST_ERR_CTP_BODY_TOO_LARGE' || statusCode === 413) {
    return {
      statusCode: 413,
      code: PAYLOAD_TOO_LARGE,
      message: 'The request body exceeds the 64 KiB limit.',
      retryable: false,
    };
  }
  if (errorCode === 'FST_ERR_HANDLER_TIMEOUT' || statusCode === 408) {
    return {
      statusCode: 408,
      code: REQUEST_TIMEOUT,
      message: 'The request did not complete within the server timeout.',
      retryable: true,
    };
  }
  if (statusCode === 429) {
    return {
      statusCode: 429,
      code: RATE_LIMITED,
      message: 'Too many requests; retry after the rate-limit window.',
      retryable: true,
    };
  }
  if (statusCode >= 500) {
    return {
      statusCode,
      code: 'INTERNAL_ERROR',
      message: 'The server could not complete the request.',
      retryable: false,
    };
  }
  return {
    statusCode,
    code: 'VALIDATION_FAILED',
    message: 'The request was malformed.',
    retryable: false,
  };
}

function errorEnvelope(requestId: string, mapped: MappedError): object {
  return {
    error: {
      code: mapped.code,
      message: mapped.message,
      requestId,
      retryable: mapped.retryable,
    },
  };
}

export function buildApp({
  isReady,
  db,
  buildDeps,
  limits = PRODUCTION_LIMITS,
  logger,
}: BuildAppOptions): FastifyInstance {
  const log = logger ?? createLogger();
  const app = Fastify({
    logger: false,
    bodyLimit: limits.bodyLimitBytes,
    requestTimeout: limits.requestTimeoutMs,
    handlerTimeout: limits.handlerTimeoutMs,
    connectionTimeout: limits.connectionTimeoutMs,
    // trustProxy stays unset until P7 configures the edge (P6-limits).
  });

  app.setErrorHandler((error, request, reply) => {
    const mapped = mapRequestError(error);
    return reply.code(mapped.statusCode).send(errorEnvelope(request.id, mapped));
  });

  // One line per completed request (P6-log). `routeOptions.url` is the route
  // pattern, never `request.url` (a query string can carry anything); an
  // unmatched 404 has no pattern and logs an empty route, still with all keys.
  app.addHook('onResponse', (request, reply, done) => {
    log.info({
      msg: 'request completed',
      requestId: request.id,
      method: request.method,
      route: request.routeOptions.url ?? '',
      status: reply.statusCode,
      durationMs: Math.max(0, reply.elapsedTime),
    });
    done();
  });

  // SSE is exempt from the handler timeout once hijacked; `sseMaxMs` is the
  // one deadline that closes an over-long stream, ending the connection so the
  // route's poll loop aborts on the raw close. No synthetic build-event frame
  // is written: BuildEventView's state set has no deadline state.
  app.addHook('onRequest', (request, reply, done) => {
    if (request.method !== 'GET' || request.routeOptions.url !== BUILD_EVENTS_ROUTE) {
      done();
      return;
    }
    // Fastify maps `connectionTimeout` onto Node's `server.timeout`, the idle
    // socket timer that destroys a connection with no traffic. A real build can
    // leave a longer gap between events, so disarm it on this socket only and
    // leave `sseMaxMs` as the stream's deadline.
    reply.raw.socket?.setTimeout(0);
    const timer = setTimeout(() => {
      if (reply.raw.writableEnded || reply.raw.destroyed) {
        return;
      }
      if (reply.raw.headersSent) {
        reply.raw.end();
        return;
      }
      const timeout = mapRequestError({ code: 'FST_ERR_HANDLER_TIMEOUT' });
      reply.code(timeout.statusCode).send(errorEnvelope(request.id, timeout));
    }, limits.sseMaxMs);
    timer.unref();
    reply.raw.once('close', () => clearTimeout(timer));
    done();
  });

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
    // Last-Event-ID is the SSE replay cursor the browser sends on reconnect
    // (P6W-build-cors); no wildcard and credentials stay false.
    allowedHeaders: ['Content-Type', 'Last-Event-ID'],
    maxAge: 600,
  });

  // Per-route, in-memory, per-IP buckets (P6-limit-ratelimit): each route gets
  // its own LocalStore child and a config chosen by method.
  app.register(rateLimit, { global: false });
  app.addHook('onRoute', (routeOptions) => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];
    const method = methods.find(
      (candidate) => candidate === 'GET' || candidate === 'POST' || candidate === 'HEAD',
    );
    if (method === undefined) {
      return;
    }
    const bucket = rateLimitConfigFor(method, limits);
    if (bucket === undefined) {
      return;
    }
    routeOptions.config = {
      ...(routeOptions.config ?? {}),
      rateLimit: { max: bucket.max, timeWindow: bucket.timeWindow },
    };
  });

  // Routes load after the rate-limit plugin so its onRoute hook sees every
  // route's `config.rateLimit` set above.
  app.register(async (app) => {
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
        provider: buildDeps.provider,
        model: buildDeps.model,
        promptVersion: buildDeps.promptVersion,
      });
      // Notes routes (generation and the share read) are registered together
      // under db + buildDeps, like the tutor route; the clock stays injected.
      registerNotesRoutes(app, db, {
        llm: buildDeps.llm,
        provider: buildDeps.provider,
        model: buildDeps.model,
        promptVersion: buildDeps.promptVersion,
        now: buildDeps.now,
      });
    }
  });

  return app;
}

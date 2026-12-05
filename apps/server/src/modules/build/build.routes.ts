import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { runBuild, type BuildDeps } from '../builder/builder.js';
import { startBuildJob } from '../jobs/runner.js';
import { getSession } from '../session/session.js';
import { pumpBuildEvents } from './event-stream.js';

const VALIDATION_FAILED = 'VALIDATION_FAILED';
const SESSION_NOT_FOUND = 'SESSION_NOT_FOUND';
const BUILD_ALREADY_RUNNING = 'BUILD_ALREADY_RUNNING';

/** Same guard as T20: a non-uuid path is a 400, never Postgres's `22P02` as a 500. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ErrorStatus = 400 | 404 | 409;

/**
 * The two T25B routes. The pipeline lives behind `runBuild`; this module only
 * claims the slot, answers, and streams stored rows — it imports no stage.
 */
export function registerBuildRoutes(app: FastifyInstance, buildDeps: BuildDeps): void {
  const { db } = buildDeps;

  app.post('/api/v1/sessions/:id/build', async (request, reply) => {
    const id = parseSessionId(request.params);
    if (id === undefined) {
      return fail(request, reply, 400, VALIDATION_FAILED, missingIdMessage());
    }
    const session = await getSession(db, id);
    if (session === null) {
      return fail(request, reply, 404, SESSION_NOT_FOUND, `No session has the id \`${id}\`.`);
    }

    const started = startBuildJob(id, () => runBuild(id, buildDeps));
    if (!started.started) {
      return fail(
        request,
        reply,
        409,
        BUILD_ALREADY_RUNNING,
        `A build is already running for session \`${id}\`.`,
      );
    }
    // The failure is recorded in `build_events`; this only stops the rejection
    // becoming unhandled once the 202 has already gone out.
    void started.done.catch(() => undefined);
    return reply.code(202).send(session);
  });

  app.get('/api/v1/sessions/:id/build/events', async (request, reply) => {
    const id = parseSessionId(request.params);
    if (id === undefined) {
      return fail(request, reply, 400, VALIDATION_FAILED, missingIdMessage());
    }
    const session = await getSession(db, id);
    if (session === null) {
      return fail(request, reply, 404, SESSION_NOT_FOUND, `No session has the id \`${id}\`.`);
    }

    const afterSeq = resolveAfterSeq(request.headers['last-event-id'], request.query);
    const controller = new AbortController();
    // Hijacked because Fastify owns serialisation, not a long-lived socket: the
    // stream writes raw SSE frames and ends itself on a terminal state or close.
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    raw.on('close', () => controller.abort());

    await pumpBuildEvents({
      db,
      sessionId: id,
      afterSeq,
      signal: controller.signal,
      sink: {
        write: (frame) => {
          raw.write(frame);
        },
        end: () => {
          if (!raw.writableEnded) raw.end();
        },
      },
    });
    return reply;
  });
}

/** §14's error envelope, with the request's own id so a report can be traced. */
function fail(
  request: FastifyRequest,
  reply: FastifyReply,
  status: ErrorStatus,
  code: string,
  message: string,
): FastifyReply {
  return reply.code(status).send({
    error: {
      code,
      message,
      requestId: request.id,
      retryable: false,
    },
  });
}

function missingIdMessage(): string {
  return '`id` must be a UUID, such as `6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70`.';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSessionId(params: unknown): string | undefined {
  if (!isRecord(params)) {
    return undefined;
  }
  const { id } = params;
  return typeof id === 'string' && UUID_PATTERN.test(id) ? id : undefined;
}

/** `Last-Event-ID` wins over `?afterSeq`; a malformed value replays from the start. */
function resolveAfterSeq(header: unknown, query: unknown): number {
  const fromHeader = parseSeq(header);
  if (fromHeader !== undefined) {
    return fromHeader;
  }
  if (isRecord(query)) {
    return parseSeq(query['afterSeq']) ?? 0;
  }
  return 0;
}

function parseSeq(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

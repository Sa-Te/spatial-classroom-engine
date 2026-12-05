import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import * as schema from '../../db/schema.js';
import { getSession } from '../session/session.js';
import { getLessonView } from './lesson.js';

const VALIDATION_FAILED = 'VALIDATION_FAILED';
const SESSION_NOT_FOUND = 'SESSION_NOT_FOUND';
const LESSON_NOT_READY = 'LESSON_NOT_READY';

/** Same guard as T20/T25B: a non-uuid path is a 400, never Postgres's `22P02` as a 500. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ErrorStatus = 400 | 404;

/**
 * The read-only lesson route (§14). It reads the newest ready lesson for a
 * session and nothing else: no builder, runner, ledger or pipeline stage is
 * imported, so a GET can never start a build or write a row.
 */
export function registerLessonRoutes(
  app: FastifyInstance,
  db: NodePgDatabase<typeof schema>,
): void {
  app.get('/api/v1/sessions/:id/lesson', async (request, reply) => {
    const id = parseSessionId(request.params);
    if (id === undefined) {
      return fail(request, reply, 400, VALIDATION_FAILED, missingIdMessage());
    }

    // The session check distinguishes "no such session" from "not built yet".
    if ((await getSession(db, id)) === null) {
      return fail(request, reply, 404, SESSION_NOT_FOUND, `No session has the id \`${id}\`.`);
    }

    const lesson = await getLessonView(db, id);
    if (lesson === null) {
      return fail(
        request,
        reply,
        404,
        LESSON_NOT_READY,
        `Session \`${id}\` has no ready lesson yet.`,
      );
    }

    return lesson;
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

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import * as schema from '../../db/schema.js';
import { getSession } from '../session/session.js';
import {
  createNote,
  getNoteView,
  type CreateNoteDeps,
  type NoteFailureCode,
} from './notes.service.js';

const VALIDATION_FAILED = 'VALIDATION_FAILED';
const SESSION_NOT_FOUND = 'SESSION_NOT_FOUND';
const NOTE_NOT_FOUND = 'NOTE_NOT_FOUND';

/** Same guard as T20/T25B/T26B/T47: a non-uuid path is 400, never Postgres 22P02. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ErrorStatus = 400 | 402 | 404 | 422 | 502;

/** The request was valid when the generated output was not: 502 or 422 (§14). */
const FAILURE_STATUS: Record<NoteFailureCode, ErrorStatus> = {
  LESSON_NOT_READY: 404,
  COST_CEILING_REACHED: 402,
  NOTE_INVALID: 502,
  NOTE_CITATION_UNRESOLVED: 422,
};

export type NotesRouteDeps = CreateNoteDeps;

/**
 * The notes routes (§14): POST /api/v1/sessions/:id/notes and the share read
 * GET /api/v1/notes/:id. Both are registered together with db and the provider
 * deps, like the tutor route; no auth, CORS, rate limit or OpenAPI.
 */
export function registerNotesRoutes(
  app: FastifyInstance,
  db: NodePgDatabase<typeof schema>,
  deps: NotesRouteDeps,
): void {
  // The clock is defaulted once here, at the route boundary; tests pin NOW.
  const depsWithClock: NotesRouteDeps = { ...deps, now: deps.now ?? (() => new Date()) };

  app.post('/api/v1/sessions/:id/notes', async (request, reply) => {
    const id = parseUuidParam(request.params);
    if (id === undefined) {
      return fail(request, reply, 400, VALIDATION_FAILED, missingIdMessage());
    }
    if (!isEmptyBody(request.body)) {
      return fail(request, reply, 400, VALIDATION_FAILED, unexpectedBodyMessage(request.body));
    }
    if ((await getSession(db, id)) === null) {
      return fail(request, reply, 404, SESSION_NOT_FOUND, `No session has the id \`${id}\`.`);
    }

    const outcome = await createNote(db, id, depsWithClock);
    if (!outcome.ok) {
      return fail(request, reply, FAILURE_STATUS[outcome.code], outcome.code, outcome.message);
    }
    return reply.code(201).send(outcome.note);
  });

  app.get('/api/v1/notes/:id', async (request, reply) => {
    const id = parseUuidParam(request.params);
    if (id === undefined) {
      return fail(request, reply, 400, VALIDATION_FAILED, missingIdMessage());
    }
    const note = await getNoteView(db, id);
    if (note === null) {
      return fail(request, reply, 404, NOTE_NOT_FOUND, `No note has the id \`${id}\`.`);
    }
    return reply.code(200).send(note);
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
    error: { code, message, requestId: request.id, retryable: false },
  });
}

function missingIdMessage(): string {
  return '`id` must be a UUID, such as `6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70`.';
}

/** POST takes no body; only an absent or empty object body is accepted. JSON `null` is refused. */
function isEmptyBody(body: unknown): boolean {
  return body === undefined || (isRecord(body) && Object.keys(body).length === 0);
}

function unexpectedBodyMessage(body: unknown): string {
  if (isRecord(body) && Object.keys(body).length > 0) {
    return `This route takes no body; unexpected key \`${Object.keys(body)[0] ?? ''}\`.`;
  }
  return 'This route takes no body; send an absent or empty object body.';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseUuidParam(params: unknown): string | undefined {
  if (!isRecord(params)) {
    return undefined;
  }
  const { id } = params;
  return typeof id === 'string' && UUID_PATTERN.test(id) ? id : undefined;
}

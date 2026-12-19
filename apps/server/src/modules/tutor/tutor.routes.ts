import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { TutorQuestionSchema } from '@sce/contracts';

import * as schema from '../../db/schema.js';
import { getSession } from '../session/session.js';
import type { TutorDeps } from './tutor.js';
import { answerTutorQuestion, type TutorAnswerFailureCode } from './tutor.service.js';

const VALIDATION_FAILED = 'VALIDATION_FAILED';
const SESSION_NOT_FOUND = 'SESSION_NOT_FOUND';

/** Same guard as T20/T25B/T26B: a non-uuid path is a 400, never Postgres's `22P02`. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ErrorStatus = 400 | 402 | 404 | 422 | 502;

/** The request was valid when the generated output was not: 502 or 422 (§14). */
const FAILURE_STATUS: Record<TutorAnswerFailureCode, ErrorStatus> = {
  VALIDATION_FAILED: 400,
  LESSON_NOT_READY: 404,
  COST_CEILING_REACHED: 402,
  TUTOR_ANSWER_INVALID: 502,
  TUTOR_CITATION_UNRESOLVED: 422,
  TUTOR_RESUME_OUT_OF_RANGE: 422,
};

/**
 * The tutor turn route (§14): POST /api/v1/sessions/:id/questions. One HTTPS
 * turn per question; no conversation history, auth, CORS, rate limit or OpenAPI.
 * Validation order: uuid path, strict TutorQuestionSchema body, session exists,
 * then the service's ready lesson, duration bound, tutor refusal and write.
 */
export function registerTutorRoutes(
  app: FastifyInstance,
  db: NodePgDatabase<typeof schema>,
  deps: TutorDeps,
): void {
  app.post('/api/v1/sessions/:id/questions', async (request, reply) => {
    const id = parseSessionId(request.params);
    if (id === undefined) {
      return fail(request, reply, 400, VALIDATION_FAILED, missingIdMessage());
    }

    // The real contract schema, imported at runtime: strict, non-empty text,
    // non-negative integer atMs, no unknown keys.
    const parsed = TutorQuestionSchema.safeParse(request.body);
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      return fail(request, reply, 400, VALIDATION_FAILED, invalidBodyMessage(issue));
    }

    if ((await getSession(db, id)) === null) {
      return fail(request, reply, 404, SESSION_NOT_FOUND, `No session has the id \`${id}\`.`);
    }

    const outcome = await answerTutorQuestion(db, id, parsed.data, deps);
    if (!outcome.ok) {
      return fail(request, reply, FAILURE_STATUS[outcome.code], outcome.code, outcome.message);
    }

    return reply.code(200).send(outcome.answer);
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

/** Names the offending field from zod's first issue; zod is not a direct dependency. */
function invalidBodyMessage(
  issue: { readonly path: readonly PropertyKey[]; readonly message: string } | undefined,
): string {
  if (issue === undefined) {
    return 'The request body does not match the tutor question schema.';
  }
  const path = issue.path.map(String).join('.');
  return path.length === 0
    ? `The body must be an object with only \`text\` and \`atMs\`: ${issue.message}.`
    : `\`${path}\` is invalid: ${issue.message}.`;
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

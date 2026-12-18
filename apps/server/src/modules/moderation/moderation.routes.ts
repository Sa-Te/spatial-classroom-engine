import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { ModerationDecisionSchema, ModerationSignalSchema } from '@sce/contracts';

import * as schema from '../../db/schema.js';
import { getSession } from '../session/session.js';
import { recordSignal } from './moderation.service.js';

const VALIDATION_FAILED = 'VALIDATION_FAILED';
const SESSION_NOT_FOUND = 'SESSION_NOT_FOUND';

/** Same guard as T20/T25B/T26B/T47/T49: a non-uuid path is 400, never Postgres 22P02. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ErrorStatus = 400 | 404;

interface BodyIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly keys?: readonly string[];
}

/**
 * The moderation signal route (§14): POST /api/v1/sessions/:id/signals.
 * Validation order: uuid path, strict ModerationSignalSchema body, session exists,
 * then the service's previous-level read, decide call and single event insert.
 * No auth, CORS, rate limit, OpenAPI or GET route.
 */
export function registerModerationRoutes(
  app: FastifyInstance,
  db: NodePgDatabase<typeof schema>,
): void {
  app.post('/api/v1/sessions/:id/signals', async (request, reply) => {
    const id = parseSessionId(request.params);
    if (id === undefined) {
      return fail(request, reply, 400, VALIDATION_FAILED, missingIdMessage());
    }

    const parsed = ModerationSignalSchema.safeParse(request.body);
    if (!parsed.success) {
      return fail(request, reply, 400, VALIDATION_FAILED, invalidBodyMessage(parsed.error.issues));
    }

    if ((await getSession(db, id)) === null) {
      return fail(request, reply, 404, SESSION_NOT_FOUND, `No session has the id \`${id}\`.`);
    }

    const decision = await recordSignal(db, id, parsed.data);
    return reply.code(200).send(ModerationDecisionSchema.parse(decision));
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

function invalidBodyMessage(issues: readonly BodyIssue[]): string {
  const issue = issues[0];
  if (issue === undefined) {
    return 'The request body does not match the moderation signal schema.';
  }
  if (issue.path.length > 0) {
    return `\`${issue.path.map(String).join('.')}\` is invalid: ${issue.message}.`;
  }
  if (issue.keys !== undefined && issue.keys.length > 0) {
    return `Unexpected key(s) \`${issue.keys.join('`, `')}\`: the body accepts only \`kind\`, \`severity\` and \`detectorVersion\`.`;
  }
  return `The body must be an object with only \`kind\`, \`severity\` and \`detectorVersion\`: ${issue.message}.`;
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

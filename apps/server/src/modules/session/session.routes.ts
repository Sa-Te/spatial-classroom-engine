import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { AudienceProfileSchema } from '@sce/contracts';

import * as schema from '../../db/schema.js';
import { createSession, getSession, type CreateSessionInput } from './session.js';

const VALIDATION_FAILED = 'VALIDATION_FAILED';
const SESSION_NOT_FOUND = 'SESSION_NOT_FOUND';

/**
 * Canonical UUID text. Postgres renders and accepts this form, so a request that
 * passes here cannot reach the uuid cast. The guard is why a `not-a-uuid` path
 * is a 400 rather than Postgres's `22P02` surfacing as a 500.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ErrorStatus = 400 | 404;

type ParsedBody = { ok: true; input: CreateSessionInput } | { ok: false; message: string };

/**
 * `@sce/server` has no zod dependency and T20 may not touch the lockfile, so the
 * request shape is checked by hand with the same rules the contract states:
 * strict object, non-empty `topic`, and `audience` validated by the real
 * `AudienceProfileSchema` — the closed enums are the part that must not drift.
 */
export function registerSessionRoutes(
  app: FastifyInstance,
  db: NodePgDatabase<typeof schema>,
): void {
  app.post('/api/v1/sessions', async (request, reply) => {
    const parsed = parseCreateBody(request.body);
    if (!parsed.ok) {
      return fail(request, reply, 400, VALIDATION_FAILED, parsed.message);
    }

    return reply.code(201).send(await createSession(db, parsed.input));
  });

  app.get('/api/v1/sessions/:id', async (request, reply) => {
    const id = parseSessionId(request.params);
    if (id === undefined) {
      return fail(
        request,
        reply,
        400,
        VALIDATION_FAILED,
        '`id` must be a UUID, such as `6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70`.',
      );
    }

    const session = await getSession(db, id);
    if (session === null) {
      return fail(request, reply, 404, SESSION_NOT_FOUND, `No session has the id \`${id}\`.`);
    }

    return session;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCreateBody(body: unknown): ParsedBody {
  if (!isRecord(body)) {
    return { ok: false, message: 'The body must be a JSON object with `topic` and `audience`.' };
  }

  const unknownFields = Object.keys(body).filter((key) => key !== 'topic' && key !== 'audience');
  if (unknownFields.length > 0) {
    return {
      ok: false,
      message: `Unknown field(s) ${unknownFields.join(', ')}; only \`topic\` and \`audience\` are accepted.`,
    };
  }

  const { topic, audience } = body;
  if (typeof topic !== 'string' || topic.length === 0) {
    return { ok: false, message: '`topic` must be a non-empty string.' };
  }

  const parsedAudience = AudienceProfileSchema.safeParse(audience);
  if (!parsedAudience.success) {
    const [issue] = parsedAudience.error.issues;
    const where = issue === undefined ? '' : ` at \`audience.${issue.path.map(String).join('.')}\``;
    return { ok: false, message: `\`audience\` is not a valid audience profile${where}.` };
  }

  return { ok: true, input: { topic, audience: parsedAudience.data } };
}

function parseSessionId(params: unknown): string | undefined {
  if (!isRecord(params)) {
    return undefined;
  }

  const { id } = params;
  return typeof id === 'string' && UUID_PATTERN.test(id) ? id : undefined;
}

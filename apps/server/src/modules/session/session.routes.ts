import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { AgeGateAcceptanceSchema, AudienceProfileSchema } from '@sce/contracts';

import * as schema from '../../db/schema.js';
import {
  createSession,
  DEFAULT_TEACHER_ID,
  getSession,
  teacherExists,
  type CreateSessionInput,
} from './session.js';

const AGE_GATE_REQUIRED = 'AGE_GATE_REQUIRED' as const;
const VALIDATION_FAILED = 'VALIDATION_FAILED' as const;
const SESSION_NOT_FOUND = 'SESSION_NOT_FOUND';

/**
 * Canonical UUID text. Postgres renders and accepts this form, so a request that
 * passes here cannot reach the uuid cast. The guard is why a `not-a-uuid` path
 * is a 400 rather than Postgres's `22P02` surfacing as a 500.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ErrorStatus = 400 | 404;
type ErrorCode = typeof AGE_GATE_REQUIRED | typeof VALIDATION_FAILED;

type ParsedBody =
  { ok: true; input: CreateSessionInput } | { ok: false; code: ErrorCode; message: string };

export interface SessionRouteDeps {
  /** Injected clock, so a test pins the consent's `granted_at`. */
  readonly now?: () => Date;
}

/**
 * `@sce/server` has no zod dependency and T20 may not touch the lockfile, so the
 * request shape is checked by hand with the same rules the contract states:
 * strict object, non-empty `topic`, the `ageGateAccepted` attestation parsed by
 * the real `AgeGateAcceptanceSchema`, and `audience` validated by the real
 * `AudienceProfileSchema` — the closed enums are the part that must not drift.
 */
export function registerSessionRoutes(
  app: FastifyInstance,
  db: NodePgDatabase<typeof schema>,
  deps: SessionRouteDeps = {},
): void {
  app.post('/api/v1/sessions', async (request, reply) => {
    const parsed = parseCreateBody(request.body);
    if (!parsed.ok) {
      return fail(request, reply, 400, parsed.code, parsed.message);
    }

    // Validate the persona against the seeded table before any write so an
    // unknown id is a typed 400 with zero rows, not a foreign-key 500.
    const teacherId = parsed.input.teacherId ?? DEFAULT_TEACHER_ID;
    if (!(await teacherExists(db, teacherId))) {
      return fail(
        request,
        reply,
        400,
        VALIDATION_FAILED,
        `\`teacherId\` must name a known teacher; no teacher has the id \`${teacherId}\`.`,
      );
    }

    return reply.code(201).send(await createSession(db, { ...parsed.input, teacherId }, deps));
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

function gateRequired(): ParsedBody {
  return {
    ok: false,
    code: AGE_GATE_REQUIRED,
    message:
      'This service is for learners aged 16 and over; send `ageGateAccepted: true` to confirm.',
  };
}

function parseCreateBody(body: unknown): ParsedBody {
  // P4-gate-order: the literal `true` attestation is checked before any shape,
  // topic, audience or teacherId validation, and a non-object fails here too.
  if (!isRecord(body)) {
    return gateRequired();
  }
  if (!AgeGateAcceptanceSchema.safeParse({ ageGateAccepted: body['ageGateAccepted'] }).success) {
    return gateRequired();
  }

  const allowedFields = ['topic', 'audience', 'ageGateAccepted', 'teacherId'];
  const unknownFields = Object.keys(body).filter((key) => !allowedFields.includes(key));
  if (unknownFields.length > 0) {
    return {
      ok: false,
      code: VALIDATION_FAILED,
      message: `Unknown field(s) ${unknownFields.join(', ')}; only \`topic\`, \`audience\`, \`ageGateAccepted\` and \`teacherId\` are accepted.`,
    };
  }

  const { topic, audience } = body;
  if (typeof topic !== 'string' || topic.length === 0) {
    return { ok: false, code: VALIDATION_FAILED, message: '`topic` must be a non-empty string.' };
  }

  const parsedAudience = AudienceProfileSchema.safeParse(audience);
  if (!parsedAudience.success) {
    const [issue] = parsedAudience.error.issues;
    const where = issue === undefined ? '' : ` at \`audience.${issue.path.map(String).join('.')}\``;
    return {
      ok: false,
      code: VALIDATION_FAILED,
      message: `\`audience\` is not a valid audience profile${where}.`,
    };
  }

  const teacherId = body['teacherId'];
  if (teacherId !== undefined && (typeof teacherId !== 'string' || teacherId.length === 0)) {
    return {
      ok: false,
      code: VALIDATION_FAILED,
      message: '`teacherId` must be a non-empty string.',
    };
  }

  const input: CreateSessionInput = {
    topic,
    audience: parsedAudience.data,
    ...(teacherId === undefined ? {} : { teacherId }),
  };
  return { ok: true, input };
}

function parseSessionId(params: unknown): string | undefined {
  if (!isRecord(params)) {
    return undefined;
  }

  const { id } = params;
  return typeof id === 'string' && UUID_PATTERN.test(id) ? id : undefined;
}

import {
  ApiErrorSchema,
  AudienceProfileSchema,
  SessionViewSchema,
  TeacherViewSchema,
  type AudienceProfile,
  type SessionView,
} from '@sce/contracts';

// The learner entry API layer (docs/TECHNICAL_DESIGN.md §14, §19, P4-entry-*).
// One place builds the POST /api/v1/sessions body and parses every response with
// the contracts, so the gate literal and the error fallback cannot drift between
// components. No model output and no untrusted payload is read without a schema.

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8081';

export const DEFAULT_TEACHER_ID = 'teacher.maya';

export interface TeacherOption {
  readonly id: string;
  readonly label: string;
}

const FALLBACK_TEACHER: TeacherOption = { id: DEFAULT_TEACHER_ID, label: DEFAULT_TEACHER_ID };

/** The teachers offered before or when GET /api/v1/teachers fails. */
export const FALLBACK_TEACHERS: readonly TeacherOption[] = [FALLBACK_TEACHER];

function fixedAgeBand(): AudienceProfile['ageBand'] {
  const options = AudienceProfileSchema.shape.ageBand.options;
  const first = options[0];
  if (options.length !== 1 || first === undefined) {
    throw new Error('AudienceProfileSchema.ageBand must declare exactly one fixed band');
  }
  return first;
}

/** The contract's single legal age band, derived rather than restated. */
export const AGE_BAND: AudienceProfile['ageBand'] = fixedAgeBand();

export type AudienceSelection = Pick<AudienceProfile, 'readingLevel' | 'priorKnowledge' | 'pace'>;

export interface CreateSessionInput {
  readonly topic: string;
  readonly audience: AudienceSelection;
  readonly teacherId?: string;
}

export type CreateSessionOutcome =
  | { readonly ok: true; readonly session: SessionView }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

/** Generic copy for a network failure or a response the contracts cannot read. */
export const GENERIC_SESSION_ERROR = 'The session could not be created. Try again.';

function teacherOptionsFrom(items: readonly unknown[]): readonly TeacherOption[] {
  const options: TeacherOption[] = [];
  for (const item of items) {
    const parsed = TeacherViewSchema.safeParse(item);
    if (parsed.success) {
      options.push({ id: parsed.data.id, label: parsed.data.displayName });
    }
  }
  if (options.length === 0) {
    return FALLBACK_TEACHERS;
  }
  if (options.some((option) => option.id === DEFAULT_TEACHER_ID)) {
    return options;
  }
  return [FALLBACK_TEACHER, ...options];
}

/** GET /api/v1/teachers, falling back to teacher.maya on any failure. */
export async function fetchTeachers(): Promise<readonly TeacherOption[]> {
  try {
    const response = await fetch(`${API_BASE}/api/v1/teachers`, { cache: 'no-store' });
    if (!response.ok) {
      return FALLBACK_TEACHERS;
    }
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      return FALLBACK_TEACHERS;
    }
    return teacherOptionsFrom(payload);
  } catch {
    return FALLBACK_TEACHERS;
  }
}

/** POST /api/v1/sessions. The gate attestation is this file's literal and nowhere else. */
export async function createSession(input: CreateSessionInput): Promise<CreateSessionOutcome> {
  const audience = AudienceProfileSchema.safeParse({
    ageBand: AGE_BAND,
    readingLevel: input.audience.readingLevel,
    priorKnowledge: input.audience.priorKnowledge,
    pace: input.audience.pace,
  });
  if (!audience.success) {
    return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
  }
  const teacherId =
    input.teacherId === undefined || input.teacherId === '' ? null : input.teacherId;
  const body = {
    topic: input.topic,
    audience: audience.data,
    ageGateAccepted: true,
    ...(teacherId === null ? {} : { teacherId }),
  };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
  }

  if (!response.ok) {
    const parsed = ApiErrorSchema.safeParse(payload);
    if (!parsed.success) {
      return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
    }
    return { ok: false, code: parsed.data.error.code, message: parsed.data.error.message };
  }

  const session = SessionViewSchema.safeParse(payload);
  if (!session.success) {
    return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
  }
  return { ok: true, session: session.data };
}

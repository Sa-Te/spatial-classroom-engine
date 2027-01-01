import {
  ApiErrorSchema,
  AudienceProfileSchema,
  LessonViewSchema,
  ModerationDecisionSchema,
  ModerationSignalSchema,
  NoteViewSchema,
  SessionViewSchema,
  TeacherViewSchema,
  TutorAnswerSchema,
  TutorQuestionSchema,
  type AudienceProfile,
  type LessonView,
  type ModerationDecision,
  type ModerationSignal,
  type NoteView,
  type SessionView,
  type TutorAnswer,
} from '@sce/contracts';

// The learner API layer (docs/TECHNICAL_DESIGN.md §14, §19, P4-entry-*, T54A).
// One place builds the learner request bodies and parses every response with the
// contracts, so the gate literal, the atMs parser and the error fallback cannot
// drift between components. No model output and no untrusted payload is read
// without a schema.

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8081';

export const DEFAULT_TEACHER_ID = 'teacher.maya';

/**
 * Reads ?atMs= into a non-negative integer millisecond instant.
 * Missing, negative, fractional, non-numeric or unsafe values fall back to 0.
 */
export function parseAtMs(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) {
    return 0;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return 0;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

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

export interface AskTutorInput {
  readonly text: string;
  readonly atMs: number;
}

export type AskTutorOutcome =
  | { readonly ok: true; readonly answer: TutorAnswer }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

/** Generic copy for a network failure or a response the contracts cannot read. */
export const GENERIC_SESSION_ERROR = 'The session could not be created. Try again.';

/** Generic copy for a failed question POST or a response the contracts cannot read. */
export const GENERIC_QUESTION_ERROR = 'The question could not be answered. Try again.';

interface JsonExchange {
  readonly response: Response;
  readonly payload: unknown;
}

interface ErrorEnvelope {
  readonly code: string;
  readonly message: string;
}

/** The one JSON exchange for the learner API; POST and GET differ only by init. */
async function exchangeJson(url: string, init: RequestInit): Promise<JsonExchange | null> {
  try {
    const response = await fetch(url, init);
    const payload: unknown = await response.json();
    return { response, payload };
  } catch {
    return null;
  }
}

/** The POST form of the one exchange, shared by createSession, askTutor and generateNotes. */
function postJson(url: string, body: unknown): Promise<JsonExchange | null> {
  return exchangeJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** The one ApiErrorSchema parser for the learner API. */
function errorFrom(payload: unknown): ErrorEnvelope | null {
  const parsed = ApiErrorSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  return { code: parsed.data.error.code, message: parsed.data.error.message };
}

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

  const exchange = await postJson(`${API_BASE}/api/v1/sessions`, body);
  if (exchange === null) {
    return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
  }

  if (!exchange.response.ok) {
    const error = errorFrom(exchange.payload);
    if (error === null) {
      return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
    }
    return { ok: false, code: error.code, message: error.message };
  }

  const session = SessionViewSchema.safeParse(exchange.payload);
  if (!session.success) {
    return { ok: false, code: null, message: GENERIC_SESSION_ERROR };
  }
  return { ok: true, session: session.data };
}

/** POST /api/v1/sessions/:id/questions. The learner question is not persisted client-side. */
export async function askTutor(sessionId: string, input: AskTutorInput): Promise<AskTutorOutcome> {
  const question = TutorQuestionSchema.safeParse({ text: input.text, atMs: input.atMs });
  if (!question.success) {
    return { ok: false, code: null, message: GENERIC_QUESTION_ERROR };
  }

  const exchange = await postJson(
    `${API_BASE}/api/v1/sessions/${sessionId}/questions`,
    question.data,
  );
  if (exchange === null) {
    return { ok: false, code: null, message: GENERIC_QUESTION_ERROR };
  }

  if (!exchange.response.ok) {
    const error = errorFrom(exchange.payload);
    if (error === null) {
      return { ok: false, code: null, message: GENERIC_QUESTION_ERROR };
    }
    return { ok: false, code: error.code, message: error.message };
  }

  const answer = TutorAnswerSchema.safeParse(exchange.payload);
  if (!answer.success) {
    return { ok: false, code: null, message: GENERIC_QUESTION_ERROR };
  }
  return { ok: true, answer: answer.data };
}

export type NoteOutcome =
  | { readonly ok: true; readonly note: NoteView }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

/** Generic copy for a failed notes POST or GET, or a response the contracts cannot read. */
export const GENERIC_NOTE_ERROR = 'The note could not be loaded or generated. Try again.';

function noteOutcome(exchange: JsonExchange | null): NoteOutcome {
  if (exchange === null) {
    return { ok: false, code: null, message: GENERIC_NOTE_ERROR };
  }
  if (!exchange.response.ok) {
    const error = errorFrom(exchange.payload);
    if (error === null) {
      return { ok: false, code: null, message: GENERIC_NOTE_ERROR };
    }
    return { ok: false, code: error.code, message: error.message };
  }
  const note = NoteViewSchema.safeParse(exchange.payload);
  if (!note.success) {
    return { ok: false, code: null, message: GENERIC_NOTE_ERROR };
  }
  return { ok: true, note: note.data };
}

/** POST /api/v1/sessions/:id/notes. Every call inserts a new immutable note row. */
export async function generateNotes(sessionId: string): Promise<NoteOutcome> {
  return noteOutcome(await postJson(`${API_BASE}/api/v1/sessions/${sessionId}/notes`, {}));
}

/** GET /api/v1/notes/:id. The note id is a bearer capability (`P4-notes-capability`). */
export async function getNote(noteId: string): Promise<NoteOutcome> {
  return noteOutcome(
    await exchangeJson(`${API_BASE}/api/v1/notes/${noteId}`, { method: 'GET', cache: 'no-store' }),
  );
}

export type LessonOutcome =
  | { readonly ok: true; readonly lesson: LessonView }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

/** Generic copy for a failed lesson GET or a response the contracts cannot read. */
export const GENERIC_LESSON_ERROR = 'The lesson could not be loaded. Try again.';

function lessonOutcome(exchange: JsonExchange | null): LessonOutcome {
  if (exchange === null) {
    return { ok: false, code: null, message: GENERIC_LESSON_ERROR };
  }
  if (!exchange.response.ok) {
    const error = errorFrom(exchange.payload);
    if (error === null) {
      return { ok: false, code: null, message: GENERIC_LESSON_ERROR };
    }
    return { ok: false, code: error.code, message: error.message };
  }
  const lesson = LessonViewSchema.safeParse(exchange.payload);
  if (!lesson.success) {
    return { ok: false, code: null, message: GENERIC_LESSON_ERROR };
  }
  return { ok: true, lesson: lesson.data };
}

/**
 * GET /api/v1/sessions/:id/lesson, the first web client of the stored-lesson read
 * (docs/TECHNICAL_DESIGN.md §14, T80). `LESSON_NOT_READY` and `SESSION_NOT_FOUND`
 * pass through from the envelope; a malformed 200 or a network failure is generic.
 */
export async function getLesson(sessionId: string): Promise<LessonOutcome> {
  return lessonOutcome(
    await exchangeJson(`${API_BASE}/api/v1/sessions/${sessionId}/lesson`, {
      method: 'GET',
      cache: 'no-store',
    }),
  );
}

export type BuildOutcome =
  | { readonly ok: true; readonly kind: 'started'; readonly session: SessionView }
  | { readonly ok: true; readonly kind: 'attach'; readonly code: string; readonly message: string }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

/** Generic copy for a failed build POST, a 202 the contracts cannot read, or a network failure. */
export const GENERIC_BUILD_ERROR = 'The build could not be started. Try again.';

/**
 * POST /api/v1/sessions/:id/build (docs/TECHNICAL_DESIGN.md §14, §19,
 * P6W-build-panel-mount). 202 is a started build, 409 BUILD_ALREADY_RUNNING is
 * the attach signal that opens the event stream, and any other refusal keeps
 * the server code and message.
 */
export async function startBuild(sessionId: string): Promise<BuildOutcome> {
  const exchange = await postJson(`${API_BASE}/api/v1/sessions/${sessionId}/build`, {});
  if (exchange === null) {
    return { ok: false, code: null, message: GENERIC_BUILD_ERROR };
  }
  if (!exchange.response.ok) {
    const error = errorFrom(exchange.payload);
    if (error === null) {
      return { ok: false, code: null, message: GENERIC_BUILD_ERROR };
    }
    if (exchange.response.status === 409 && error.code === 'BUILD_ALREADY_RUNNING') {
      return { ok: true, kind: 'attach', code: error.code, message: error.message };
    }
    return { ok: false, code: error.code, message: error.message };
  }
  if (exchange.response.status !== 202) {
    return { ok: false, code: null, message: GENERIC_BUILD_ERROR };
  }
  const session = SessionViewSchema.safeParse(exchange.payload);
  if (!session.success) {
    return { ok: false, code: null, message: GENERIC_BUILD_ERROR };
  }
  return { ok: true, kind: 'started', session: session.data };
}

export type SignalOutcome =
  | { readonly ok: true; readonly decision: ModerationDecision }
  | { readonly ok: false; readonly code: string | null; readonly message: string };

/** Generic copy for a failed signal POST or a response the contracts cannot read. */
export const GENERIC_MODERATION_ERROR = 'The report could not be sent. Try again.';

function signalOutcome(exchange: JsonExchange | null): SignalOutcome {
  if (exchange === null) {
    return { ok: false, code: null, message: GENERIC_MODERATION_ERROR };
  }
  if (!exchange.response.ok) {
    const error = errorFrom(exchange.payload);
    if (error === null) {
      return { ok: false, code: null, message: GENERIC_MODERATION_ERROR };
    }
    return { ok: false, code: error.code, message: error.message };
  }
  const decision = ModerationDecisionSchema.safeParse(exchange.payload);
  if (!decision.success) {
    return { ok: false, code: null, message: GENERIC_MODERATION_ERROR };
  }
  return { ok: true, decision: decision.data };
}

/** POST /api/v1/sessions/:id/signals. The signal is strict: no media field can pass. */
export async function postSignal(
  sessionId: string,
  signal: ModerationSignal,
): Promise<SignalOutcome> {
  const parsed = ModerationSignalSchema.safeParse(signal);
  if (!parsed.success) {
    return { ok: false, code: null, message: GENERIC_MODERATION_ERROR };
  }
  return signalOutcome(
    await postJson(`${API_BASE}/api/v1/sessions/${sessionId}/signals`, parsed.data),
  );
}

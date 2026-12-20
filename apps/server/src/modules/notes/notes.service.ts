import { and, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import {
  AudienceProfileSchema,
  EvidencePacketSchema,
  NoteViewSchema,
  TeacherViewSchema,
  type AudienceProfile,
  type EvidencePacket,
  type NoteView,
  type TeacherView,
} from '@sce/contracts';

import { isLiveSession } from '../../db/retention.js';
import * as schema from '../../db/schema.js';
import { checkSessionBudget, PER_SESSION_COST_CEILING_USD } from '../cost/budget.js';
import { recordCost } from '../cost/ledger.js';
import { getLessonView } from '../lesson/lesson.js';
import { renderNoteMarkdown } from './note-markdown.js';
import { runNotes, type NotesDeps, type NotesRefusalCode } from './notes.js';

type Database = NodePgDatabase<typeof schema>;

/** P2/P4 mocks bill nothing; pricing belongs to the adapter (§13.1). */
const ZERO_COST = '0.000000';
const RENDERED_FORMAT = 'markdown' as const;

export type NoteFailureCode = 'LESSON_NOT_READY' | 'COST_CEILING_REACHED' | NotesRefusalCode;

export interface CreateNoteDeps extends NotesDeps {
  /** Injected clock; the route supplies it and tests pin NOW through buildDeps.now. */
  readonly now?: () => Date;
}

export type NoteOutcome =
  | { readonly ok: true; readonly note: NoteView }
  | { readonly ok: false; readonly code: NoteFailureCode; readonly message: string };

/**
 * One note generation (§13, §14): loads the newest ready lesson, its attached
 * packet and the session voice, calls T48's pure `runNotes` and
 * `renderNoteMarkdown`, then writes the notes row and its ledger row in one
 * transaction. Grounding, citation and Markdown live only in T48.
 */
export async function createNote(
  db: Database,
  sessionId: string,
  deps: CreateNoteDeps,
): Promise<NoteOutcome> {
  const lesson = await getLessonView(db, sessionId);
  if (lesson === null) {
    return {
      ok: false,
      code: 'LESSON_NOT_READY',
      message: `Session \`${sessionId}\` has no ready lesson yet.`,
    };
  }

  // §17: the shared guard runs before the provider call; a refusal writes nothing.
  const budget = await checkSessionBudget(db, sessionId);
  if (!budget.ok) {
    return {
      ok: false,
      code: 'COST_CEILING_REACHED',
      message:
        `Session \`${sessionId}\` has spent $${budget.spentUsd}, meeting the ` +
        `$${PER_SESSION_COST_CEILING_USD} per-session cost ceiling.`,
    };
  }

  const packet = await loadAttachedPacket(db, lesson.id);
  const { audience, teacher } = await loadSessionVoice(db, sessionId);
  const generatedAt = (deps.now ?? (() => new Date()))().toISOString();

  const result = await runNotes(
    {
      lessonId: lesson.id,
      lessonVersion: lesson.version,
      evidencePacketId: packet.id,
      plan: lesson.plan,
      packet,
      audience,
      teacher,
      topic: lesson.plan.topic.rawText,
      generatedAt,
    },
    deps,
  );
  if (!result.ok) {
    return { ok: false, code: result.refusal.code, message: result.refusal.message };
  }

  // One render for the stored column; T48 owns every escape and link rule.
  const renderedMarkdown = renderNoteMarkdown(result.artefact);

  // One transaction: the ledger row's artefact_id must name a real notes row.
  const row = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(schema.notes)
      .values({
        lessonId: lesson.id,
        payload: result.artefact,
        renderedMarkdown,
        renderedFormat: RENDERED_FORMAT,
      })
      .returning({ id: schema.notes.id, createdAt: schema.notes.createdAt });
    if (inserted === undefined) {
      throw new Error('insert into notes returned no row');
    }

    await recordCost(tx, {
      sessionId,
      artefactKind: 'note',
      artefactId: inserted.id,
      provider: 'mock',
      model: result.provenance.model,
      promptVersion: result.provenance.promptVersion,
      units: result.provenance.units,
      estimatedCost: ZERO_COST,
    });
    return inserted;
  });

  return {
    ok: true,
    note: NoteViewSchema.parse({
      id: row.id,
      lessonId: lesson.id,
      payload: result.artefact,
      renderedMarkdown,
      renderedFormat: RENDERED_FORMAT,
      createdAt: row.createdAt.toISOString(),
    }),
  };
}

/**
 * The share read (§14): the stored row only, parsed by NoteViewSchema. It never
 * calls `runNotes` or `renderNoteMarkdown`, so stored Markdown is served
 * verbatim and a GET can never regenerate or write. Null is the route's 404.
 */
export async function getNoteView(db: Database, id: string): Promise<NoteView | null> {
  const [row] = await db
    .select({
      id: schema.notes.id,
      lessonId: schema.notes.lessonId,
      payload: schema.notes.payload,
      renderedMarkdown: schema.notes.renderedMarkdown,
      renderedFormat: schema.notes.renderedFormat,
      createdAt: schema.notes.createdAt,
    })
    .from(schema.notes)
    .innerJoin(schema.lessons, eq(schema.lessons.id, schema.notes.lessonId))
    .innerJoin(schema.sessions, eq(schema.sessions.id, schema.lessons.sessionId))
    .where(and(eq(schema.notes.id, id), isLiveSession()));
  if (row === undefined) {
    return null;
  }
  return NoteViewSchema.parse({
    id: row.id,
    lessonId: row.lessonId,
    payload: row.payload,
    renderedMarkdown: row.renderedMarkdown,
    renderedFormat: row.renderedFormat,
    createdAt: row.createdAt.toISOString(),
  });
}

/** The attached packet is the stored FK, never the model-written plan field. */
async function loadAttachedPacket(db: Database, lessonId: string): Promise<EvidencePacket> {
  const [row] = await db
    .select({ payload: schema.evidencePackets.payload })
    .from(schema.lessons)
    .innerJoin(
      schema.evidencePackets,
      eq(schema.evidencePackets.id, schema.lessons.evidencePacketId),
    )
    .where(eq(schema.lessons.id, lessonId));
  if (row === undefined) {
    throw new Error(`lesson ${lessonId} has no attached evidence packet`);
  }
  return EvidencePacketSchema.parse(row.payload);
}

/** JSONB columns are parsed at this read boundary; only TeacherView columns. */
async function loadSessionVoice(
  db: Database,
  sessionId: string,
): Promise<{ audience: AudienceProfile; teacher: TeacherView }> {
  const [row] = await db
    .select({
      audienceProfile: schema.sessions.audienceProfile,
      teacher: {
        id: schema.teachers.id,
        displayName: schema.teachers.displayName,
        archetype: schema.teachers.archetype,
        voiceId: schema.teachers.voiceId,
        registerByAge: schema.teachers.registerByAge,
        style: schema.teachers.style,
        avatarRef: schema.teachers.avatarRef,
      },
    })
    .from(schema.sessions)
    .innerJoin(schema.teachers, eq(schema.teachers.id, schema.sessions.teacherId))
    .where(eq(schema.sessions.id, sessionId));
  if (row === undefined) {
    throw new Error(`session ${sessionId} has no teacher row`);
  }
  return {
    audience: AudienceProfileSchema.parse(row.audienceProfile),
    teacher: TeacherViewSchema.parse(row.teacher),
  };
}

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import {
  AudienceProfileSchema,
  EvidencePacketSchema,
  TeacherViewSchema,
  TutorAnswerSchema,
  type AudienceProfile,
  type EvidencePacket,
  type LessonView,
  type TeacherView,
  type TutorAnswer,
  type TutorQuestion,
} from '@sce/contracts';
import { resolve, type UtteranceMeasurement } from '@sce/timeline';

import * as schema from '../../db/schema.js';
import { checkSessionBudget, PER_SESSION_COST_CEILING_USD } from '../cost/budget.js';
import { recordCost } from '../cost/ledger.js';
import { getLessonView } from '../lesson/lesson.js';
import { runTutor, type TutorDeps, type TutorRefusalCode } from './tutor.js';

type Database = NodePgDatabase<typeof schema>;

/** P2/P4 mocks bill nothing; pricing belongs to the adapter (§13.1). */
const ZERO_COST = '0.000000';

export type TutorAnswerFailureCode =
  'VALIDATION_FAILED' | 'LESSON_NOT_READY' | 'COST_CEILING_REACHED' | TutorRefusalCode;

export type TutorAnswerOutcome =
  | { readonly ok: true; readonly answer: TutorAnswer }
  | { readonly ok: false; readonly code: TutorAnswerFailureCode; readonly message: string };

/**
 * Runs one tutor turn around the pure `runTutor` (§13, §14): loads the newest
 * ready lesson, its attached packet and the session's persona and audience,
 * derives `lessonDurationMs` from the resolved scenes, and persists a successful
 * answer with its paired ledger row in one transaction. Grounding, citation and
 * resume gates live only in `runTutor`; this module only carries and stores.
 *
 * The question text is passed to `runTutor` and nowhere else: it is never
 * persisted, never logged and never used to look up prior answers.
 */
export async function answerTutorQuestion(
  db: Database,
  sessionId: string,
  question: TutorQuestion,
  deps: TutorDeps,
): Promise<TutorAnswerOutcome> {
  const lesson = await getLessonView(db, sessionId);
  if (lesson === null) {
    return {
      ok: false,
      code: 'LESSON_NOT_READY',
      message: `Session \`${sessionId}\` has no ready lesson yet.`,
    };
  }

  const lessonDurationMs = resolveLessonDurationMs(lesson);
  if (question.atMs > lessonDurationMs) {
    return {
      ok: false,
      code: 'VALIDATION_FAILED',
      message:
        `\`atMs\` ${question.atMs} is outside [0, ${lessonDurationMs}], ` +
        "the lesson's resolved duration in milliseconds.",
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

  const packet = await loadAttachedPacket(db, lesson);
  const { audience, teacher } = await loadSessionVoice(db, sessionId);

  const result = await runTutor(
    {
      question,
      lessonId: lesson.id,
      plan: lesson.plan,
      packet,
      audience,
      teacher,
      lessonDurationMs,
    },
    deps,
  );
  if (!result.ok) {
    return { ok: false, code: result.refusal.code, message: result.refusal.message };
  }

  // One transaction: the ledger row's artefact_id must name a real row (§13.1).
  const insertedId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.tutorAnswers)
      .values({
        sessionId,
        lessonId: lesson.id,
        answer: result.answer.answer,
        resumeAtMs: result.answer.resume.atMs,
        groundedClaimIds: result.answer.groundedClaimIds,
      })
      .returning({ id: schema.tutorAnswers.id });
    if (row === undefined) {
      throw new Error('insert into tutor_answers returned no row');
    }

    await recordCost(tx, {
      sessionId,
      artefactKind: 'tutor_answer',
      artefactId: row.id,
      provider: 'mock',
      model: result.provenance.model,
      promptVersion: result.provenance.promptVersion,
      units: result.provenance.units,
      estimatedCost: ZERO_COST,
    });
    return row.id;
  });

  // The model's answer.id is discarded: the persisted row's uuid is the id.
  return {
    ok: true,
    answer: TutorAnswerSchema.parse({
      id: insertedId,
      answer: result.answer.answer,
      groundedClaimIds: result.answer.groundedClaimIds,
      resume: { atMs: result.answer.resume.atMs },
    }),
  };
}

/**
 * §14: `lessonDurationMs` is the maximum `timeline.durationMs` over the lesson's
 * scenes, resolved at request time against each scene's stored utterances.
 * `LessonPlan.durationTargetSec` is a target, not the truth, and is never read.
 * A ready lesson resolved cleanly at validation, so a refusal here throws as
 * corrupt stored data rather than falling back to a default.
 */
function resolveLessonDurationMs(lesson: LessonView): number {
  let durationMs = 0;
  for (const scene of lesson.scenes) {
    const utterances: Record<string, UtteranceMeasurement> = {};
    for (const utterance of scene.utterances) {
      utterances[utterance.utteranceId] = {
        startMs: utterance.startMs,
        durationMs: utterance.durationMs,
        wordTimings: utterance.wordTimings,
      };
    }

    const resolved = resolve({ cueSheet: scene.cueSheet, utterances });
    if (!resolved.ok) {
      const codes = resolved.problems.map((problem) => problem.code).join(', ');
      throw new Error(
        `stored scene ${scene.id} in lesson ${lesson.id} does not resolve (${codes})`,
      );
    }
    durationMs = Math.max(durationMs, resolved.timeline.durationMs);
  }
  return durationMs;
}

/**
 * The attached packet is the row `lessons.evidence_packet_id` points at (§13),
 * not `plan.evidencePacketId`: the plan field is model output, so the stored
 * foreign key is the authority on which packet grounds the lesson.
 */
async function loadAttachedPacket(db: Database, lesson: LessonView): Promise<EvidencePacket> {
  const [row] = await db
    .select({ payload: schema.evidencePackets.payload })
    .from(schema.lessons)
    .innerJoin(
      schema.evidencePackets,
      eq(schema.evidencePackets.id, schema.lessons.evidencePacketId),
    )
    .where(eq(schema.lessons.id, lesson.id));
  if (row === undefined) {
    throw new Error(`lesson ${lesson.id} has no attached evidence packet`);
  }
  return EvidencePacketSchema.parse(row.payload);
}

/** JSONB columns are parsed here, at the read boundary, per §13. */
async function loadSessionVoice(
  db: Database,
  sessionId: string,
): Promise<{ audience: AudienceProfile; teacher: TeacherView }> {
  const [row] = await db
    .select({
      audienceProfile: schema.sessions.audienceProfile,
      // The TeacherView columns only: TeacherViewSchema is strict, so the row's
      // createdAt must not be handed to it.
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

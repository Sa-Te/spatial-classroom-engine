import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { LessonViewSchema, type LessonView } from '@sce/contracts';

import { isLiveSession } from '../../db/retention.js';
import * as schema from '../../db/schema.js';

type Database = NodePgDatabase<typeof schema>;

/**
 * The newest ready lesson for a session (§14): the row with the highest
 * `version` whose `ready_at` is not null. Version, not time — a rebuild inserts
 * `max(version) + 1`, so ordering by `version` is what "newest" means even if a
 * later build's `ready_at` were somehow earlier. Null is "nothing ready yet",
 * not an error; the route turns it into `404 LESSON_NOT_READY`.
 *
 * Every jsonb column is parsed by the contract that owns its shape, so a corrupt
 * row fails here, at the read boundary, rather than reaching a client unchecked.
 */
export async function getLessonView(db: Database, sessionId: string): Promise<LessonView | null> {
  // The session join carries the shared live-session predicate: an expired
  // session's lesson is not readable even if the route check were bypassed.
  const [row] = await db
    .select({ lesson: schema.lessons })
    .from(schema.lessons)
    .innerJoin(schema.sessions, eq(schema.sessions.id, schema.lessons.sessionId))
    .where(
      and(
        eq(schema.lessons.sessionId, sessionId),
        isNotNull(schema.lessons.readyAt),
        isLiveSession(),
      ),
    )
    .orderBy(desc(schema.lessons.version))
    .limit(1);

  const lesson = row?.lesson;
  if (lesson === undefined || lesson.readyAt === null) {
    return null;
  }

  const sceneRows = await db
    .select()
    .from(schema.scenes)
    .where(eq(schema.scenes.lessonId, lesson.id))
    .orderBy(schema.scenes.index);

  const sceneIds = sceneRows.map((scene) => scene.id);
  const utteranceRows =
    sceneIds.length === 0
      ? []
      : await db
          .select()
          .from(schema.utterances)
          .where(inArray(schema.utterances.sceneId, sceneIds))
          .orderBy(schema.utterances.startMs);

  const utterancesByScene = new Map<string, typeof utteranceRows>();
  for (const utterance of utteranceRows) {
    const list = utterancesByScene.get(utterance.sceneId) ?? [];
    list.push(utterance);
    utterancesByScene.set(utterance.sceneId, list);
  }

  return LessonViewSchema.parse({
    id: lesson.id,
    sessionId: lesson.sessionId,
    version: lesson.version,
    readyAt: lesson.readyAt.toISOString(),
    plan: lesson.plan,
    scenes: sceneRows.map((scene) => ({
      id: scene.id,
      index: scene.index,
      idea: scene.idea,
      sceneSpec: scene.sceneSpec,
      // A ready lesson has validated every scene against its sheet, so a null
      // sheet here is corruption; the schema rejects it rather than guessing.
      cueSheet: scene.cueSheet,
      utterances: (utterancesByScene.get(scene.id) ?? []).map((utterance) => ({
        // The director's id, not the row uuid: this is what a cue's atWord resolves to.
        utteranceId: utterance.utteranceKey,
        text: utterance.text,
        startMs: utterance.startMs,
        durationMs: utterance.durationMs,
        wordTimings: utterance.wordTimings,
      })),
    })),
  });
}

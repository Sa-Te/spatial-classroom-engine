import { z } from 'zod';
import { CueSheetSchema, WordTimingSchema } from './cue-sheet.js';
import { LessonPlanSchema } from './lesson.js';
import { SceneSpecSchema } from './scene-spec.js';

// The API view of a ready lesson (docs/TECHNICAL_DESIGN.md §13, §14): what
// `GET /api/v1/sessions/:id/lesson` returns. The rows are assembled here rather
// than exposed directly, so the database layout can change without breaking a
// client, and jsonb columns are parsed by the contracts that own their shape.

// One measured utterance. `utteranceId` is the director's deterministic id
// (`${sceneId}:u1`), stored in `utterances.utterance_key` — the join a cue's
// `at.utteranceId` resolves to (§13). `wordTimings` is nullable for the same
// reason the column is: null means the engine returned no word boundaries.
export const LessonUtteranceViewSchema = z
  .object({
    utteranceId: z.string().min(1),
    text: z.string(),
    startMs: z.number().int().min(0),
    durationMs: z.number().int().min(0),
    wordTimings: z.array(WordTimingSchema).nullable(),
  })
  .strict();

// One scene: the spec the composer wrote, the sheet the director wrote, and the
// utterances the sheet's atWord cues address. `cueSheet` is non-null because a
// lesson is only `ready` once every scene has validated against its sheet.
export const LessonSceneViewSchema = z
  .object({
    id: z.uuid(),
    index: z.number().int().min(0),
    idea: z.string().min(1),
    sceneSpec: SceneSpecSchema,
    cueSheet: CueSheetSchema,
    utterances: z.array(LessonUtteranceViewSchema),
  })
  .strict();

export const LessonViewSchema = z
  .object({
    id: z.uuid(),
    sessionId: z.uuid(),
    version: z.number().int().min(1),
    // ISO string at the boundary: nothing outside the database sees a Date.
    readyAt: z.iso.datetime(),
    // Reused, not restated: a lesson view carries the shipped plan shape.
    plan: LessonPlanSchema,
    scenes: z.array(LessonSceneViewSchema),
  })
  .strict();

export type LessonUtteranceView = z.infer<typeof LessonUtteranceViewSchema>;
export type LessonSceneView = z.infer<typeof LessonSceneViewSchema>;
export type LessonView = z.infer<typeof LessonViewSchema>;

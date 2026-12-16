import { z } from 'zod';
import type { Claim } from './evidence.js';

// The tutor Q&A pair (docs/TECHNICAL_DESIGN.md §7). The live tutor answers only
// from the frozen evidence packet, so every answer names the claim ids that
// ground it; resolving those ids against the packet is the tutor's job.

// evidence.ts exports `Claim` (`id: string`) but no runtime claim-id schema.
// Reuse `Claim['id']` and enforce non-empty at this boundary; do not restate Claim.
const claimIdSchema: z.ZodType<Claim['id']> = z.string().min(1);

export const TutorQuestionSchema = z
  .object({
    text: z.string().min(1),
    // Milliseconds from lesson start (t = 0); an integer, never negative.
    atMs: z.number().int().min(0),
  })
  .strict();

export type TutorQuestion = z.infer<typeof TutorQuestionSchema>;

export const TutorAnswerSchema = z
  .object({
    // The tutor_answers row uuid (T42), not a lesson id.
    id: z.uuid(),
    answer: z.string().min(1),
    groundedClaimIds: z.array(claimIdSchema).min(1),
    resume: z
      .object({
        // No upper bound here: a schema cannot know the lesson's duration.
        // T46/T47 enforce [0, lessonDurationMs] at runtime against
        // timeline.durationMs.
        atMs: z.number().int().min(0),
      })
      .strict(),
  })
  .strict();

export type TutorAnswer = z.infer<typeof TutorAnswerSchema>;

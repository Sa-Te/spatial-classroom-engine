import { z } from 'zod';
import { AudienceProfileSchema } from './lesson.js';

// The API view of a session (docs/TECHNICAL_DESIGN.md §13, §14): what POST and
// GET return. Deliberately not the row shape — `sessions` has no topic column, so
// the view joins `topics.raw_text`, and the database layout is free to change
// without breaking a client. Dates are ISO strings at the boundary: nothing
// outside the database ever sees a `Date`.
export const SessionViewSchema = z
  .object({
    id: z.uuid(),
    // The learner's words. Non-empty: a session without a topic is not a session.
    topic: z.string().min(1),
    audience: AudienceProfileSchema,
    // The current build state, `queued` on creation. The eight-state CHECK is
    // `build_events`', not `sessions`', so this stays an open string.
    state: z.string().min(1),
    createdAt: z.iso.datetime(),
    // Null until P6 answers OPEN-5; the retention window is not T20's decision.
    expiresAt: z.iso.datetime().nullable(),
  })
  .strict();

export type SessionView = z.infer<typeof SessionViewSchema>;

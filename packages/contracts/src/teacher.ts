import { z } from 'zod';

// The persona contract (docs/TECHNICAL_DESIGN.md §7, §13, docs/adr/0019):
// the view of a `teachers` row, distinct from `AudienceProfile` — a teacher is
// who a lesson is performed by, the audience is who it is performed for.
// `registerByAge` is keyed by the closed band set; adding a band is a contract
// change, not a free-form string.
export const REGISTER_AGE_BAND = '16+' as const;

const registerByAgeSchema = z
  .object({
    [REGISTER_AGE_BAND]: z.string().min(1),
  })
  .strict();

export const TeacherViewSchema = z
  .object({
    // Stable logical id, e.g. `teacher.maya`; `POST /sessions` validates teacherId against `teachers`.
    id: z.string().min(1),
    displayName: z.string().min(1),
    archetype: z.string().min(1),
    // Logical label only in P4: no real TTS voice is signed (P4-personas).
    voiceId: z.string().min(1),
    registerByAge: registerByAgeSchema,
    style: z.string().min(1),
    avatarRef: z.string().min(1),
  })
  .strict();

export type TeacherView = z.infer<typeof TeacherViewSchema>;

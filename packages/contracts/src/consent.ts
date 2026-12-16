import { z } from 'zod';

// The 16+ gate is an attestation, not age verification (P4-dod-5,
// docs/adr/0019): the learner states they are 16+. The literal `true` is the
// point — a truthy value must not satisfy the gate.
export const AgeGateAcceptanceSchema = z
  .object({
    ageGateAccepted: z.literal(true),
  })
  .strict();

// The API view of a `consents` row (docs/TECHNICAL_DESIGN.md §13). Dates are ISO
// strings at the boundary like every other view; `withdrawn_at` is not in this
// view because P4 records acceptance only.
export const ConsentViewSchema = z
  .object({
    subjectId: z.uuid(),
    purpose: z.literal('age_gate'),
    version: z.literal('1'),
    grantedAt: z.iso.datetime(),
  })
  .strict();

export type AgeGateAcceptance = z.infer<typeof AgeGateAcceptanceSchema>;
export type ConsentView = z.infer<typeof ConsentViewSchema>;

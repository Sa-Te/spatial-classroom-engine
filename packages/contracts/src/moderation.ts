import { z } from 'zod';

// Moderation contracts (docs/TECHNICAL_DESIGN.md §7, §13, §20; ADR 0019).
//
// The server accepts a signal, never media (AGENTS.md §1.2 invariant 10), so
// ModerationSignal has exactly three fields and a strict object rejects any
// media, URL or transcript key by construction. The kind and severity sets
// are adopted by instruction: §20 and ADR 0011 named no vocabulary for them
// (recorded in §20.1). No severity ordering lives here — the ladder (T50)
// owns transitions and ordering.

export const ModerationKindSchema = z.enum([
  'profanity',
  'harassment',
  'sexual_content',
  'self_harm',
  'off_topic',
]);

export const ModerationSeveritySchema = z.enum(['low', 'medium', 'high']);

export const ModerationSignalSchema = z
  .object({
    kind: ModerationKindSchema,
    severity: ModerationSeveritySchema,
    // A short identifier, not prose and not a data URL: the pattern admits
    // only letters, digits, dot, underscore and hyphen, so the one free
    // string field cannot smuggle media or text.
    detectorVersion: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/),
  })
  .strict();

export type ModerationKind = z.infer<typeof ModerationKindSchema>;
export type ModerationSeverity = z.infer<typeof ModerationSeveritySchema>;
export type ModerationSignal = z.infer<typeof ModerationSignalSchema>;

// No `removed` value: autonomous moderation may pause, mute and warn but may
// never permanently punish (AGENTS.md §1.2 invariant 11; ADR 0011).
export const ModerationLevelSchema = z.enum(['clear', 'warned', 'muted', 'paused']);

// No `remove` action: the ladder's "never permanently removes" is a
// type-level property, not a code convention. Permanent removal is human-only
// and has no path until auth exists.
export const ModerationActionSchema = z.enum(['none', 'warn', 'mute', 'pause']);

export type ModerationLevel = z.infer<typeof ModerationLevelSchema>;
export type ModerationAction = z.infer<typeof ModerationActionSchema>;

// The ladder's output. `reversible` is the literal true, so an irreversible
// autonomous decision is unrepresentable. There is no learner-facing message
// field: UI copy is derived from the action, not stored as generated text.
export const ModerationDecisionSchema = z
  .object({
    level: ModerationLevelSchema,
    action: ModerationActionSchema,
    reversible: z.literal(true),
  })
  .strict();

export type ModerationDecision = z.infer<typeof ModerationDecisionSchema>;

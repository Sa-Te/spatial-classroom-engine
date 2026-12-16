import { z } from 'zod';
import { SourceSchema, type Claim } from './evidence.js';

// The stored note payload (docs/TECHNICAL_DESIGN.md §13). Structured only: the
// rendered Markdown is T48's derived output in its own `notes.rendered_markdown`
// column and is never trusted from this payload.

// evidence.ts exports `Claim` (`id: string`) but no runtime claim-id schema.
// Reuse `Claim['id']` and enforce non-empty at this boundary; do not restate Claim.
const claimIdSchema: z.ZodType<Claim['id']> = z.string().min(1);

const NoteSectionSchema = z
  .object({
    heading: z.string().min(1),
    claimIds: z.array(claimIdSchema).min(1),
  })
  .strict();

const NoteClaimSchema = z
  .object({
    claimId: claimIdSchema,
    text: z.string().min(1),
  })
  .strict();

export const NoteArtifactSchema = z
  .object({
    schemaVersion: z.literal(1),
    lessonId: z.uuid(),
    lessonVersion: z.number().int().min(1),
    evidencePacketId: z.uuid(),
    generatedAt: z.iso.datetime(),
    title: z.string().min(1),
    // Adopted by instruction (T40): a non-empty string, not §6's TopicRef.
    topic: z.string().min(1),
    sections: z.array(NoteSectionSchema).min(1),
    claims: z.array(NoteClaimSchema).min(1),
    // Reuses the evidence contract; never a second source shape.
    sources: z.array(SourceSchema).min(1),
  })
  .strict();

export type NoteArtifact = z.infer<typeof NoteArtifactSchema>;

import { z } from 'zod';
import { NoteArtifactSchema } from './note.js';

// The API view of a persisted note (docs/TECHNICAL_DESIGN.md §13, §14): what
// POST /api/v1/sessions/:id/notes returns and GET /api/v1/notes/:id serves.
// Reuses NoteArtifactSchema by identity: lessonVersion and evidencePacketId
// already live in the payload, so restating them would give one value two homes.
export const NoteViewSchema = z
  .object({
    id: z.uuid(),
    lessonId: z.uuid(),
    payload: NoteArtifactSchema,
    renderedMarkdown: z.string(),
    renderedFormat: z.literal('markdown'),
    createdAt: z.iso.datetime(),
  })
  .strict();

export type NoteView = z.infer<typeof NoteViewSchema>;

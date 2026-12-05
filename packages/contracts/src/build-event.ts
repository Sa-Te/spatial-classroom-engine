import { z } from 'zod';

// The eight §15 pipeline states, in order: the seven success states and the
// terminal failure state.
// The database enforces the same closed set (`build_events_state_check`), so a
// replayed stream can never carry a state no player can render.
export const BUILD_EVENT_STATES = [
  'queued',
  'researching',
  'planning',
  'composing',
  'directing',
  'validating',
  'ready',
  'failed',
] as const;

// One stored `build_events` row as the SSE stream carries it (docs/TECHNICAL_DESIGN.md
// §14). `seq` is the stream's identity and the replay cursor; `createdAt` is the
// row's database default, ISO at the boundary like every other date.
export const BuildEventViewSchema = z
  .object({
    seq: z.number().int().positive(),
    state: z.enum(BUILD_EVENT_STATES),
    payload: z.record(z.string(), z.unknown()),
    createdAt: z.iso.datetime(),
  })
  .strict();

export type BuildEventView = z.infer<typeof BuildEventViewSchema>;

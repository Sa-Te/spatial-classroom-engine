import { and, asc, eq, gt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { BuildEventViewSchema, type BuildEventView } from '@sce/contracts';

import * as schema from '../../db/schema.js';

type Database = NodePgDatabase<typeof schema>;

/**
 * §15: the stream polls stored rows instead of subscribing to an in-memory
 * emitter. Deliberate for P2's single process; P7's multi-instance queue
 * replaces it with real pub/sub.
 */
export const BUILD_EVENT_POLL_INTERVAL_MS = 50;

const TERMINAL_STATES: ReadonlySet<BuildEventView['state']> = new Set(['ready', 'failed']);

/** Reads one session's events after `afterSeq`, ascending; `seq` is the cursor. */
export async function readBuildEvents(
  db: Database,
  sessionId: string,
  afterSeq: number,
): Promise<BuildEventView[]> {
  const rows = await db
    .select({
      seq: schema.buildEvents.seq,
      state: schema.buildEvents.state,
      payload: schema.buildEvents.payload,
      createdAt: schema.buildEvents.createdAt,
    })
    .from(schema.buildEvents)
    .where(and(eq(schema.buildEvents.sessionId, sessionId), gt(schema.buildEvents.seq, afterSeq)))
    .orderBy(asc(schema.buildEvents.seq));

  // Parsed at the boundary: the CHECK constraint guarantees the state, but the
  // stream must never hand a client a frame the contract rejects.
  return rows.map((row) =>
    BuildEventViewSchema.parse({
      seq: row.seq,
      state: row.state,
      payload: row.payload,
      createdAt: row.createdAt.toISOString(),
    }),
  );
}

function formatBuildEventFrame(event: BuildEventView): string {
  return `id: ${event.seq}\nevent: ${event.state}\ndata: ${JSON.stringify(event)}\n\n`;
}

export interface BuildEventSink {
  write(frame: string): void;
  end(): void;
}

export interface PumpBuildEventsOptions {
  readonly db: Database;
  readonly sessionId: string;
  readonly afterSeq: number;
  readonly sink: BuildEventSink;
  readonly signal?: AbortSignal;
}

/**
 * Emits unseen rows on an interval and returns once a terminal state is written
 * or the client goes away. `sink.end()` runs in `finally`, so an aborted or
 * failed pump cannot leave the connection open.
 */
export async function pumpBuildEvents(options: PumpBuildEventsOptions): Promise<void> {
  const { db, sessionId, sink, signal } = options;
  let lastSeq = options.afterSeq;

  try {
    while (!isAborted(signal)) {
      for (const event of await readBuildEvents(db, sessionId, lastSeq)) {
        if (isAborted(signal)) return;
        sink.write(formatBuildEventFrame(event));
        lastSeq = event.seq;
        if (TERMINAL_STATES.has(event.state)) return;
      }
      if (isAborted(signal)) return;
      await sleep(BUILD_EVENT_POLL_INTERVAL_MS, signal);
    }
  } finally {
    sink.end();
  }
}

/** A call, not an inline check: inline narrowing would make the loop's re-check dead code. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

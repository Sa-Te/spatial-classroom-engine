import { BUILD_EVENT_STATES, BuildEventViewSchema, type BuildEventView } from '@sce/contracts';

// Pure build-event parser and reducer (docs/TECHNICAL_DESIGN.md §14, §19,
// P6W-build-events-testing). The panel feeds raw SSE frame text and applies
// validated events by seq; nothing here touches the DOM, network or a clock.

export type BuildState = BuildEventView['state'];

/**
 * Parses one SSE frame text. `{ ok: true, frame }` carries the validated
 * `BuildEventView` keyed by its `id:` line: `frame.seq` equals the id and
 * `frame.state` equals the `event:` line. `{ ok: false, reason }` names why a
 * frame was rejected.
 */
export type BuildEventFrameResult =
  | { readonly ok: true; readonly frame: BuildEventView }
  | { readonly ok: false; readonly reason: string };

export function parseBuildEventFrame(text: string): BuildEventFrameResult {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, reason: 'empty frame' };
  }
  let idRaw: string | undefined;
  let event: string | undefined;
  const dataLines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line === '' || line.startsWith(':')) continue;
    const sep = line.indexOf(':');
    const field = sep === -1 ? line : line.slice(0, sep);
    const raw = sep === -1 ? '' : line.slice(sep + 1);
    const value = raw.startsWith(' ') ? raw.slice(1) : raw;
    if (field === 'id') {
      if (idRaw !== undefined) return { ok: false, reason: 'duplicate id' };
      idRaw = value;
    } else if (field === 'event') {
      if (event !== undefined) return { ok: false, reason: 'duplicate event' };
      event = value;
    } else if (field === 'data') {
      dataLines.push(value);
    } else {
      return { ok: false, reason: `unknown field: ${field}` };
    }
  }
  if (idRaw === undefined || idRaw === '') return { ok: false, reason: 'missing id' };
  if (event === undefined || event === '') return { ok: false, reason: 'missing event' };
  if (dataLines.length === 0) return { ok: false, reason: 'missing data' };
  if (!/^\d+$/.test(idRaw)) return { ok: false, reason: 'non-integer id' };
  const id = Number(idRaw);
  if (!Number.isSafeInteger(id) || id < 1) return { ok: false, reason: 'id out of range' };
  let raw: unknown;
  try {
    raw = JSON.parse(dataLines.join('\n'));
  } catch {
    return { ok: false, reason: 'bad JSON' };
  }
  const parsed = BuildEventViewSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'schema mismatch' };
  if (parsed.data.seq !== id) return { ok: false, reason: 'id mismatch' };
  if (parsed.data.state !== event) return { ok: false, reason: 'event mismatch' };
  return { ok: true, frame: parsed.data };
}

export interface BuildStateCount {
  readonly state: BuildState;
  readonly count: number;
}

export interface BuildProgress {
  readonly current: BuildState | null;
  readonly lastSeq: number;
  readonly seen: readonly BuildState[];
  readonly counts: readonly BuildStateCount[];
  readonly event: BuildEventView | null;
}

function zeroCounts(): readonly BuildStateCount[] {
  return BUILD_EVENT_STATES.map((state) => ({ state, count: 0 }));
}

export const INITIAL_BUILD_PROGRESS: BuildProgress = {
  current: null,
  lastSeq: 0,
  seen: [],
  counts: zeroCounts(),
  event: null,
};

/** Applies one validated event; a seq at or below the cursor is ignored. */
export function applyBuildEvent(progress: BuildProgress, frame: BuildEventView): BuildProgress {
  if (frame.seq <= progress.lastSeq) return progress;
  return {
    current: frame.state,
    lastSeq: frame.seq,
    seen: [...progress.seen, frame.state],
    counts: progress.counts.map((entry) =>
      entry.state === frame.state ? { state: entry.state, count: entry.count + 1 } : entry,
    ),
    event: frame,
  };
}

export function isTerminalBuildState(state: BuildState): boolean {
  return state === 'ready' || state === 'failed';
}

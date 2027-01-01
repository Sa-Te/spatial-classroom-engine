import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BuildEventViewSchema, type BuildEventView } from '@sce/contracts';
import {
  INITIAL_BUILD_PROGRESS,
  applyBuildEvent,
  isTerminalBuildState,
  parseBuildEventFrame,
  type BuildState,
} from './build-events';

// The pure build-event parser and reducer (docs/TECHNICAL_DESIGN.md §14, §19,
// P6W-build-events-testing). No DOM, no fetch, no clock: frames are raw SSE
// text and the reducer applies validated events by seq.

const CREATED_AT = '2027-01-01T00:00:00.000Z';
const ALL_STATES: readonly BuildState[] = [
  'queued',
  'researching',
  'planning',
  'composing',
  'directing',
  'validating',
  'ready',
  'failed',
];

function event(
  seq: number,
  state: BuildState,
  payload: Record<string, unknown> = {},
): BuildEventView {
  return BuildEventViewSchema.parse({ seq, state, payload, createdAt: CREATED_AT });
}

function frameText(seq: number, state: BuildState, payload: Record<string, unknown> = {}): string {
  return `id: ${seq}\nevent: ${state}\ndata: ${JSON.stringify(event(seq, state, payload))}\n\n`;
}

describe('parseBuildEventFrame', () => {
  it('parses a valid frame into the validated BuildEventView keyed by its id', () => {
    const result = parseBuildEventFrame(frameText(3, 'planning', { stage: 'plan' }));

    expect(result).toEqual({ ok: true, frame: event(3, 'planning', { stage: 'plan' }) });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
    expect(result.frame.seq).toBe(3);
    expect(result.frame.state).toBe('planning');
    expect(result.frame.payload).toEqual({ stage: 'plan' });
  });

  it('joins multi-line data fields before parsing the JSON', () => {
    const dataLines = JSON.stringify(event(4, 'composing'), null, 2)
      .split('\n')
      .map((line) => `data: ${line}`)
      .join('\n');
    const frame = `id: 4\nevent: composing\n${dataLines}\n\n`;

    const result = parseBuildEventFrame(frame);

    expect(result).toEqual({ ok: true, frame: event(4, 'composing') });
  });

  it.each([
    ['empty frame', ''],
    ['missing id', `event: queued\ndata: ${JSON.stringify(event(1, 'queued'))}\n\n`],
    ['missing event', `id: 1\ndata: ${JSON.stringify(event(1, 'queued'))}\n\n`],
    ['missing data', 'id: 1\nevent: queued\n\n'],
    ['bad JSON', 'id: 1\nevent: queued\ndata: {not json\n\n'],
    [
      'unknown state',
      `id: 1\nevent: boiling\ndata: ${JSON.stringify({ ...event(1, 'queued'), state: 'boiling' })}\n\n`,
    ],
    [
      'schema mismatch',
      `id: 1\nevent: queued\ndata: ${JSON.stringify({
        seq: 1,
        state: 'queued',
        payload: {},
        createdAt: 'not-a-date',
      })}\n\n`,
    ],
    [
      'strict schema mismatch (extra field)',
      `id: 1\nevent: queued\ndata: ${JSON.stringify({ ...event(1, 'queued'), extra: true })}\n\n`,
    ],
    ['id mismatch', `id: 2\nevent: queued\ndata: ${JSON.stringify(event(1, 'queued'))}\n\n`],
    ['event mismatch', `id: 1\nevent: planning\ndata: ${JSON.stringify(event(1, 'queued'))}\n\n`],
    [
      'unknown field',
      `id: 1\nevent: queued\nretry: 100\ndata: ${JSON.stringify(event(1, 'queued'))}\n\n`,
    ],
    ['non-integer id', `id: one\nevent: queued\ndata: ${JSON.stringify(event(1, 'queued'))}\n\n`],
    [
      'zero id',
      `id: 0\nevent: queued\ndata: ${JSON.stringify({ ...event(1, 'queued'), seq: 0 })}\n\n`,
    ],
    [
      'duplicate id',
      `id: 1\nid: 2\nevent: queued\ndata: ${JSON.stringify(event(1, 'queued'))}\n\n`,
    ],
  ])('rejects a malformed frame: %s', (_label, text) => {
    const result = parseBuildEventFrame(text);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason.length).toBeGreaterThan(0);
    }
  });
});

describe('applyBuildEvent', () => {
  it('starts with no current state, cursor 0 and zero counts for the eight states', () => {
    expect(INITIAL_BUILD_PROGRESS).toEqual({
      current: null,
      lastSeq: 0,
      seen: [],
      counts: ALL_STATES.map((state) => ({ state, count: 0 })),
      event: null,
    });
  });

  it('applies the eight states by seq and reports current, seen and counts', () => {
    let progress = INITIAL_BUILD_PROGRESS;
    ALL_STATES.forEach((state, index) => {
      const seq = index + 1;
      progress = applyBuildEvent(progress, event(seq, state, { seq }));
      expect(progress.current).toBe(state);
      expect(progress.lastSeq).toBe(seq);
    });

    expect(progress.seen).toEqual(ALL_STATES);
    expect(progress.counts.map((entry) => entry.count)).toEqual(ALL_STATES.map(() => 1));
    expect(progress.event).toEqual(event(8, 'failed', { seq: 8 }));
  });

  it('ignores a duplicate seq and an out-of-order lower seq without changing the progress', () => {
    const first = applyBuildEvent(INITIAL_BUILD_PROGRESS, event(2, 'researching'));
    const duplicate = applyBuildEvent(first, event(2, 'researching'));
    const lower = applyBuildEvent(first, event(1, 'queued'));

    expect(duplicate).toBe(first);
    expect(lower).toBe(first);
    expect(first.seen).toEqual(['researching']);
    expect(first.counts.find((entry) => entry.state === 'researching')?.count).toBe(1);
    expect(first.counts.find((entry) => entry.state === 'queued')?.count).toBe(0);
    expect(first.lastSeq).toBe(2);

    const higher = applyBuildEvent(first, event(5, 'planning'));
    expect(higher.current).toBe('planning');
    expect(higher.lastSeq).toBe(5);
    expect(higher.seen).toEqual(['researching', 'planning']);
  });

  it('treats ready and failed as the only terminal states', () => {
    for (const state of ALL_STATES) {
      expect(isTerminalBuildState(state), state).toBe(state === 'ready' || state === 'failed');
    }
  });

  it('contains no DOM, network or clock token outside comments', () => {
    const source = readFileSync(join(process.cwd(), 'src/features/learner/build-events.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const token of [
      'fetch(',
      'EventSource',
      'Date',
      'performance',
      'Math.random',
      'setTimeout',
      'window.',
      'document.',
    ]) {
      expect(source, `build-events must not use ${token}`).not.toContain(token);
    }
    expect(source).not.toMatch(/from\s+['"](?:react|next|three|@react-three\/|@sce\/timeline)/);
  });
});

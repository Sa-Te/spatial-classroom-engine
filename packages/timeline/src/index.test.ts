import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Cue, CueSheet, WordTiming } from '@sce/contracts';
// The BARE package name, on purpose. This is how a consumer names the library
// (`import { resolve } from '@sce/timeline'`), and before the package had an
// entry point `.` resolved to the sorter alone. The bare name resolves through
// that package's `exports` map to `dist/index.js`, so this test runs against
// built output and needs the packages compiled first — which is why the root
// `test` script runs `build:packages` before it. The `dist`-backed export map
// itself is asserted below and, at runtime, by
// `node --input-type=module -e "await import('@sce/timeline')"`.
import { entriesDueAt, resolve, sortTimeline, type UtteranceMeasurement } from '@sce/timeline';

function timing(word: string, startMs: number, endMs: number): WordTiming {
  return { word, startMs, endMs };
}

// "the sun burns", so a word-anchored cue on 'sun' must land at 300 ms.
const words: WordTiming[] = [
  timing('the', 0, 300),
  timing('sun', 300, 800),
  timing('burns', 800, 1_400),
];

const speech: Record<string, UtteranceMeasurement> = {
  u1: { startMs: 0, durationMs: 1_400, wordTimings: words },
};

function sheet(cues: readonly Cue[]): CueSheet {
  return {
    schemaVersion: 1,
    sceneId: 'solar-system',
    utterances: [{ id: 'u1', text: 'the sun burns', voiceId: 'voice-teacher' }],
    cues: [...cues],
  };
}

const lockOffCue: Cue = {
  id: 'c-lock-off',
  track: 'camera',
  primitive: 'camera.lockOff',
  at: { utteranceId: 'u1', wordIndex: 1 },
  params: { framing: 'mediumFront' },
  motivation: 'hold the framing while the sun is named',
};

describe('@sce/timeline entry point', () => {
  it('points the package export map at the curated entry, not at the sorter module', () => {
    // P2's server imports `resolve` and `entriesDueAt` by bare name. If `.` ever
    // points back at timeline.js those imports are `undefined` at runtime, and
    // the type checker cannot see it. This is the exact regression worth a guard.
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { exports?: Record<string, { types?: string; default?: string }> };

    expect(manifest.exports?.['.']).toEqual({
      types: './dist/index.d.ts',
      default: './dist/index.js',
    });
  });

  it('resolves a lesson by the bare package name, so the name is the library not the sorter', () => {
    const result = resolve({ cueSheet: sheet([lockOffCue]), utterances: speech });
    if (!result.ok)
      throw new Error(`resolve refused the fixture: ${JSON.stringify(result.problems)}`);

    expect(result.timeline.entries).toHaveLength(1);
    // The word index points at 'sun', whose start is 300 ms. If `.` still exposed
    // only the sorter this would throw 'resolve is not a function' instead.
    expect(result.timeline.entries[0]?.atMs).toBe(300);
    expect(result.timeline.entries[0]?.cueId).toBe('c-lock-off');
  });

  it('selects entries due at an instant through the same bare name', () => {
    const result = resolve({ cueSheet: sheet([lockOffCue]), utterances: speech });
    if (!result.ok)
      throw new Error(`resolve refused the fixture: ${JSON.stringify(result.problems)}`);

    expect(entriesDueAt(result.timeline, 299)).toHaveLength(0);
    expect(entriesDueAt(result.timeline, 300).map((entry) => entry.cueId)).toEqual(['c-lock-off']);
  });

  it('sorts rather than mutating, so the sorter is reachable and pure from the entry point', () => {
    const entries = [
      {
        cueId: 'b',
        atMs: 800,
        primitive: 'camera.cut',
        params: { framing: 'wideSideProfile' },
        track: 'camera',
        durationMs: 0,
        approximate: false,
      },
      {
        cueId: 'a',
        atMs: 300,
        primitive: 'camera.cut',
        params: { framing: 'mediumFront' },
        track: 'camera',
        durationMs: 0,
        approximate: false,
      },
    ] as const;

    expect(sortTimeline(entries).map((entry) => entry.cueId)).toEqual(['a', 'b']);
    expect(entries.map((entry) => entry.cueId)).toEqual(['b', 'a']);
  });

  it('returns a named problem, not a throw, for an utterance with no measurement', () => {
    // Negative case: unmeasured speech is untrusted authoring data. The entry
    // point must route to the real resolver, which reports the refusal as data.
    const result = resolve({ cueSheet: sheet([lockOffCue]), utterances: {} });

    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.problems.map((problem) => problem.code)).toEqual([
      'TIMINGS_MISSING',
    ]);
    expect(result).not.toHaveProperty('timeline');
  });
});

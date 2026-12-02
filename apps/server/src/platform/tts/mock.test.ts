import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Cue, CueSheet } from '@sce/contracts';
import { resolve, type ResolveInput, type UtteranceMeasurement } from '@sce/timeline';
import { ProviderError } from '../llm/provider.js';
import { MockTtsProvider } from './mock.js';
import type { TtsProvider, TtsRequest, Utterance } from './provider.js';

const TEXT = 'the sun burns';

function request(text = TEXT): TtsRequest {
  return { utteranceId: 'u1', text, voiceId: 'voice-teacher' };
}

// One word-anchored cue on 'sun' (word index 1) and one explicit cue, so a
// single sheet exercises both the exact and the approximate placement path.
const pointCue: Cue = {
  id: 'c-point-sun',
  track: 'teacher',
  primitive: 'teacher.point',
  at: { utteranceId: 'u1', wordIndex: 1 },
  params: { hand: 'right', target: 'earth.patch' },
};

function sheet(cues: readonly Cue[]): CueSheet {
  return {
    schemaVersion: 1,
    sceneId: 'solar-system',
    utterances: [{ id: 'u1', text: TEXT, voiceId: 'voice-teacher' }],
    cues: [...cues],
  };
}

async function codeOfRefusal(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof ProviderError ? error.code : `not a ProviderError: ${String(error)}`;
  }
}

describe('Utterance shape', () => {
  it('is a ResolveInput measurement and carries no audio', () => {
    expectTypeOf<MockTtsProvider>().toMatchTypeOf<TtsProvider>();
    // The whole point of the shape: it feeds the resolver with no adapter.
    expectTypeOf<Utterance>().toMatchTypeOf<UtteranceMeasurement>();
    expectTypeOf<Utterance>().toMatchTypeOf<ResolveInput['utterances'][string]>();
    // P2 has nothing that plays audio, so the type must not offer a field for it —
    // asserted as the exact key set, so a nullable `audioRef?` cannot slip past a
    // single-name absence check.
    expectTypeOf<keyof Utterance>().toEqualTypeOf<
      'utteranceId' | 'startMs' | 'durationMs' | 'wordTimings'
    >();
  });
});

describe('MockTtsProvider withWordTimings', () => {
  it('returns one ascending timing per whitespace-separated word', async () => {
    const utterance = await new MockTtsProvider('withWordTimings').synthesise(request());

    expect(utterance.startMs).toBe(0);
    expect(utterance.durationMs).toBeGreaterThan(0);
    const timings = utterance.wordTimings;
    if (timings === null) throw new Error('withWordTimings returned no timings');
    expect(timings.map((timing) => timing.word)).toEqual(['the', 'sun', 'burns']);
    for (let index = 1; index < timings.length; index += 1) {
      const previous = timings[index - 1];
      const current = timings[index];
      if (previous === undefined || current === undefined) throw new Error('missing timing');
      expect(current.startMs).toBeGreaterThan(previous.startMs);
    }
    // The measured duration has to cover the last word, or the resolver truncates it.
    expect(utterance.durationMs).toBeGreaterThanOrEqual(timings.at(-1)?.endMs ?? 0);
  });

  it('feeds the resolver exactly, landing the cue on the word it names', async () => {
    const utterance = await new MockTtsProvider('withWordTimings').synthesise(request());
    const sungStartMs = utterance.wordTimings?.[1]?.startMs;

    const result = resolve({ cueSheet: sheet([pointCue]), utterances: { u1: utterance } });

    if (!result.ok) throw new Error(`resolve refused: ${JSON.stringify(result.problems)}`);
    const entry = result.timeline.entries[0];
    expect(entry?.cueId).toBe('c-point-sun');
    expect(entry?.atMs).toBe(sungStartMs);
    expect(entry?.approximate).toBe(false);
  });
});

describe('MockTtsProvider withoutWordTimings', () => {
  it('returns null timings with a measured duration', async () => {
    const utterance = await new MockTtsProvider('withoutWordTimings').synthesise(request());

    expect(utterance.wordTimings).toBeNull();
    expect(utterance.startMs).toBe(0);
    expect(utterance.durationMs).toBeGreaterThan(0);
  });

  it('feeds the resolver through the approximate path, marked as a guess', async () => {
    const utterance = await new MockTtsProvider('withoutWordTimings').synthesise(request());

    const result = resolve({ cueSheet: sheet([pointCue]), utterances: { u1: utterance } });

    if (!result.ok) throw new Error(`resolve refused: ${JSON.stringify(result.problems)}`);
    const entry = result.timeline.entries[0];
    expect(entry?.approximate).toBe(true);
    // Word 1 of 3, spread evenly across the measured duration (§10.3).
    expect(entry?.atMs).toBe(Math.round((1 / 3) * utterance.durationMs));
    expect(result.timeline.approximateCueIds).toEqual(['c-point-sun']);
  });

  it('still measures a positive duration when the text has no words', async () => {
    const utterance = await new MockTtsProvider('withoutWordTimings').synthesise(request('   '));

    expect(utterance.wordTimings).toBeNull();
    expect(utterance.durationMs).toBeGreaterThan(0);
  });
});

describe('MockTtsProvider abort', () => {
  it('rejects an already-aborted signal in both modes', async () => {
    const controller = new AbortController();
    controller.abort();

    for (const mode of ['withWordTimings', 'withoutWordTimings'] as const) {
      expect(
        await codeOfRefusal(new MockTtsProvider(mode).synthesise(request(), controller.signal)),
      ).toBe('PROVIDER_ABORTED');
    }
  });
});

import { ProviderError } from '../llm/provider.js';
import type { TtsProvider, TtsRequest, Utterance } from './provider.js';

/**
 * `withWordTimings` stands in for an engine that returns per-word boundaries;
 * `withoutWordTimings` for the free engines that do not, which is why the
 * resolver's proportional fallback exists (`OPEN-1`). Both modes exist so the
 * exact and the approximate resolver paths are exercised without a provider.
 */
export type TtsMockMode = 'withWordTimings' | 'withoutWordTimings';

/**
 * 250 ms per word: a plausible normal pace, and a fixed number so a test can
 * assert exact milliseconds. It is deliberately not read from a style or a
 * config — the mock measures, it does not model speech.
 */
const MS_PER_WORD = 250;

/**
 * The deterministic stand-in for a speech engine. It measures a duration from
 * the text and, in one mode, invents evenly spaced word boundaries. It returns
 * no audio: audio arrives with the player in P3.
 */
export class MockTtsProvider implements TtsProvider {
  constructor(private readonly mode: TtsMockMode) {}

  async synthesise(request: TtsRequest, signal?: AbortSignal): Promise<Utterance> {
    if (signal?.aborted === true) {
      throw new ProviderError(
        'PROVIDER_ABORTED',
        `speech synthesis for utterance '${request.utteranceId}' was aborted`,
      );
    }

    const words = request.text.split(/\s+/).filter((word) => word.length > 0);
    // At least one word's worth of time: a spoken utterance is never zero-length,
    // and the resolver refuses nothing more quietly than a silent zero.
    const durationMs = Math.max(1, words.length) * MS_PER_WORD;

    const wordTimings =
      this.mode === 'withWordTimings'
        ? words.map((word, index) => ({
            word,
            startMs: index * MS_PER_WORD,
            endMs: (index + 1) * MS_PER_WORD,
          }))
        : null;

    return { utteranceId: request.utteranceId, startMs: 0, durationMs, wordTimings };
  }
}

import type { WordTiming } from '@sce/contracts';

/**
 * The speech-synthesis port (docs/TECHNICAL_DESIGN.md §5). It returns timings,
 * not audio: P2 has nothing that plays a recording, and `Utterance` is what the
 * timeline resolver consumes.
 */
export interface TtsRequest {
  readonly utteranceId: string;
  readonly text: string;
  readonly voiceId: string;
  readonly style?: { pace: 'slow' | 'normal'; emphasis?: string[] };
}

/**
 * One utterance's measured speech. `wordTimings` is `null` when the engine
 * returned no per-word boundaries — the type forces the resolver's fallback to
 * be an explicit decision rather than a silent zero.
 *
 * `startMs` is where this utterance begins in the lesson, and it is present
 * because `ResolveInput.utterances` values are `UtteranceMeasurement`, which has
 * it (docs/ROADMAP.md `P2-utterance`, recorded correction 2026-12-02). No audio
 * field exists in P2: audio arrives with the player in P3, and a nullable
 * placeholder would be a field every later phase has to work around.
 */
export interface Utterance {
  readonly utteranceId: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly wordTimings: WordTiming[] | null;
}

export interface TtsProvider {
  synthesise(request: TtsRequest, signal?: AbortSignal): Promise<Utterance>;
}

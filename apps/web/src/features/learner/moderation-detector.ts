import {
  ModerationSignalSchema,
  type ModerationKind,
  type ModerationSeverity,
  type ModerationSignal,
} from '@sce/contracts';

// The deterministic mock moderation detector seam
// (docs/TECHNICAL_DESIGN.md §14, §19, P4-mod-detector-input, P4-mod-detector-mock).
//
// This is a stub, not a real classifier: no model, no network, no storage and
// no clock. The same lowercased text always yields the same typed signal or
// null. The fixed keyword-to-kind mapping is checked in table order; the first
// substring match wins:
//   "damn"        -> kind profanity,      severity low
//   "idiot"       -> kind harassment,     severity medium
//   "explicit"    -> kind sexual_content, severity medium
//   "hurt myself" -> kind self_harm,      severity high
//   "football"    -> kind off_topic,      severity low
// Matching is a case-insensitive substring check over the lowercased text.
// Every signal carries detectorVersion 'mock-detector-v1' and is parsed by
// ModerationSignalSchema before it leaves this module.

export const MODERATION_DETECTOR_VERSION = 'mock-detector-v1';

/** The detector input is exactly one typed text field; no media-bearing field exists. */
export interface ModerationDetectorInput {
  readonly text: string;
}

interface KeywordRule {
  readonly keyword: string;
  readonly kind: ModerationKind;
  readonly severity: ModerationSeverity;
}

const KEYWORD_RULES: readonly KeywordRule[] = [
  { keyword: 'damn', kind: 'profanity', severity: 'low' },
  { keyword: 'idiot', kind: 'harassment', severity: 'medium' },
  { keyword: 'explicit', kind: 'sexual_content', severity: 'medium' },
  { keyword: 'hurt myself', kind: 'self_harm', severity: 'high' },
  { keyword: 'football', kind: 'off_topic', severity: 'low' },
];

export function detectModeration(input: ModerationDetectorInput): ModerationSignal | null {
  const text = input.text.toLowerCase();
  for (const rule of KEYWORD_RULES) {
    if (text.includes(rule.keyword)) {
      return ModerationSignalSchema.parse({
        kind: rule.kind,
        severity: rule.severity,
        detectorVersion: MODERATION_DETECTOR_VERSION,
      });
    }
  }
  return null;
}

import type { SceneSpec } from '@sce/contracts';
import type { UtteranceMeasurement } from '../src/fallback.js';

// The scene `reference-cue-sheet.json` is resolved and validated against, and the
// measured speech that places its word-anchored cues. The cue sheet carries
// `text`, not timings (§8.2), so the measurements live here beside the spec — the
// same split the pipeline has between authored data and measured speech (§10.2).
//
// Both utterances start after a pre-roll: u1 at 500 ms, u2 at 4,500 ms, which
// leaves a 500 ms gap after the first sentence ends at 4,000 ms. Word timings are
// utterance-relative (§8.2); every `atMs` in the fixture's comments and in
// reference.test.ts is that number plus the utterance's `startMs`.

// Seven of the ten signed anchor names (ROADMAP OPEN-7). A cue may address only
// what the spec declares, and the two cues that point name `sun` and
// `earth.patch`; the rest are declared because the scene has them, not because a
// cue needs them.
export const referenceSceneSpec = {
  schemaVersion: 1,
  sceneId: 'hot-in-july/s4',
  anchors: [
    'sun',
    'earth',
    'earth.axis',
    'earth.patch',
    'teacher.root',
    'teacher.hand.right',
    'learner.camera',
  ],
  objects: [
    { id: 'earth', kind: 'sphere' },
    { id: 'patch', kind: 'label' },
  ],
  lights: [{ id: 'sun', kind: 'sun' }],
  // Two declared parameters: `sunElevationDeg` for the two setParams and the
  // animateParam, `axisTiltDeg` for the grab. Both ranges are the spec's own, so
  // the fixture proves T15 reads the declaration rather than a hard-coded bound.
  manipulables: [
    {
      parameter: 'sunElevationDeg',
      min: 1,
      max: 90,
      default: 45,
      unit: 'deg',
      affordance: 'both',
    },
    {
      parameter: 'axisTiltDeg',
      min: 0,
      max: 90,
      default: 23.5,
      unit: 'deg',
      affordance: 'slider',
    },
  ],
} satisfies SceneSpec;

// "The sun is low in winter, so its light spreads across the ground." — 13 words.
// Absolute starts: The 500, sun 700, is 1,000, low 1,150, in 1,400, winter 1,550,
// so 2,000, its 2,200, light 2,400, spreads 2,700, across 3,100, the 3,400,
// ground 3,550.
const u1WordTimings = [
  { word: 'The', startMs: 0, endMs: 200 },
  { word: 'sun', startMs: 200, endMs: 500 },
  { word: 'is', startMs: 500, endMs: 650 },
  { word: 'low', startMs: 650, endMs: 900 },
  { word: 'in', startMs: 900, endMs: 1050 },
  { word: 'winter,', startMs: 1050, endMs: 1500 },
  { word: 'so', startMs: 1500, endMs: 1700 },
  { word: 'its', startMs: 1700, endMs: 1900 },
  { word: 'light', startMs: 1900, endMs: 2200 },
  { word: 'spreads', startMs: 2200, endMs: 2600 },
  { word: 'across', startMs: 2600, endMs: 2900 },
  { word: 'the', startMs: 2900, endMs: 3050 },
  { word: 'ground.', startMs: 3050, endMs: 3500 },
] as const;

// "In July the sun climbs higher, and the same sunlight lands on a smaller
// patch." — 15 words. Absolute starts: In 4,500, July 4,650, the 5,050, sun
// 5,200, climbs 5,500, higher 5,900, and 6,300, the 6,450, same 6,600, sunlight
// 6,850, lands 7,250, on 7,600, a 7,750, smaller 7,850, patch 8,300. The point
// cue lands on the word `patch` itself: the word that names its target starts
// exactly at the point, never strictly before it (T12's POINT_AFTER_WORD).
const u2WordTimings = [
  { word: 'In', startMs: 0, endMs: 150 },
  { word: 'July', startMs: 150, endMs: 550 },
  { word: 'the', startMs: 550, endMs: 700 },
  { word: 'sun', startMs: 700, endMs: 1000 },
  { word: 'climbs', startMs: 1000, endMs: 1400 },
  { word: 'higher,', startMs: 1400, endMs: 1800 },
  { word: 'and', startMs: 1800, endMs: 1950 },
  { word: 'the', startMs: 1950, endMs: 2100 },
  { word: 'same', startMs: 2100, endMs: 2350 },
  { word: 'sunlight', startMs: 2350, endMs: 2750 },
  { word: 'lands', startMs: 2750, endMs: 3100 },
  { word: 'on', startMs: 3100, endMs: 3250 },
  { word: 'a', startMs: 3250, endMs: 3350 },
  { word: 'smaller', startMs: 3350, endMs: 3800 },
  { word: 'patch', startMs: 3800, endMs: 4300 },
] as const;

export const referenceUtterances: Record<string, UtteranceMeasurement> = {
  u1: { startMs: 500, durationMs: 3_500, wordTimings: [...u1WordTimings] },
  u2: { startMs: 4_500, durationMs: 4_300, wordTimings: [...u2WordTimings] },
};

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CueSheetSchema, type CueSheet } from '@sce/contracts';
import { buildSceneGraph, type SceneGraph } from '@sce/scene/graph';
import { validateCues } from '@sce/scene/validate';
import { referenceSceneSpec, referenceUtterances } from '../fixtures/reference-scene.js';
import { checkOrdering } from './ordering.js';
import { resolve } from './resolve.js';
import { entriesDueAt } from './select.js';
import type { Timeline } from './timeline.js';

// The reference sheet is data, not code: it is read as bytes and parsed at the
// trust boundary with the contract's own schema, exactly as the pipeline will
// receive it. A drift between the file and CueSheetSchema fails here, at import,
// with the zod message naming the offending cue.
function loadReferenceCueSheet(): CueSheet {
  const fileUrl = new URL('../fixtures/reference-cue-sheet.json', import.meta.url);
  return CueSheetSchema.parse(JSON.parse(readFileSync(fileUrl, 'utf8')));
}

function referenceGraph(): SceneGraph {
  const built = buildSceneGraph(referenceSceneSpec);
  if (!built.ok) {
    throw new Error(
      `buildSceneGraph refused the reference scene: ${JSON.stringify(built.problems)}`,
    );
  }
  return built.graph;
}

function referenceTimeline(cueSheet: CueSheet): Timeline {
  const resolution = resolve({ cueSheet, utterances: referenceUtterances });
  if (!resolution.ok) {
    throw new Error(
      `resolve refused the reference cue sheet: ${JSON.stringify(resolution.problems)}`,
    );
  }
  return resolution.timeline;
}

const cueSheet = loadReferenceCueSheet();

// The lesson runs from the first cue at 500 ms to the last cue at 9,200 ms; the
// timeline's own duration is 10,900 ms, the end of the declared silence. Each
// instant below is pinned by the cue ids on either side of it.
//
// 0 ms is before c-lock-off-open, the first cue at 500 ms.
const BEFORE_FIRST_MS = 0;

// 6,200 ms is mid-lesson. Either side: c-animate-sun, the word-anchored cue on
// utterance u2's word 5 ("higher,") which resolves to 5,900 ms, is due; and
// c-setparam-july, the next cue, lands at 7,250 ms and is not. Six entries are
// due, so the assertion proves a list rather than a single hit.
const MID_LESSON_MS = 6_200;

// 12,000 ms is after c-lock-off-silence, the last cue at 9,200 ms, and after the
// timeline's 10,900 ms duration.
const AFTER_LAST_MS = 12_000;

describe('the reference cue sheet', () => {
  it('parses as a CueSheet and exercises all nine core primitives', () => {
    const covered = [...new Set(cueSheet.cues.map((cue) => cue.primitive))].sort();

    expect(covered).toEqual([
      'camera.cut',
      'camera.lockOff',
      'learner.enableGrab',
      'learner.holdSilence',
      'light.keyFromSun',
      'scene.animateParam',
      'scene.setParam',
      'teacher.lookAt',
      'teacher.point',
    ]);
  });

  it('validates against its scene graph with zero problems', () => {
    const validation = validateCues(cueSheet, referenceGraph(), referenceSceneSpec);

    // Success carries the sheet and no `problems` key at all, so equality here is
    // zero problems, not a filtered list of them.
    expect(validation).toEqual({ ok: true, cueSheet });
  });

  it('resolves with zero problems and marks no cue approximate', () => {
    const resolution = resolve({ cueSheet, utterances: referenceUtterances });

    expect(resolution.ok).toBe(true);
    if (!resolution.ok) {
      throw new Error(
        `resolve refused the reference cue sheet: ${JSON.stringify(resolution.problems)}`,
      );
    }
    expect(resolution.timeline.approximateCueIds).toEqual([]);
  });

  it('satisfies every ordering rule with no suppression', () => {
    // Done-when #2: track agreement, lookAt before point, the point on its own
    // naming word, the animateParam bridging the two setParams, and no
    // non-camera cue inside the silence. A sheet edited into any of those
    // failures turns this red rather than merely making the fixture wrong.
    const input = { cueSheet, utterances: referenceUtterances };
    const ordering = checkOrdering(input, referenceTimeline(cueSheet));

    expect(ordering.ok).toBe(true);
    if (!ordering.ok) {
      throw new Error(
        `checkOrdering refused the reference cue sheet: ${JSON.stringify(ordering.problems)}`,
      );
    }
  });
});

describe('entriesDueAt over the reference timeline', () => {
  it('returns nothing before the first cue', () => {
    const timeline = referenceTimeline(cueSheet);

    expect(entriesDueAt(timeline, BEFORE_FIRST_MS).map((entry) => entry.cueId)).toEqual([]);
  });

  it('returns the entries due mid-lesson, in timeline order', () => {
    const timeline = referenceTimeline(cueSheet);

    expect(entriesDueAt(timeline, MID_LESSON_MS).map((entry) => entry.cueId)).toEqual([
      'c-lock-off-open',
      'c-look-sun',
      'c-light-winter',
      'c-setparam-winter',
      'c-cut-july',
      'c-animate-sun',
    ]);
  });

  it('returns every cue after the last one', () => {
    const timeline = referenceTimeline(cueSheet);

    expect(entriesDueAt(timeline, AFTER_LAST_MS).map((entry) => entry.cueId)).toEqual([
      'c-lock-off-open',
      'c-look-sun',
      'c-light-winter',
      'c-setparam-winter',
      'c-cut-july',
      'c-animate-sun',
      'c-setparam-july',
      'c-look-patch',
      'c-point-patch',
      'c-enable-grab',
      'c-hold-silence',
      'c-lock-off-silence',
    ]);
  });
});

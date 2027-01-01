import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import type { CueSheet, SceneSpec } from '@sce/contracts';
import { resolve } from '@sce/timeline';

import { MockLlmProvider } from '../../platform/llm/mock.js';
import { MockTtsProvider } from '../../platform/tts/mock.js';
import * as directorModule from './direct.js';
import {
  DirectorRefusal,
  runDirector,
  type DirectorDeps,
  type DirectorLlm,
  type DirectorTts,
} from './direct.js';

// No database and no clock: the director returns the sheet and the measurement,
// so T25 can persist them. Nothing here touches Postgres.

const MODEL = 'mock-direct-model-v1';
const PROMPT_VERSION = 'direct-v1';
const PROVIDER = 'mock';
const VOICE_ID = 'teacher.maya';

const SCENE: SceneSpec = {
  schemaVersion: 1,
  sceneId: 'seasons/s4',
  anchors: ['earth', 'earth.axis', 'earth.patch', 'teacher.hand.right'],
  objects: [
    { id: 'earth-sphere', kind: 'sphere' },
    { id: 'axis-line', kind: 'line' },
  ],
  lights: [{ id: 'sun', kind: 'sun' }],
  manipulables: [
    { parameter: 'axisTiltDeg', min: 0, max: 90, default: 23.5, unit: 'deg', affordance: 'slider' },
  ],
};

// Ten words, so the mock measures 10 × 250 ms and the last valid index is 9.
const NARRATION = 'Earth leans about twenty-three degrees, and that lean never changes.';
const WORD_COUNT = 10;
const UTTERANCE_ID = `${SCENE.sceneId}:u1`;

/**
 * The model's answer. Its own sceneId and utterance are deliberately wrong: the
 * director pins the scene and replaces the utterance list, so a test that only
 * re-read the fixture's ids would pass without that work.
 */
const SHEET_WITH_TIMINGS = {
  schemaVersion: 1,
  sceneId: 'a-different-scene',
  utterances: [{ id: 'u4', text: 'the model invented this line', voiceId: 'model.voice' }],
  cues: [
    {
      id: 'c4.1',
      track: 'teacher',
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      at: { utteranceId: UTTERANCE_ID, wordIndex: 2 },
    },
    {
      id: 'c4.2',
      track: 'camera',
      primitive: 'camera.lockOff',
      params: { framing: 'wideSideProfile' },
      at: { utteranceId: UTTERANCE_ID, wordIndex: 0 },
      motivation: 'hold the frame so the two patches can be compared',
    },
  ],
};

/** No word timings, so the model has no word to name and authors offsets only. */
const SHEET_WITHOUT_TIMINGS = {
  schemaVersion: 1,
  sceneId: 'a-different-scene',
  utterances: [{ id: 'u1', text: 'the model invented this line', voiceId: 'model.voice' }],
  cues: [
    {
      id: 'c5.1',
      track: 'camera',
      primitive: 'camera.cut',
      params: { framing: 'wideSideProfile' },
      at: { offsetMs: 0 },
      motivation: 'open on the wide shot',
    },
    {
      id: 'c5.2',
      track: 'learner',
      primitive: 'learner.holdSilence',
      params: { ms: 2000 },
      at: { offsetMs: 3000 },
    },
  ],
};

/** A schema-valid sheet the validator refused: a point with no preceding lookAt. */
const REFUSED_SHEET: CueSheet = {
  schemaVersion: 1,
  sceneId: SCENE.sceneId,
  utterances: [{ id: UTTERANCE_ID, text: NARRATION, voiceId: VOICE_ID }],
  cues: [
    {
      id: 'c-point',
      track: 'teacher',
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      at: { utteranceId: UTTERANCE_ID, wordIndex: 2 },
    },
  ],
};

const REPAIR_PROBLEMS = [
  {
    cueId: 'c-point',
    rule: 'look at the target before pointing at it',
    message:
      "cue c-point points at 'earth.patch' at 500ms with no teacher.lookAt on 'earth.patch' at or before that instant",
  },
  {
    cueId: 'c-track',
    rule: 'cue track matches its primitive track',
    message: "cue c-track declares track 'audio', but 'teacher.point' is on the 'teacher' track",
  },
];

/**
 * Today's prompt, character for character, with no repair context: a repair
 * hook must append and never rewrite the base request (the absent case must
 * stay byte-identical).
 */
const BASE_REQUEST =
  'Direct the cue sheet for scene "seasons/s4". Its narration is "Earth leans about twenty-three degrees, and that lean never changes.", spoken as one utterance with id "seasons/s4:u1". The engine returned 10 word timings for it, so anchor cues to its words with wordIndex from 0 to 9.\n' +
  'Cue-sheet ordering rules, every one of them enforced across the sheet:\n' +
  'Every teacher.point on a target needs a teacher.lookAt on the same target at or before that instant; a teacher.lookAt at the same instant as the teacher.point satisfies it.\n' +
  'A teacher.point must not come after the word that names its target.\n' +
  'No second scene.setParam on a parameter without an intervening scene.animateParam on that same parameter.\n' +
  'No non-camera cue inside a learner.holdSilence window other than the hold itself.\n' +
  "Each cue's track must match its primitive's track.\n" +
  'Declared scene anchors: earth, earth.axis, earth.patch, teacher.hand.right.\n' +
  'Declared scene objects: earth-sphere (sphere), axis-line (line).\n' +
  "Every teacher.lookAt and teacher.point cue's target must name one of the declared scene anchors.\n" +
  "Every learner.enableGrab cue's objectId must name one of the declared scene objects, and its parameter must name one of the declared manipulables.\n" +
  'Cue-schema rules, every one of them enforced:\n' +
  "A cue's primitive must be one of the nine closed registry ids: camera.lockOff, camera.cut, teacher.lookAt, teacher.point, scene.setParam, scene.animateParam, light.keyFromSun, learner.holdSilence, learner.enableGrab; its params must match that primitive exactly.\n" +
  "Every scene.setParam and scene.animateParam cue's parameter must name one of the declared manipulables.\n" +
  'Every scene.setParam value and every scene.animateParam from and to must lie within the declared [min, max] of its manipulable.\n' +
  'A camera cue must declare a non-empty motivation.\n' +
  'A camera cue framing must be one of wideSideProfile, mediumFront, closeUpFace, wideHighAngle, overShoulderBoard.\n' +
  "A light.keyFromSun cue's sunElevationDeg must be between 1 and 90 inclusive.\n" +
  "A learner.holdSilence cue's ms must be an integer between 500 and 4000 inclusive.\n" +
  "Every word-anchored cue's at.utteranceId must be the one utterance id this scene's narration is spoken as.\n" +
  'Manipulable bounds: axisTiltDeg min=0 max=90 default=23.5 unit=deg.';

interface TtsCall {
  readonly utteranceId: string;
  readonly text: string;
  readonly voiceId: string;
}

/** A counting wrapper around the T18 mock: "called exactly once" short-circuits without it. */
function countingTts(mode: 'withWordTimings' | 'withoutWordTimings'): {
  tts: DirectorTts;
  calls: TtsCall[];
} {
  const inner = new MockTtsProvider(mode);
  const calls: TtsCall[] = [];
  const tts: DirectorTts = {
    async synthesise(request) {
      calls.push({
        utteranceId: request.utteranceId,
        text: request.text,
        voiceId: request.voiceId,
      });
      return inner.synthesise(request);
    },
  };
  return { tts, calls };
}

function depsFor(parts: { llm: DirectorLlm; tts: DirectorTts }): DirectorDeps {
  return {
    llm: parts.llm,
    tts: parts.tts,
    provider: PROVIDER,
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    voiceId: VOICE_ID,
  };
}

function llmFor(fixture: unknown): MockLlmProvider {
  return new MockLlmProvider({ direct: { fixture, schemaName: 'CueSheetSchema' } });
}

describe('runDirector', () => {
  it("carries the provider usage's estimatedCost into provenance", async () => {
    const { tts } = countingTts('withWordTimings');
    const llm: DirectorLlm = {
      async complete(_request, schema) {
        return {
          value: schema.parse(SHEET_WITH_TIMINGS),
          usage: { inputTokens: 40, outputTokens: 10, estimatedCost: '0.000060' },
        };
      },
    };

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm, tts }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a cue sheet');
    expect(result.provenance.estimatedCost).toBe('0.000060');
  });

  it('states the five ordering rules, the declared anchors and the manipulable bounds in the request', async () => {
    const { tts } = countingTts('withWordTimings');
    const inner = llmFor(SHEET_WITH_TIMINGS);
    const requests: string[] = [];
    const recordingDirectorLlm: DirectorLlm = {
      async complete(request, schema) {
        requests.push(request.user);
        return inner.complete(request, schema);
      },
    };

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm: recordingDirectorLlm, tts }),
    );

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    const user = requests[0] ?? '';

    // Each sentence is stated verbatim in the prompt: a rule dropped from the
    // module-level constant fails here, not silently at validation time.
    const orderingRules = [
      'Every teacher.point on a target needs a teacher.lookAt on the same target at or before that instant; a teacher.lookAt at the same instant as the teacher.point satisfies it.',
      'A teacher.point must not come after the word that names its target.',
      'No second scene.setParam on a parameter without an intervening scene.animateParam on that same parameter.',
      'No non-camera cue inside a learner.holdSilence window other than the hold itself.',
      "Each cue's track must match its primitive's track.",
    ];
    for (const rule of orderingRules) {
      expect(user, rule).toContain(rule);
    }

    // The model must choose from what the scene actually offers.
    expect(user).toContain(
      'Declared scene anchors: earth, earth.axis, earth.patch, teacher.hand.right',
    );
    expect(user).toContain('Manipulable bounds: axisTiltDeg min=0 max=90 default=23.5 unit=deg');
  });

  it('states the declared scene objects and the learner.enableGrab membership rule, and says none declared when empty', async () => {
    const grabRule =
      "Every learner.enableGrab cue's objectId must name one of the declared scene objects, and its parameter must name one of the declared manipulables.";

    const withObjects: string[] = [];
    {
      const { tts } = countingTts('withWordTimings');
      const inner = llmFor(SHEET_WITH_TIMINGS);
      const llm: DirectorLlm = {
        async complete(request, schema) {
          withObjects.push(request.user);
          return inner.complete(request, schema);
        },
      };
      const result = await runDirector(
        { sceneSpec: SCENE, narrationText: NARRATION },
        depsFor({ llm, tts }),
      );
      expect(result.ok).toBe(true);
    }
    expect(withObjects).toHaveLength(1);
    const user = withObjects[0] ?? '';
    // Id and kind for each declared object: a grab naming an undeclared object
    // (smoke cycle 1 named 'sun', a light) must be ruled out at prompt time.
    expect(user).toContain('Declared scene objects: earth-sphere (sphere), axis-line (line).');
    expect(user).toContain(grabRule);

    const emptyObjects: string[] = [];
    {
      const { tts } = countingTts('withWordTimings');
      const inner = llmFor(SHEET_WITH_TIMINGS);
      const llm: DirectorLlm = {
        async complete(request, schema) {
          emptyObjects.push(request.user);
          return inner.complete(request, schema);
        },
      };
      const result = await runDirector(
        { sceneSpec: { ...SCENE, objects: [] }, narrationText: NARRATION },
        depsFor({ llm, tts }),
      );
      expect(result.ok).toBe(true);
    }
    expect(emptyObjects).toHaveLength(1);
    const emptyUser = emptyObjects[0] ?? '';
    expect(emptyUser).toContain('Declared scene objects: none declared.');
    expect(emptyUser).toContain(grabRule);
  });

  it('states the anchor membership rule and the learner.enableGrab rule beside the declared anchors', async () => {
    const { tts } = countingTts('withWordTimings');
    const inner = llmFor(SHEET_WITH_TIMINGS);
    const requests: string[] = [];
    const recordingDirectorLlm: DirectorLlm = {
      async complete(request, schema) {
        requests.push(request.user);
        return inner.complete(request, schema);
      },
    };

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm: recordingDirectorLlm, tts }),
    );

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    const user = requests[0] ?? '';

    // Smoke cycle 2 pointed at 'sky-backdrop-still', which the scene graph never
    // declares: the membership rule must be stated so the model picks from the list.
    expect(user).toContain(
      "Every teacher.lookAt and teacher.point cue's target must name one of the declared scene anchors.",
    );
    expect(user).toContain(
      "Every learner.enableGrab cue's objectId must name one of the declared scene objects, and its parameter must name one of the declared manipulables.",
    );
    expect(user).toContain(
      'Declared scene anchors: earth, earth.axis, earth.patch, teacher.hand.right.',
    );
  });

  it('states the cue-schema rules: closed primitives, declared parameters, in-range values, framing, motivation, keyFromSun and holdSilence bounds', async () => {
    const { tts } = countingTts('withWordTimings');
    const inner = llmFor(SHEET_WITH_TIMINGS);
    const requests: string[] = [];
    const recordingDirectorLlm: DirectorLlm = {
      async complete(request, schema) {
        requests.push(request.user);
        return inner.complete(request, schema);
      },
    };

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm: recordingDirectorLlm, tts }),
    );

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    const user = requests[0] ?? '';

    const schemaRules = [
      "A cue's primitive must be one of the nine closed registry ids: camera.lockOff, camera.cut, teacher.lookAt, teacher.point, scene.setParam, scene.animateParam, light.keyFromSun, learner.holdSilence, learner.enableGrab; its params must match that primitive exactly.",
      "Every scene.setParam and scene.animateParam cue's parameter must name one of the declared manipulables.",
      'Every scene.setParam value and every scene.animateParam from and to must lie within the declared [min, max] of its manipulable.',
      'A camera cue must declare a non-empty motivation.',
      'A camera cue framing must be one of wideSideProfile, mediumFront, closeUpFace, wideHighAngle, overShoulderBoard.',
      "A light.keyFromSun cue's sunElevationDeg must be between 1 and 90 inclusive.",
      "A learner.holdSilence cue's ms must be an integer between 500 and 4000 inclusive.",
      "Every word-anchored cue's at.utteranceId must be the one utterance id this scene's narration is spoken as.",
    ];
    for (const rule of schemaRules) {
      expect(user, rule).toContain(rule);
    }
  });

  it('keeps the request text byte-identical when no repair context is present', async () => {
    const { tts } = countingTts('withWordTimings');
    const inner = llmFor(SHEET_WITH_TIMINGS);
    const requests: string[] = [];
    const recordingDirectorLlm: DirectorLlm = {
      async complete(request, schema) {
        requests.push(request.user);
        return inner.complete(request, schema);
      },
    };

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm: recordingDirectorLlm, tts }),
    );

    expect(result.ok).toBe(true);
    expect(requests).toHaveLength(1);
    // No repair context adds nothing and rewrites nothing: this is today's
    // request, character for character.
    expect(requests[0]).toBe(BASE_REQUEST);
  });

  it('carries the refused cue sheet and every validator problem verbatim and asks for a complete corrected cue sheet', async () => {
    const { tts } = countingTts('withWordTimings');
    const inner = llmFor(SHEET_WITH_TIMINGS);
    const requests: string[] = [];
    const recordingDirectorLlm: DirectorLlm = {
      async complete(request, schema) {
        requests.push(request.user);
        return inner.complete(request, schema);
      },
    };

    const result = await runDirector(
      {
        sceneSpec: SCENE,
        narrationText: NARRATION,
        repair: { refusedCueSheet: REFUSED_SHEET, problems: REPAIR_PROBLEMS },
      },
      depsFor({ llm: recordingDirectorLlm, tts }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a cue sheet');
    expect(requests).toHaveLength(1);
    const user = requests[0] ?? '';

    // The original request is still the whole scene request; the feedback is appended.
    expect(user).toContain('Direct the cue sheet for scene "seasons/s4".');
    // The refused sheet travels back unchanged, as the JSON the model emitted.
    expect(user).toContain(JSON.stringify(REFUSED_SHEET));
    // Every problem's three fields appear verbatim, not summarised.
    for (const problem of REPAIR_PROBLEMS) {
      expect(user).toContain(problem.cueId);
      expect(user).toContain(problem.rule);
      expect(user).toContain(problem.message);
    }
    expect(user).toContain('complete corrected cue sheet');
    // One director invocation is still one model call: units stays 1 per call.
    expect(result.provenance.units).toBe(1);
  });

  it('refuses with NARRATION_MISSING even when a repair context is present, before calling either provider', async () => {
    const { tts, calls } = countingTts('withWordTimings');
    const llm = llmFor(SHEET_WITH_TIMINGS);

    const result = await runDirector(
      {
        sceneSpec: SCENE,
        repair: { refusedCueSheet: REFUSED_SHEET, problems: REPAIR_PROBLEMS },
      },
      depsFor({ llm, tts }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal.code).toBe('NARRATION_MISSING');
    expect(calls).toHaveLength(0);
    expect(llm.callCount).toBe(0);
  });

  it('refuses a scene with no narration, before calling either provider', async () => {
    // Absent, empty, and whitespace-only: all three are "there is nothing to say",
    // which is a refusal rather than a zero-length utterance.
    const inputs = [
      { sceneSpec: SCENE },
      { sceneSpec: SCENE, narrationText: '' },
      { sceneSpec: SCENE, narrationText: '   ' },
    ];

    for (const input of inputs) {
      const { tts, calls } = countingTts('withWordTimings');
      const llm = llmFor(SHEET_WITH_TIMINGS);

      const result = await runDirector(input, depsFor({ llm, tts }));

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.refusal).toBeInstanceOf(DirectorRefusal);
      expect(result.refusal.code).toBe('NARRATION_MISSING');
      expect(result.refusal.sceneId).toBe(SCENE.sceneId);
      // Neither port ran: a synthesised empty utterance would cost money and
      // produce a sheet the resolver cannot place.
      expect(calls).toHaveLength(0);
      expect(llm.callCount).toBe(0);
    }
  });

  it('speaks the narration once, pins one utterance, and keeps the word-anchored cues', async () => {
    const { tts, calls } = countingTts('withWordTimings');
    const llm = llmFor(SHEET_WITH_TIMINGS);

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm, tts }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a cue sheet');

    // One scene, one utterance, one synthesis call.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      utteranceId: UTTERANCE_ID,
      text: NARRATION,
      voiceId: VOICE_ID,
    });
    expect(llm.callCount).toBe(1);
    expect(llm.calls.map((call) => call.kind)).toEqual(['direct']);
    expect(llm.calls[0]?.promptVersion).toBe(PROMPT_VERSION);
    // One model call per scene, so the sheet's provenance units is 1; the
    // builder writes that 1 on this scene's cue_sheet ledger row.
    expect(result.provenance).toEqual({
      provider: PROVIDER,
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: 1,
      estimatedCost: '0.000000',
    });

    // §8.2: the utterance is the director's, not the model's.
    expect(result.cueSheet.sceneId).toBe(SCENE.sceneId);
    expect(result.cueSheet.utterances).toEqual([
      { id: UTTERANCE_ID, text: NARRATION, voiceId: VOICE_ID },
    ]);
    expect(result.utterance.utteranceId).toBe(UTTERANCE_ID);
    expect(result.utterance.wordTimings).toHaveLength(WORD_COUNT);

    // The two atWord cues survive, so the check below is not vacuous.
    const atWordCueIds = result.cueSheet.cues
      .filter((cue) => 'utteranceId' in cue.at)
      .map((cue) => cue.id);
    expect(atWordCueIds).toEqual(['c4.1', 'c4.2']);

    const resolved = resolve({
      cueSheet: result.cueSheet,
      utterances: { [UTTERANCE_ID]: result.utterance },
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error('expected a timeline');
    // Exact, not approximate: 250 ms per word, so word 2 starts at 500.
    expect(resolved.timeline.entries).toEqual([
      {
        cueId: 'c4.2',
        atMs: 0,
        primitive: 'camera.lockOff',
        params: { framing: 'wideSideProfile' },
        track: 'camera',
        durationMs: 0,
        approximate: false,
      },
      {
        cueId: 'c4.1',
        atMs: 500,
        primitive: 'teacher.point',
        params: { hand: 'right', target: 'earth.patch' },
        track: 'teacher',
        durationMs: 0,
        approximate: false,
      },
    ]);
    expect(resolved.timeline.approximateCueIds).toEqual([]);
  });

  it('refuses a word index at the timing count, naming the cue, the index and the count', async () => {
    const { tts } = countingTts('withWordTimings');
    const llm = llmFor({
      ...SHEET_WITH_TIMINGS,
      cues: [
        {
          id: 'c6.1',
          track: 'teacher',
          primitive: 'teacher.lookAt',
          params: { target: 'earth.axis' },
          // Index 10 of a 10-word utterance: the first index that is not a word.
          at: { utteranceId: UTTERANCE_ID, wordIndex: WORD_COUNT },
        },
      ],
    });

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm, tts }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal.code).toBe('CUE_WORD_OUT_OF_RANGE');
    expect(result.refusal.cueId).toBe('c6.1');
    expect(result.refusal.wordIndex).toBe(WORD_COUNT);
    expect(result.refusal.wordCount).toBe(WORD_COUNT);
    expect(result.refusal.sceneId).toBe(SCENE.sceneId);
    expect(result.refusal.message).toContain('c6.1');
    expect(result.refusal.message).toContain(String(WORD_COUNT));
  });

  it('carries the measured estimatedCost on a refusal raised after the provider call, and none when nothing was spent', async () => {
    const wordOutOfRange: DirectorLlm = {
      async complete(_request, schema) {
        return {
          value: schema.parse({
            ...SHEET_WITH_TIMINGS,
            cues: [
              {
                id: 'c9.1',
                track: 'teacher',
                primitive: 'teacher.lookAt',
                params: { target: 'earth.axis' },
                at: { utteranceId: UTTERANCE_ID, wordIndex: WORD_COUNT },
              },
            ],
          }),
          usage: { inputTokens: 20, outputTokens: 10, estimatedCost: '0.000060' },
        };
      },
    };
    const { tts } = countingTts('withWordTimings');
    const outOfRange = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm: wordOutOfRange, tts }),
    );

    expect(outOfRange.ok).toBe(false);
    if (outOfRange.ok) throw new Error('expected a refusal');
    expect(outOfRange.refusal.code).toBe('CUE_WORD_OUT_OF_RANGE');
    // The provider call already spent tokens, so the refusal carries the cost
    // the builder must still bill on the scene's cue_sheet row.
    expect(outOfRange.refusal.estimatedCost).toBe('0.000060');

    // A schema mismatch whose adapter error measured usage carries it too.
    const mismatch: DirectorLlm = {
      async complete() {
        throw {
          code: 'PROVIDER_SCHEMA_MISMATCH',
          message: 'repair exhausted after 2 attempts',
          usage: { inputTokens: 30, outputTokens: 5, estimatedCost: '0.000070' },
        };
      },
    };
    const invalid = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm: mismatch, tts: countingTts('withWordTimings').tts }),
    );
    expect(invalid.ok).toBe(false);
    if (invalid.ok) throw new Error('expected a refusal');
    expect(invalid.refusal.code).toBe('CUE_SHEET_INVALID');
    expect(invalid.refusal.estimatedCost).toBe('0.000070');

    // Production repair exhaustion (repair.ts) throws a ProviderError with no
    // usage: there is nothing on the error to bill, so the refusal carries no
    // cost and the call stays unbilled under P6V-failed-billing.
    const exhausted: DirectorLlm = {
      async complete() {
        throw {
          code: 'PROVIDER_SCHEMA_MISMATCH',
          message: 'repair exhausted after 2 attempts: PROVIDER_SCHEMA_MISMATCH',
        };
      },
    };
    const unbilled = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm: exhausted, tts: countingTts('withWordTimings').tts }),
    );
    expect(unbilled.ok).toBe(false);
    if (unbilled.ok) throw new Error('expected a refusal');
    expect(unbilled.refusal.code).toBe('CUE_SHEET_INVALID');
    expect(unbilled.refusal.estimatedCost).toBeUndefined();

    // A refusal before any call spent nothing and carries no cost.
    const noNarration = await runDirector(
      { sceneSpec: SCENE },
      depsFor({ llm: wordOutOfRange, tts: countingTts('withWordTimings').tts }),
    );
    expect(noNarration.ok).toBe(false);
    if (noNarration.ok) throw new Error('expected a refusal');
    expect(noNarration.refusal.code).toBe('NARRATION_MISSING');
    expect(noNarration.refusal.estimatedCost).toBeUndefined();
  });

  it('refuses an atWord cue naming an utterance this director did not create', async () => {
    const { tts } = countingTts('withWordTimings');
    const llm = llmFor({
      ...SHEET_WITH_TIMINGS,
      cues: [
        {
          id: 'c7.1',
          track: 'teacher',
          primitive: 'teacher.lookAt',
          params: { target: 'earth.axis' },
          // The model invented a second utterance that no synthesis call produced.
          at: { utteranceId: 'seasons/s4:u9', wordIndex: 0 },
        },
      ],
    });

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm, tts }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal.code).toBe('CUE_WORD_OUT_OF_RANGE');
    expect(result.refusal.cueId).toBe('c7.1');
    expect(result.refusal.wordIndex).toBe(0);
    expect(result.refusal.wordCount).toBe(WORD_COUNT);
    expect(result.refusal.message).toContain('seasons/s4:u9');
  });

  it('emits no word-anchored cue without timings, and the offset cues resolve exactly', async () => {
    const { tts, calls } = countingTts('withoutWordTimings');
    const llm = llmFor(SHEET_WITHOUT_TIMINGS);

    const result = await runDirector(
      { sceneSpec: SCENE, narrationText: NARRATION },
      depsFor({ llm, tts }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a cue sheet');

    expect(calls).toHaveLength(1);
    expect(result.utterance.wordTimings).toBeNull();
    expect(result.utterance.durationMs).toBe(WORD_COUNT * 250);

    // No timings means no word to anchor to, so every cue is an offset cue.
    const atWordCues = result.cueSheet.cues.filter((cue) => 'utteranceId' in cue.at);
    expect(atWordCues).toEqual([]);

    const resolved = resolve({
      cueSheet: result.cueSheet,
      utterances: { [UTTERANCE_ID]: result.utterance },
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error('expected a timeline');
    expect(resolved.timeline.entries).toEqual([
      {
        cueId: 'c5.1',
        atMs: 0,
        primitive: 'camera.cut',
        params: { framing: 'wideSideProfile' },
        track: 'camera',
        durationMs: 0,
        approximate: false,
      },
      {
        cueId: 'c5.2',
        atMs: 3000,
        primitive: 'learner.holdSilence',
        params: { ms: 2000 },
        track: 'learner',
        durationMs: 2000,
        approximate: false,
      },
    ]);
    // The fallback is reachable only from an atWord cue, and the director emits
    // none without timings, so no cue can be approximate here. Offsets are exact.
    expect(resolved.timeline.approximateCueIds).toEqual([]);
  });

  it('refuses a cue sheet that fails CueSheetSchema as CUE_SHEET_INVALID, naming the scene', async () => {
    const invalidFixtures = {
      'an unknown primitive': {
        ...SHEET_WITH_TIMINGS,
        cues: [
          {
            id: 'c8.1',
            track: 'teacher',
            primitive: 'teacher.wave',
            params: {},
            at: { utteranceId: UTTERANCE_ID, wordIndex: 0 },
          },
        ],
      },
      'params that do not match the primitive': {
        ...SHEET_WITH_TIMINGS,
        cues: [
          {
            id: 'c8.2',
            track: 'teacher',
            primitive: 'teacher.point',
            params: { hand: 'right' },
            at: { utteranceId: UTTERANCE_ID, wordIndex: 0 },
          },
        ],
      },
    };

    for (const [label, fixture] of Object.entries(invalidFixtures)) {
      const { tts } = countingTts('withWordTimings');
      const llm = llmFor(fixture);

      const result = await runDirector(
        { sceneSpec: SCENE, narrationText: NARRATION },
        depsFor({ llm, tts }),
      );

      expect(result.ok, label).toBe(false);
      if (result.ok) throw new Error(`expected a refusal for ${label}`);
      expect(result.refusal).toBeInstanceOf(DirectorRefusal);
      expect(result.refusal.code, label).toBe('CUE_SHEET_INVALID');
      expect(result.refusal.sceneId, label).toBe(SCENE.sceneId);
      expect(result.refusal.message, label).toContain(SCENE.sceneId);
    }
  });

  it('imports no database, ledger, scene-graph or ordering module', () => {
    // Read as text: the no-db and no-scene-graph proofs are assertions about what
    // this module contains, not about what one call happens to do.
    const source = readFileSync(fileURLToPath(new URL('./direct.ts', import.meta.url)), 'utf8');
    const specifiers = [
      ...source.matchAll(/(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g),
    ].map((match) => match[1] ?? '');

    // A broken extractor would pass the filter below for the wrong reason.
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers).toContain('@sce/contracts');
    const forbidden = specifiers.filter((specifier) =>
      /(^|\/)db(\/|$)|drizzle|schema\.js|test-database|ledger|@sce\/scene|checkOrdering|resolveAnchor/.test(
        specifier,
      ),
    );
    expect(forbidden).toEqual([]);
  });

  it('exposes exactly the refusal type and the one entry point', () => {
    expect(Object.keys(directorModule).sort()).toEqual(['DirectorRefusal', 'runDirector']);
  });
});

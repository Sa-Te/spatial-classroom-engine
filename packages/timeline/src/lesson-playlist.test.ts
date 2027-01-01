import { describe, expect, expectTypeOf, it } from 'vitest';
import { LessonViewSchema, type LessonView } from '@sce/contracts';
import {
  LessonInstantError,
  LessonPlaylistError,
  buildLessonPlaylist,
  locateLessonInstant,
  type LessonInstantLocation,
  type LessonPlaylist,
  type LessonPlaylistScene,
} from './lesson-playlist.js';

// The stored lesson is untrusted API data, so every fixture below is parsed by
// the real contract rather than written as a lookalike type (T80, TECHNICAL_DESIGN
// §10.6, §14). The playlist is pure: no clock, no fetch, no DOM.

const LESSON_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const SESSION_ID = '1f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const READY_AT = '2027-01-01T00:00:00.000Z';

const PLAN = {
  schemaVersion: 1,
  id: 'plan-seasons',
  evidencePacketId: 'packet-seasons',
  topic: { id: 'topic-seasons', rawText: 'Why does Earth have seasons?' },
  audience: { ageBand: '16+', readingLevel: 'intro', priorKnowledge: 'none', pace: 'standard' },
  title: 'Why Earth has seasons',
  objective: 'The learner can say that Earth’s tilt changes the noon Sun.',
  estimatedMinutes: 6,
  arc: { setup: ['tilt'], confrontation: ['seasons'], resolution: ['evidence'] },
  scenes: [],
};

const SUN_WORDS = [
  { word: 'The', startMs: 0, endMs: 300 },
  { word: 'sun', startMs: 300, endMs: 800 },
  { word: 'burns', startMs: 800, endMs: 1_200 },
];

function sceneUuid(index: number): string {
  return `00000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`;
}

function sceneSpecOf(sceneId: string) {
  return {
    schemaVersion: 1,
    sceneId,
    anchors: ['earth.patch'],
    objects: [],
    lights: [],
    manipulables: [],
  };
}

function holdCue(sceneId: string, ms: number) {
  return {
    id: `c-hold-${sceneId}`,
    track: 'learner',
    primitive: 'learner.holdSilence',
    at: { offsetMs: 0 },
    params: { ms },
  };
}

/** A scene whose whole length is one declared silence of `ms` milliseconds. */
function silenceScene(index: number, sceneId: string, ms: number) {
  return {
    id: sceneUuid(index),
    index,
    idea: `Idea for ${sceneId}`,
    sceneSpec: sceneSpecOf(sceneId),
    cueSheet: {
      schemaVersion: 1,
      sceneId,
      utterances: [],
      cues: [holdCue(sceneId, ms)],
    },
    utterances: [],
  };
}

/**
 * Scene 0 is word-timed speech: one 1,200 ms utterance whose word 1 ('sun')
 * lands a teacher.lookAt at 300 ms. Scene 1 is a 2,000 ms declared silence.
 */
function twoSceneLesson(): LessonView {
  return LessonViewSchema.parse({
    id: LESSON_ID,
    sessionId: SESSION_ID,
    version: 1,
    readyAt: READY_AT,
    plan: PLAN,
    scenes: [
      {
        id: sceneUuid(0),
        index: 0,
        idea: 'The Sun lights the Earth',
        sceneSpec: sceneSpecOf('scene-sun'),
        cueSheet: {
          schemaVersion: 1,
          sceneId: 'scene-sun',
          utterances: [{ id: 'scene-sun:u1', text: 'The sun burns', voiceId: 'voice-teacher' }],
          cues: [
            {
              id: 'c-look-sun',
              track: 'teacher',
              primitive: 'teacher.lookAt',
              at: { utteranceId: 'scene-sun:u1', wordIndex: 1 },
              params: { target: 'sun' },
            },
          ],
        },
        utterances: [
          {
            utteranceId: 'scene-sun:u1',
            text: 'The sun burns',
            startMs: 0,
            durationMs: 1_200,
            wordTimings: SUN_WORDS,
          },
        ],
      },
      silenceScene(1, 'scene-earth', 2_000),
    ],
  });
}

// Seven scenes with distinct non-round durations: [1000, 1500, 700, 2000, 500, 1200, 800].
const SEVEN_DURATIONS_MS = [1_000, 1_500, 700, 2_000, 500, 1_200, 800] as const;

// Cumulative starts: [0, 1000, 2500, 3200, 5200, 5700, 6900]; total 7700.
const SEVEN_STARTS_MS = [0, 1_000, 2_500, 3_200, 5_200, 5_700, 6_900] as const;
const SEVEN_TOTAL_MS = 7_700;

function sevenSceneLesson(): LessonView {
  return LessonViewSchema.parse({
    id: LESSON_ID,
    sessionId: SESSION_ID,
    version: 1,
    readyAt: READY_AT,
    plan: PLAN,
    scenes: SEVEN_DURATIONS_MS.map((ms, index) => silenceScene(index, `scene-${index}`, ms)),
  });
}

function sceneAt(playlist: LessonPlaylist, index: number): LessonPlaylistScene {
  const scene = playlist.scenes[index];
  if (scene === undefined) throw new Error(`playlist has no scene at index ${index}`);
  return scene;
}

// noUncheckedIndexedAccess: the fixtures are fixed tuples, so the lookups are
// total; these helpers keep the reads honest without a non-null assertion.
function startOf(sceneIndex: number): number {
  const startMs = SEVEN_STARTS_MS[sceneIndex];
  if (startMs === undefined) throw new Error(`no seven-scene start at ${sceneIndex}`);
  return startMs;
}

function lastDurationMs(): number {
  const durationMs = SEVEN_DURATIONS_MS.at(-1);
  if (durationMs === undefined) throw new Error('no seven-scene durations');
  return durationMs;
}

describe('buildLessonPlaylist — the two-scene fixture', () => {
  it('lays the scenes end to end with contiguous offsets and a total equal to the sum', () => {
    const playlist = buildLessonPlaylist(twoSceneLesson());

    expect(playlist.scenes).toHaveLength(2);

    const first = sceneAt(playlist, 0);
    const second = sceneAt(playlist, 1);

    expect(first).toMatchObject({
      sceneId: 'scene-sun',
      index: 0,
      startMs: 0,
      endMs: 1_200,
      durationMs: 1_200,
    });
    expect(second).toMatchObject({
      sceneId: 'scene-earth',
      index: 1,
      startMs: 1_200,
      endMs: 3_200,
      durationMs: 2_000,
    });

    expect(first.startMs).toBe(0);
    expect(second.startMs).toBe(first.endMs);
    expect(second.endMs).toBe(playlist.durationMs);
    expect(playlist.durationMs).toBe(first.timeline.durationMs + second.timeline.durationMs);
    expect(playlist.durationMs).toBe(3_200);
  });

  it('resolves each scene cue sheet against its mapped utterances and carries the authored data', () => {
    const lesson = twoSceneLesson();
    const playlist = buildLessonPlaylist(lesson);
    const first = sceneAt(playlist, 0);

    // The word-anchored lookAt on word 1 lands on that word's startMs (300).
    expect(first.timeline.entries).toHaveLength(1);
    expect(first.timeline.entries[0]?.cueId).toBe('c-look-sun');
    expect(first.timeline.entries[0]?.atMs).toBe(300);
    expect(first.timeline.durationMs).toBe(1_200);
    expect(first.cueSheet).toEqual(lesson.scenes[0]?.cueSheet);
    expect(first.sceneSpec).toEqual(lesson.scenes[0]?.sceneSpec);

    // The record drops the text and keys by utteranceId: `{ startMs, durationMs, wordTimings }`.
    expect(first.utterances).toEqual({
      'scene-sun:u1': { startMs: 0, durationMs: 1_200, wordTimings: SUN_WORDS },
    });
    const measurement = first.utterances['scene-sun:u1'];
    if (measurement === undefined) throw new Error('no measurement for scene-sun:u1');
    expect(Object.keys(measurement).sort()).toEqual(['durationMs', 'startMs', 'wordTimings']);
    expect('text' in measurement).toBe(false);

    const second = sceneAt(playlist, 1);
    expect(second.utterances).toEqual({});
    expect(second.timeline.entries[0]?.atMs).toBe(0);
    expect(second.timeline.durationMs).toBe(2_000);

    expectTypeOf(playlist).toEqualTypeOf<LessonPlaylist>();
    expectTypeOf(first.timeline.durationMs).toEqualTypeOf<number>();
  });

  it('orders the playlist by the stored scene index, not by array position', () => {
    const lesson = twoSceneLesson();
    const shuffled = LessonViewSchema.parse({
      ...lesson,
      scenes: [lesson.scenes[1], lesson.scenes[0]],
    });

    // The scenes are reversed in the array; the playlist still orders them 0, 1.
    const playlist = buildLessonPlaylist(shuffled);

    expect(playlist.scenes.map((scene) => scene.index)).toEqual([0, 1]);
    expect(playlist.scenes.map((scene) => scene.sceneId)).toEqual(['scene-sun', 'scene-earth']);
    expect(playlist.scenes.map((scene) => scene.startMs)).toEqual([0, 1_200]);
    expect(playlist.durationMs).toBe(3_200);
  });

  it('keeps scene timings identical when the input array is out of order', () => {
    const lesson = sevenSceneLesson();
    const reversed = { ...lesson, scenes: [...lesson.scenes].reverse() };
    const playlist = buildLessonPlaylist(reversed);

    expect(playlist.scenes.map((scene) => scene.sceneId)).toEqual([
      'scene-0',
      'scene-1',
      'scene-2',
      'scene-3',
      'scene-4',
      'scene-5',
      'scene-6',
    ]);
    expect(playlist.scenes.map((scene) => scene.startMs)).toEqual([...SEVEN_STARTS_MS]);
    expect(playlist.durationMs).toBe(SEVEN_TOTAL_MS);
  });
});

describe('buildLessonPlaylist — refusal', () => {
  it('throws a named error naming the lesson, the scene and the problem codes', () => {
    const broken = LessonViewSchema.parse({
      id: LESSON_ID,
      sessionId: SESSION_ID,
      version: 1,
      readyAt: READY_AT,
      plan: PLAN,
      scenes: [
        silenceScene(0, 'scene-ok', 1_000),
        {
          id: sceneUuid(1),
          index: 1,
          idea: 'A scene whose speech was never measured',
          sceneSpec: sceneSpecOf('scene-broken'),
          cueSheet: {
            schemaVersion: 1,
            sceneId: 'scene-broken',
            utterances: [],
            cues: [
              {
                id: 'c-ghost',
                track: 'teacher',
                primitive: 'teacher.lookAt',
                at: { utteranceId: 'ghost:u1', wordIndex: 0 },
                params: { target: 'sun' },
              },
              {
                id: 'c-too-late',
                track: 'teacher',
                primitive: 'teacher.lookAt',
                at: { utteranceId: 'scene-broken:u1', wordIndex: 5 },
                params: { target: 'sun' },
              },
            ],
          },
          utterances: [
            {
              utteranceId: 'scene-broken:u1',
              text: 'The sun burns',
              startMs: 0,
              durationMs: 1_200,
              wordTimings: SUN_WORDS,
            },
          ],
        },
      ],
    });

    let caught: unknown;
    try {
      buildLessonPlaylist(broken);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(LessonPlaylistError);
    if (!(caught instanceof LessonPlaylistError)) throw new Error('expected LessonPlaylistError');

    expect(caught.name).toBe('LessonPlaylistError');
    expect(caught.lessonId).toBe(LESSON_ID);
    expect(caught.sceneId).toBe('scene-broken');
    expect(caught.codes).toEqual(['TIMINGS_MISSING', 'WORD_INDEX_OUT_OF_RANGE']);
    expect(caught.problems).toHaveLength(2);
    expect(caught.message).toContain(LESSON_ID);
    expect(caught.message).toContain('scene-broken');
    expect(caught.message).toContain('TIMINGS_MISSING');
    expect(caught.message).toContain('WORD_INDEX_OUT_OF_RANGE');
  });

  it('refuses the whole playlist when one scene cannot resolve rather than skipping it', () => {
    const broken = LessonViewSchema.parse({
      id: LESSON_ID,
      sessionId: SESSION_ID,
      version: 1,
      readyAt: READY_AT,
      plan: PLAN,
      scenes: [
        silenceScene(0, 'scene-ok', 1_000),
        {
          id: sceneUuid(1),
          index: 1,
          idea: 'No measured utterance for this cue',
          sceneSpec: sceneSpecOf('scene-missing'),
          cueSheet: {
            schemaVersion: 1,
            sceneId: 'scene-missing',
            utterances: [],
            cues: [
              {
                id: 'c-ghost',
                track: 'teacher',
                primitive: 'teacher.lookAt',
                at: { utteranceId: 'ghost:u1', wordIndex: 0 },
                params: { target: 'sun' },
              },
            ],
          },
          utterances: [],
        },
      ],
    });

    expect(() => buildLessonPlaylist(broken)).toThrow(LessonPlaylistError);
    expect(() => buildLessonPlaylist(broken)).toThrow(/scene-missing/);
  });
});

describe('locateLessonInstant — two-scene boundaries', () => {
  const playlist = buildLessonPlaylist(twoSceneLesson());

  it('maps the lesson start to the first scene at localMs 0', () => {
    expect(locateLessonInstant(playlist, 0)).toEqual({ sceneIndex: 0, localMs: 0 });
  });

  it('maps an instant inside a scene to that scene and its local offset', () => {
    expect(locateLessonInstant(playlist, 300)).toEqual({ sceneIndex: 0, localMs: 300 });
    expect(locateLessonInstant(playlist, 1_199)).toEqual({ sceneIndex: 0, localMs: 1_199 });
    expect(locateLessonInstant(playlist, 1_500)).toEqual({ sceneIndex: 1, localMs: 300 });
    expect(locateLessonInstant(playlist, 3_199)).toEqual({ sceneIndex: 1, localMs: 1_999 });
  });

  it('gives an exact internal scene boundary to the NEXT scene at localMs 0', () => {
    expect(locateLessonInstant(playlist, 1_200)).toEqual({ sceneIndex: 1, localMs: 0 });
  });

  it('maps atMs === durationMs to the last scene with localMs equal to its durationMs', () => {
    expect(locateLessonInstant(playlist, 3_200)).toEqual({ sceneIndex: 1, localMs: 2_000 });
  });

  it('pins LessonInstantLocation to exactly sceneIndex and localMs', () => {
    expectTypeOf<keyof LessonInstantLocation>().toEqualTypeOf<'sceneIndex' | 'localMs'>();
  });
});

describe('locateLessonInstant — seven-scene boundaries', () => {
  const playlist = buildLessonPlaylist(sevenSceneLesson());

  it('has contiguous offsets, a zero first start and an end equal to the total', () => {
    expect(playlist.durationMs).toBe(SEVEN_TOTAL_MS);
    expect(playlist.scenes.map((scene) => scene.startMs)).toEqual([...SEVEN_STARTS_MS]);
    playlist.scenes.forEach((scene, index) => {
      const previous = playlist.scenes[index - 1];
      if (previous === undefined) {
        expect(scene.startMs).toBe(0);
      } else {
        expect(scene.startMs).toBe(previous.endMs);
      }
      expect(scene.endMs).toBe(scene.startMs + scene.durationMs);
    });
    expect(sceneAt(playlist, 6).endMs).toBe(SEVEN_TOTAL_MS);
  });

  it('gives every internal boundary to the next scene at localMs 0', () => {
    const boundaries = SEVEN_STARTS_MS.slice(1);
    expect(boundaries).toHaveLength(6);
    for (const [offset, startMs] of boundaries.entries()) {
      const nextScene = offset + 1;
      expect(locateLessonInstant(playlist, startMs), `boundary ${startMs}`).toEqual({
        sceneIndex: nextScene,
        localMs: 0,
      });
    }
  });

  it('maps the millisecond before each internal boundary to the scene that owns it', () => {
    for (const [sceneIndex, durationMs] of SEVEN_DURATIONS_MS.entries()) {
      const endMs = startOf(sceneIndex) + durationMs;
      expect(locateLessonInstant(playlist, endMs - 1), `end-1 of scene ${sceneIndex}`).toEqual({
        sceneIndex,
        localMs: durationMs - 1,
      });
    }
  });

  it('maps an instant inside each scene to that scene and its local offset', () => {
    for (const [sceneIndex, durationMs] of SEVEN_DURATIONS_MS.entries()) {
      const localMs = Math.floor(durationMs / 2);
      const atMs = startOf(sceneIndex) + localMs;
      expect(locateLessonInstant(playlist, atMs), `mid of scene ${sceneIndex}`).toEqual({
        sceneIndex,
        localMs,
      });
    }
  });

  it('maps atMs === durationMs to the last scene at its own durationMs', () => {
    expect(locateLessonInstant(playlist, SEVEN_TOTAL_MS)).toEqual({
      sceneIndex: 6,
      localMs: lastDurationMs(),
    });
  });

  it('maps every scene start to its own scene at localMs 0', () => {
    for (const [sceneIndex, startMs] of SEVEN_STARTS_MS.entries()) {
      expect(locateLessonInstant(playlist, startMs), `start of scene ${sceneIndex}`).toEqual({
        sceneIndex,
        localMs: 0,
      });
    }
  });
});

describe('locateLessonInstant — refusal', () => {
  const playlist = buildLessonPlaylist(sevenSceneLesson());

  function catchInstant(atMs: number): LessonInstantError {
    let caught: unknown;
    try {
      locateLessonInstant(playlist, atMs);
    } catch (error) {
      caught = error;
    }
    if (!(caught instanceof LessonInstantError)) {
      throw new Error(`expected LessonInstantError for atMs ${atMs}, got ${String(caught)}`);
    }
    return caught;
  }

  it('refuses a negative instant with a named error naming atMs and the bound', () => {
    const error = catchInstant(-1);

    expect(error.name).toBe('LessonInstantError');
    expect(error.atMs).toBe(-1);
    expect(error.minMs).toBe(0);
    expect(error.maxMs).toBe(SEVEN_TOTAL_MS);
    expect(error.message).toContain('-1');
    expect(error.message).toContain(`[0, ${SEVEN_TOTAL_MS}]`);
  });

  it('refuses an instant beyond the lesson total naming atMs and the bound', () => {
    const error = catchInstant(SEVEN_TOTAL_MS + 1);

    expect(error.atMs).toBe(SEVEN_TOTAL_MS + 1);
    expect(error.message).toContain(String(SEVEN_TOTAL_MS + 1));
    expect(error.message).toContain(`[0, ${SEVEN_TOTAL_MS}]`);
  });

  it('refuses NaN, Infinity, -Infinity and a fractional instant naming atMs and the bound', () => {
    for (const atMs of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5]) {
      const error = catchInstant(atMs);
      expect(error.message).toContain(String(atMs));
      expect(error.message).toContain(`[0, ${SEVEN_TOTAL_MS}]`);
    }
  });

  it('refuses an instant on an empty playlist naming atMs and the zero bound', () => {
    const empty: LessonPlaylist = { scenes: [], durationMs: 0 };
    let caught: unknown;
    try {
      locateLessonInstant(empty, 0);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LessonInstantError);
    if (!(caught instanceof LessonInstantError)) throw new Error('expected LessonInstantError');
    expect(caught.message).toContain('atMs=0');
    expect(caught.message).toContain('[0, 0]');
  });
});

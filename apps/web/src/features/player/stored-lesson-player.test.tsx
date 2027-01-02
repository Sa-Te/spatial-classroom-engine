import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import {
  LessonViewSchema,
  type LessonView,
  type Manipulable,
  type SceneSpec,
} from '@sce/contracts';
import {
  LessonInstantError,
  LessonPlaylistError,
  ManualClock,
  buildLessonPlaylist,
  createInitialWorld,
} from '@sce/timeline';
import type { FrameScheduler } from './use-player';
import {
  StoredLessonPlayer,
  type StoredLessonPlayerControl,
  type StoredLessonPlayerProps,
  type StoredSceneBoundaryProps,
} from './stored-lesson-player';
import { buildStoredSceneLayout } from './stored-layout';
import { createStoredSceneDescription } from './stored-scene-description';

// T84: the stored-lesson player sequences a stored lesson scene by scene. Every
// test mounts a placeholder scene boundary (no WebGL mock, no scene.tsx render)
// with a ManualClock and a hand-driven frame scheduler.

const PLAYER_DIR = join(process.cwd(), 'src/features/player');

const LESSON_ID = '0f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const OTHER_LESSON_ID = '2f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f72';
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

const SCENE_ONE_TEXT = 'Scene one sets the room.';
const SCENE_TWO_UT1 = 'The axis tilts, so the light spreads.';
const SCENE_TWO_UT2 = 'Tilt is the reason for the seasons.';
const SCENE_THREE_TEXT = 'The last scene closes the lesson.';

const SUN: Manipulable = {
  parameter: 'sunElevationDeg',
  min: 10,
  max: 80,
  default: 25,
  unit: 'deg',
  affordance: 'slider',
};

const TILT: Manipulable = {
  parameter: 'axisTiltDeg',
  min: 5,
  max: 70,
  default: 40,
  unit: 'deg',
  affordance: 'both',
};

function sceneUuid(index: number): string {
  return `00000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`;
}

interface ScriptLine {
  readonly suffix: string;
  readonly text: string;
  readonly startMs?: number;
  readonly durationMs?: number;
}

function scriptOf(sceneId: string, lines: readonly ScriptLine[]) {
  return lines.map(({ suffix, text }) => ({
    id: `${sceneId}:${suffix}`,
    text,
    voiceId: 'teacher.maya',
  }));
}

function utterancesOf(sceneId: string, lines: readonly ScriptLine[]) {
  return lines.map(({ suffix, text, startMs = 0, durationMs = 300 }) => ({
    utteranceId: `${sceneId}:${suffix}`,
    text,
    startMs,
    durationMs,
    wordTimings: null,
  }));
}

function cameraLockCue(sceneId: string, framing: string) {
  return {
    id: `c-lock-${sceneId}`,
    track: 'camera',
    primitive: 'camera.lockOff',
    params: { framing },
    at: { offsetMs: 0 },
    motivation: `hold the ${framing} framing while the scene is explained`,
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

interface RawSceneInput {
  readonly index: number;
  readonly idea: string;
  readonly sceneId: string;
  readonly durationMs: number;
  readonly framing: string;
  readonly manipulables?: readonly Manipulable[];
  readonly lines: readonly ScriptLine[];
}

function rawScene({
  index,
  idea,
  sceneId,
  durationMs,
  framing,
  manipulables = [],
  lines,
}: RawSceneInput) {
  return {
    id: sceneUuid(index),
    index,
    idea,
    sceneSpec: {
      schemaVersion: 1,
      sceneId,
      anchors: ['sun', 'earth.patch'],
      objects: [{ id: 'earth', kind: 'sphere' }],
      lights: [{ id: 'sun', kind: 'sun' }],
      manipulables: [...manipulables],
    },
    cueSheet: {
      schemaVersion: 1,
      sceneId,
      utterances: scriptOf(sceneId, lines),
      cues: [cameraLockCue(sceneId, framing), holdCue(sceneId, durationMs)],
    },
    utterances: utterancesOf(sceneId, lines),
  };
}

function rawLesson(
  scenes: readonly unknown[],
  meta: { readonly id?: string; readonly version?: number } = {},
) {
  return {
    id: meta.id ?? LESSON_ID,
    sessionId: SESSION_ID,
    version: meta.version ?? 1,
    readyAt: READY_AT,
    plan: PLAN,
    scenes,
  };
}

/** Three scenes: 1000 ms, 1200 ms and 800 ms, for a 3000 ms global lesson. */
function lesson(): LessonView {
  return LessonViewSchema.parse(
    rawLesson([
      rawScene({
        index: 0,
        idea: 'The room',
        sceneId: 'scene-one',
        durationMs: 1_000,
        framing: 'wideSideProfile',
        lines: [{ suffix: 'u1', text: SCENE_ONE_TEXT }],
      }),
      rawScene({
        index: 1,
        idea: 'The tilt',
        sceneId: 'scene-two',
        durationMs: 1_200,
        framing: 'mediumFront',
        manipulables: [SUN, TILT],
        lines: [
          { suffix: 'u1', text: SCENE_TWO_UT1, startMs: 0, durationMs: 300 },
          { suffix: 'u2', text: SCENE_TWO_UT2, startMs: 600, durationMs: 300 },
        ],
      }),
      rawScene({
        index: 2,
        idea: 'The close',
        sceneId: 'scene-three',
        durationMs: 800,
        framing: 'wideHighAngle',
        lines: [{ suffix: 'u1', text: SCENE_THREE_TEXT }],
      }),
    ]),
  );
}

/** A different lesson: new id/version, two scenes of 500 ms and 700 ms. */
function otherLesson(): LessonView {
  return LessonViewSchema.parse(
    rawLesson(
      [
        rawScene({
          index: 0,
          idea: 'New opening',
          sceneId: 'scene-new-one',
          durationMs: 500,
          framing: 'closeUpFace',
          lines: [{ suffix: 'u1', text: 'A new lesson opens.' }],
        }),
        rawScene({
          index: 1,
          idea: 'New close',
          sceneId: 'scene-new-two',
          durationMs: 700,
          framing: 'overShoulderBoard',
          lines: [{ suffix: 'u1', text: 'A new lesson closes.' }],
        }),
      ],
      { id: OTHER_LESSON_ID, version: 2 },
    ),
  );
}

class FakeScheduler implements FrameScheduler {
  private nextId = 1;
  private readonly pendingFrames = new Map<number, () => void>();

  request(callback: () => void): number {
    const id = this.nextId;
    this.nextId += 1;
    this.pendingFrames.set(id, callback);
    return id;
  }

  cancel(id: number): void {
    this.pendingFrames.delete(id);
  }

  get pendingCount(): number {
    return this.pendingFrames.size;
  }

  runFrame(): void {
    const first = this.pendingFrames.entries().next();
    if (first.done === true) {
      throw new Error('no frame was scheduled');
    }
    const [id, callback] = first.value;
    this.pendingFrames.delete(id);
    callback();
  }
}

function mountPlayer(overrides: Partial<StoredLessonPlayerProps> = {}) {
  const clock = new ManualClock();
  const scheduler = new FakeScheduler();
  const boundaries: StoredSceneBoundaryProps[] = [];

  function PlaceholderScene(props: StoredSceneBoundaryProps) {
    boundaries.push(props);
    return <div data-testid="scene-boundary" data-scene-id={props.sceneSpec.sceneId} />;
  }

  const view = render(
    <StoredLessonPlayer
      lesson={lesson()}
      scene={PlaceholderScene}
      scheduler={scheduler}
      clock={clock}
      {...overrides}
    />,
  );
  return { clock, scheduler, boundaries, placeholderScene: PlaceholderScene, view };
}

function latestBoundary(boundaries: readonly StoredSceneBoundaryProps[]): StoredSceneBoundaryProps {
  const last = boundaries.at(-1);
  if (last === undefined) {
    throw new Error('no scene boundary rendered');
  }
  return last;
}

function step(clock: ManualClock, scheduler: FakeScheduler, ms: number): void {
  act(() => {
    clock.advance(ms);
    scheduler.runFrame();
  });
}

function sceneIndicator(): HTMLElement {
  const node = screen.getByText(
    (content, element) => element?.tagName === 'P' && /^Scene \d+ of \d+$/.test(content),
  );
  if (!(node instanceof HTMLElement)) {
    throw new Error('the scene indicator is not an HTML element');
  }
  return node;
}

function activeSceneId(): string | null {
  return screen.getByTestId('scene-boundary').getAttribute('data-scene-id');
}

function paragraphWith(fragment: string): HTMLElement {
  const node = screen.getByText(
    (content, element) => element?.tagName === 'P' && content.includes(fragment),
  );
  if (!(node instanceof HTMLElement)) {
    throw new Error(`${fragment} did not render in a paragraph`);
  }
  return node;
}

function sliderNamed(name: RegExp): HTMLInputElement {
  const slider = screen.getByRole('slider', { name });
  if (!(slider instanceof HTMLInputElement)) {
    throw new Error(`${String(name)} did not render an <input type="range">`);
  }
  return slider;
}

function playerSource(file: string): string {
  const source = readFileSync(join(PLAYER_DIR, file), 'utf8');
  expect(source.length, `${file} read as empty`).toBeGreaterThan(0);
  return source;
}

describe('StoredLessonPlayer playback', () => {
  it('derives the playlist from the lesson and starts at global 0 in scene 0', () => {
    const { boundaries } = mountPlayer();

    expect(sceneIndicator().textContent).toBe('Scene 1 of 3');
    expect(sceneIndicator().dataset.sceneIndex).toBe('0');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('0');
    expect(screen.getByRole('region', { name: 'Lesson player' }).contains(sceneIndicator())).toBe(
      true,
    );
    expect(activeSceneId()).toBe('scene-one');
    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('data-status', 'idle');
    expect(screen.getByRole('button', { name: 'Restart' })).toBeInTheDocument();
    expect(screen.queryAllByRole('slider')).toHaveLength(0);
    expect(paragraphWith(SCENE_ONE_TEXT)).toBeVisible();

    const world = latestBoundary(boundaries).store.getSnapshot();
    expect(world.atMs).toBe(0);
    expect(world.camera.framing).toBeNull();
    expect(world.scene.params).toEqual({});
  });

  it('resumes at an atMs inside scene 2 with the located scene, localMs and narration', () => {
    const { boundaries } = mountPlayer({ atMs: 1_400 });

    expect(sceneIndicator().textContent).toBe('Scene 2 of 3');
    expect(sceneIndicator().dataset.sceneIndex).toBe('1');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('400');
    expect(activeSceneId()).toBe('scene-two');
    expect(screen.getByRole('button', { name: 'Resume' })).toHaveAttribute('data-status', 'paused');

    const narration = paragraphWith(SCENE_TWO_UT1);
    expect(narration).toBeVisible();
    expect(narration.closest('[aria-hidden="true"]')).toBeNull();
    const text = narration.textContent ?? '';
    expect(text.indexOf(SCENE_TWO_UT1)).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(SCENE_TWO_UT2)).toBeGreaterThan(text.indexOf(SCENE_TWO_UT1));
    expect(text).not.toContain(SCENE_ONE_TEXT);

    const world = latestBoundary(boundaries).store.getSnapshot();
    expect(world.atMs).toBe(400);
    expect(world.camera.framing).toBe('mediumFront');
    expect(world.scene.params).toEqual({ sunElevationDeg: 25, axisTiltDeg: 40 });
  });

  it('switches exactly at an interior boundary: durationMs - 1 stays and durationMs enters the next scene at localMs 0', () => {
    const { clock, scheduler, boundaries } = mountPlayer();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    const sceneZeroStore = latestBoundary(boundaries).store;

    step(clock, scheduler, 999);

    expect(sceneIndicator().textContent).toBe('Scene 1 of 3');
    expect(sceneIndicator().dataset.sceneIndex).toBe('0');
    expect(activeSceneId()).toBe('scene-one');
    expect(scheduler.pendingCount).toBe(1);
    expect(sceneZeroStore.getSnapshot().camera.framing).toBe('wideSideProfile');

    step(clock, scheduler, 1);

    expect(sceneIndicator().textContent).toBe('Scene 2 of 3');
    expect(sceneIndicator().dataset.sceneIndex).toBe('1');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('0');
    expect(activeSceneId()).toBe('scene-two');
    expect(scheduler.pendingCount).toBe(1);

    const sceneOneStore = latestBoundary(boundaries).store;
    expect(sceneOneStore).not.toBe(sceneZeroStore);
    const world = sceneOneStore.getSnapshot();
    expect(world.atMs).toBe(0);
    expect(world.camera.framing).toBe('mediumFront');
    expect(world.scene.params).toEqual({ sunElevationDeg: 25, axisTiltDeg: 40 });
    expect(sceneZeroStore.getSnapshot().scene.params).toEqual({});
    expect(paragraphWith(SCENE_TWO_UT1)).toBeVisible();
  });

  it('switches exactly into the last scene at its boundary and finishes once at the last scene end', () => {
    const { clock, scheduler, boundaries } = mountPlayer({ atMs: 2_199 });
    expect(sceneIndicator().textContent).toBe('Scene 2 of 3');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('1199');

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    step(clock, scheduler, 1);

    expect(sceneIndicator().textContent).toBe('Scene 3 of 3');
    expect(sceneIndicator().dataset.sceneIndex).toBe('2');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('0');
    expect(activeSceneId()).toBe('scene-three');
    const lastStore = latestBoundary(boundaries).store;
    expect(lastStore.getSnapshot().camera.framing).toBe('wideHighAngle');
    expect(lastStore.getSnapshot().scene.params).toEqual({});
    expect(scheduler.pendingCount).toBe(1);

    let finishNotifications = 0;
    lastStore.subscribe(() => {
      finishNotifications += 1;
    });

    step(clock, scheduler, 799);
    expect(sceneIndicator().textContent).toBe('Scene 3 of 3');
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveAttribute('data-status', 'playing');
    expect(screen.getByRole('status').textContent).not.toBe('Lesson finished');
    expect(finishNotifications).toBe(0);

    step(clock, scheduler, 1);
    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('data-status', 'finished');
    expect(screen.getByRole('status').textContent).toBe('Lesson finished');
    expect(finishNotifications).toBe(1);
    expect(scheduler.pendingCount).toBe(0);

    clock.advance(10_000);
    expect(scheduler.pendingCount).toBe(0);
    expect(screen.getByRole('status').textContent).toBe('Lesson finished');
  });

  it('restarts from mid-scene to scene 0 at localMs 0', () => {
    const { clock, scheduler, boundaries } = mountPlayer();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(clock, scheduler, 1_300);

    expect(sceneIndicator().textContent).toBe('Scene 2 of 3');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('0');
    expect(activeSceneId()).toBe('scene-two');

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));

    expect(sceneIndicator().textContent).toBe('Scene 1 of 3');
    expect(sceneIndicator().dataset.sceneIndex).toBe('0');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('0');
    expect(activeSceneId()).toBe('scene-one');
    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('data-status', 'idle');
    expect(scheduler.pendingCount).toBe(0);

    const restartedStore = latestBoundary(boundaries).store;
    expect(restartedStore.getSnapshot().atMs).toBe(0);
    expect(restartedStore.getSnapshot().camera.framing).toBeNull();
    expect(restartedStore.getSnapshot().scene.params).toEqual({});
    expect(paragraphWith(SCENE_ONE_TEXT)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(clock, scheduler, 250);
    expect(restartedStore.getSnapshot().atMs).toBe(250);
    expect(restartedStore.getSnapshot().camera.framing).toBe('wideSideProfile');
  });

  it('remounts fresh at scene 0 of the new lesson when the lesson prop changes', () => {
    const { clock, scheduler, boundaries, placeholderScene, view } = mountPlayer();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(clock, scheduler, 500);
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveAttribute('data-status', 'playing');
    expect(sceneIndicator().textContent).toBe('Scene 1 of 3');

    view.rerender(
      <StoredLessonPlayer
        lesson={otherLesson()}
        scene={placeholderScene}
        scheduler={scheduler}
        clock={clock}
      />,
    );

    expect(sceneIndicator().textContent).toBe('Scene 1 of 2');
    expect(sceneIndicator().dataset.sceneIndex).toBe('0');
    expect(sceneIndicator().dataset.localMsAtEntry).toBe('0');
    expect(activeSceneId()).toBe('scene-new-one');
    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('data-status', 'idle');
    expect(scheduler.pendingCount).toBe(0);
    expect(paragraphWith('A new lesson opens.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(clock, scheduler, 250);
    const newStore = latestBoundary(boundaries).store;
    expect(newStore.getSnapshot().atMs).toBe(250);
    expect(newStore.getSnapshot().camera.framing).toBe('closeUpFace');
  });
});

describe('StoredLessonPlayer control ref', () => {
  function controlOf(ref: { readonly current: StoredLessonPlayerControl | null }) {
    const control = ref.current;
    if (control === null) {
      throw new Error('the player control ref was not set');
    }
    return control;
  }

  it('reports the active scene playlist startMs plus its local instant for a mid-scene resume', () => {
    const playlist = buildLessonPlaylist(lesson());
    const second = playlist.scenes[1];
    if (second === undefined) {
      throw new Error('the fixture has no scene at index 1');
    }
    expect(second.startMs).toBe(1_000);

    const controlRef = createRef<StoredLessonPlayerControl | null>();
    mountPlayer({ atMs: 1_400, controlRef });

    const control = controlOf(controlRef);
    expect(control.getGlobalAtMs()).toBe(second.startMs + 400);
    expect(control.getGlobalAtMs()).toBe(1_400);
    expect(control.getGlobalAtMs()).not.toBe(400);
  });

  it('reports the global instant after crossing a scene boundary mid-play in a later scene', () => {
    const playlist = buildLessonPlaylist(lesson());
    const second = playlist.scenes[1];
    if (second === undefined) {
      throw new Error('the fixture has no scene at index 1');
    }
    const controlRef = createRef<StoredLessonPlayerControl | null>();
    const { clock, scheduler } = mountPlayer({ controlRef });

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(clock, scheduler, 1_000);
    expect(sceneIndicator().textContent).toBe('Scene 2 of 3');
    expect(controlOf(controlRef).getGlobalAtMs()).toBe(second.startMs);

    step(clock, scheduler, 410);
    const control = controlOf(controlRef);
    expect(control.getGlobalAtMs()).toBe(second.startMs + 410);
    expect(control.getGlobalAtMs()).toBe(1_410);
  });

  it('pauses and resumes the real player through the control ref', () => {
    const controlRef = createRef<StoredLessonPlayerControl | null>();
    const { clock, scheduler } = mountPlayer({ controlRef });
    const control = controlOf(controlRef);
    expect(control.getGlobalAtMs()).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    step(clock, scheduler, 250);
    expect(scheduler.pendingCount).toBe(1);
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveAttribute('data-status', 'playing');

    act(() => {
      control.pause();
    });
    expect(scheduler.pendingCount).toBe(0);
    expect(screen.getByRole('button', { name: 'Resume' })).toHaveAttribute('data-status', 'paused');
    clock.advance(500);
    expect(scheduler.pendingCount).toBe(0);
    expect(control.getGlobalAtMs()).toBe(250);

    act(() => {
      control.resume();
    });
    expect(scheduler.pendingCount).toBe(1);
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveAttribute('data-status', 'playing');
    step(clock, scheduler, 250);
    expect(control.getGlobalAtMs()).toBe(500);
  });

  it('clears the control ref on unmount so a stale control cannot drive the disposed player', () => {
    const controlRef = createRef<StoredLessonPlayerControl | null>();
    const { view } = mountPlayer({ controlRef });
    expect(controlOf(controlRef).getGlobalAtMs()).toBe(0);

    view.unmount();
    expect(controlRef.current).toBeNull();
  });
});

describe('StoredLessonPlayer controls and narration', () => {
  it('renders one control per Manipulable with the active scene bounds', () => {
    const { boundaries } = mountPlayer({ atMs: 1_400 });

    expect(screen.getAllByRole('slider')).toHaveLength(2);
    const sun = sliderNamed(/sunElevationDeg/);
    expect(sun.min).toBe('10');
    expect(sun.max).toBe('80');
    expect(sun.value).toBe('25');

    const tilt = sliderNamed(/axisTiltDeg/);
    expect(tilt.min).toBe('5');
    expect(tilt.max).toBe('70');
    expect(tilt.value).toBe('40');

    const store = latestBoundary(boundaries).store;
    const lightBefore = store.getSnapshot().light;
    fireEvent.change(tilt, { target: { value: '60' } });
    expect(store.getSnapshot().scene.params.axisTiltDeg).toBe(60);
    expect(store.getSnapshot().scene.params.sunElevationDeg).toBe(25);
    expect(store.getSnapshot().light).toEqual(lightBefore);

    fireEvent.change(sun, { target: { value: '70' } });
    expect(store.getSnapshot().scene.params.sunElevationDeg).toBe(70);
    expect(store.getSnapshot().light.sunElevationDeg).toBe(70);
  });

  it('renders no manipulable control when the active scene declares none', () => {
    mountPlayer({ atMs: 0 });

    expect(sceneIndicator().textContent).toBe('Scene 1 of 3');
    expect(screen.queryAllByRole('slider')).toEqual([]);
  });

  it('reads narration from the lesson utterances in order because the playlist drops text', () => {
    const playlist = buildLessonPlaylist(lesson());
    const second = playlist.scenes[1];
    if (second === undefined) {
      throw new Error('the fixture has no scene at index 1');
    }
    expect(Object.keys(second.utterances)).toEqual(['scene-two:u1', 'scene-two:u2']);
    for (const measurement of Object.values(second.utterances)) {
      expect(measurement).not.toHaveProperty('text');
    }

    mountPlayer({ atMs: 1_400 });
    const narration = paragraphWith(SCENE_TWO_UT1);
    const text = narration.textContent ?? '';
    expect(text.indexOf(SCENE_TWO_UT1)).toBe(0);
    expect(text.indexOf(SCENE_TWO_UT2)).toBeGreaterThan(0);
    expect(narration).toBeVisible();
    expect(narration.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('produces 0 subscriber notifications across 120 silent frames', () => {
    const { clock, scheduler, boundaries } = mountPlayer();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    const store = latestBoundary(boundaries).store;
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });
    const rendersBefore = boundaries.length;

    const silentFrameCount = 120;
    for (let frame = 0; frame < silentFrameCount; frame += 1) {
      act(() => {
        clock.advance(1);
        scheduler.runFrame();
      });
    }

    expect(notifications, `${silentFrameCount} silent frames must notify 0 subscribers`).toBe(0);
    expect(boundaries.length).toBe(rendersBefore);
    expect(store.getSnapshot().atMs).toBe(120);
    expect(sceneIndicator().textContent).toBe('Scene 1 of 3');
  });
});

describe('StoredLessonPlayer refusals', () => {
  it.each([
    ['negative', -1],
    ['beyond the lesson total', 3_001],
    ['NaN', Number.NaN],
    ['fractional', 1.5],
  ])('refuses an invalid atMs (%s) with LessonInstantError', (_label, atMs) => {
    expect(() => mountPlayer({ atMs })).toThrow(LessonInstantError);
  });

  it('refuses an unplayable lesson with LessonPlaylistError naming the lesson and scene', () => {
    const broken = LessonViewSchema.parse(
      rawLesson([
        {
          id: sceneUuid(0),
          index: 0,
          idea: 'Broken scene',
          sceneSpec: {
            schemaVersion: 1,
            sceneId: 'scene-broken',
            anchors: ['sun'],
            objects: [],
            lights: [],
            manipulables: [],
          },
          cueSheet: {
            schemaVersion: 1,
            sceneId: 'scene-broken',
            utterances: [{ id: 'scene-broken:u1', text: 'Hello', voiceId: 'teacher.maya' }],
            cues: [
              {
                id: 'c-missing-timing',
                track: 'teacher',
                primitive: 'teacher.lookAt',
                at: { utteranceId: 'scene-broken:u1', wordIndex: 0 },
                params: { target: 'sun' },
              },
            ],
          },
          utterances: [],
        },
      ]),
    );

    let thrown: unknown;
    try {
      render(
        <StoredLessonPlayer
          lesson={broken}
          scene={() => <div data-testid="scene-boundary" />}
          scheduler={new FakeScheduler()}
          clock={new ManualClock()}
        />,
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(LessonPlaylistError);
    if (thrown instanceof LessonPlaylistError) {
      expect(thrown.lessonId).toBe(LESSON_ID);
      expect(thrown.sceneId).toBe('scene-broken');
      expect(thrown.codes).toContain('TIMINGS_MISSING');
    }
  });
});

describe('createStoredSceneDescription', () => {
  it('describes declared anchors and sphere objects from the SceneSpec and the T83 layout', () => {
    const spec: SceneSpec = {
      schemaVersion: 1,
      sceneId: 'stored-description-test',
      anchors: ['sun', 'custom.alpha'],
      objects: [
        { id: 'earth', kind: 'sphere' },
        { id: 'axis', kind: 'line' },
      ],
      lights: [],
      manipulables: [],
    };
    const layout = buildStoredSceneLayout(spec);
    const description = createStoredSceneDescription(spec, layout, createInitialWorld(spec));

    expect(description.anchors.map((anchor) => anchor.name)).toEqual(['sun', 'custom.alpha']);
    const customAnchor = description.anchors.find((anchor) => anchor.name === 'custom.alpha');
    expect(customAnchor?.positionM).toEqual(layout.anchorPositionsM['custom.alpha']);
    expect(description.anchors.map((anchor) => anchor.name)).not.toContain('earth.axis');

    expect(description.surfaces).toHaveLength(1);
    const surface = description.surfaces[0];
    expect(surface?.anchor).toBe('earth');
    expect(surface?.geometry).toBe('sphere');
    const earthPlacement = layout.objectPositions.find((object) => object.id === 'earth');
    expect(surface?.positionM).toEqual(earthPlacement?.positionM);

    expect(description.light).toEqual({ elevationDeg: null, positionM: null, intensity: 0 });
  });
});

describe('stored-lesson-player source', () => {
  it('derives the playlist with buildLessonPlaylist, locates atMs and accepts no pre-built playlist', () => {
    const source = playerSource('stored-lesson-player.tsx');
    expect(source).toContain('buildLessonPlaylist(lesson)');
    expect(source).toContain('locateLessonInstant');
    expect(source).toContain('createInitialWorld');
    const propsBlock = /export interface StoredLessonPlayerProps \{[\s\S]*?\n\}/.exec(source)?.[0];
    expect(propsBlock, 'StoredLessonPlayerProps was not found').toBeDefined();
    expect(propsBlock).not.toContain('playlist');
  });

  it('reuses DomFallback and its ManipulableControl instead of a second control surface', () => {
    const player = playerSource('stored-lesson-player.tsx');
    const fallback = playerSource('dom-fallback.tsx');
    expect(player).toContain("from './dom-fallback'");
    expect(player).toContain('DomFallback');
    expect(fallback).toContain('ManipulableControl');
    expect(player).not.toContain('ManipulableControl');
    expect(player).not.toContain('type="range"');
  });

  it('ships no audio element and no speech synthesis call, with a positive control', () => {
    const tokens = ['<audio', 'speechSynthesis', 'new Audio('];
    const findings = (source: string): string[] => tokens.filter((token) => source.includes(token));

    const files: string[] = [];
    for (const name of readdirSync(PLAYER_DIR)) {
      const full = join(PLAYER_DIR, name);
      if (
        !statSync(full).isDirectory() &&
        /\.(ts|tsx)$/.test(name) &&
        !/\.test\.(ts|tsx)$/.test(name)
      ) {
        files.push(name);
      }
    }
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      expect(findings(playerSource(file)), `${file} must carry no audio or speech call`).toEqual(
        [],
      );
    }

    expect(findings('const el = <audio controls />;')).toEqual(['<audio']);
    expect(findings('window.speechSynthesis.speak(utterance);')).toEqual(['speechSynthesis']);
  });

  it('mounts the placeholder scene boundary and never renders the real scene in jsdom', () => {
    const { view } = mountPlayer();
    expect(screen.getByTestId('scene-boundary')).toBeInTheDocument();
    expect(view.container.querySelector('canvas')).toBeNull();

    const testSource = readFileSync(join(PLAYER_DIR, 'stored-lesson-player.test.tsx'), 'utf8');
    expect(testSource).not.toMatch(/vi\.mock/);
    expect(testSource).not.toMatch(/jest\.mock/);
  });
});

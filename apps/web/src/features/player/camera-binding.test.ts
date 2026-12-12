import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CameraFramingSchema, CueSheetSchema } from '@sce/contracts';
import {
  createInitialWorld,
  createPlayer,
  ManualClock,
  resolve,
  type WorldState,
} from '@sce/timeline';
import {
  referenceSceneSpec,
  referenceUtterances,
} from '../../../../../packages/timeline/fixtures/reference-scene.js';
import { CAMERA_POSES, cameraPose, type CameraPose } from './scene-description.js';
import { createWorldStore } from './world-store.js';

// T33: the proof that the rendered camera pose is a function of
// `WorldState.camera.framing` through the per-frame path `scene.tsx` uses —
// `store.getSnapshot()` inside `useFrame` — and that nothing on that path
// interpolates, eases or transitions. The binding already existed; this is the
// regression net, not an implementation. The T16 fixture is loaded, never
// re-invented: the cue ids and instants below are the reference sheet's own.

const PLAYER_DIR = join(process.cwd(), 'src/features/player');
// cwd is apps/web under `pnpm --filter @sce/web test` and `pnpm test`. Joined,
// not `new URL(…, import.meta.url)`: Vite rewrites that literal into a
// dev-server URL, and readFileSync refuses any scheme but file.
const CUE_SHEET_PATH = join(
  process.cwd(),
  '..',
  '..',
  'packages/timeline/fixtures/reference-cue-sheet.json',
);

function sourceOf(file: string): string {
  const source = readFileSync(join(PLAYER_DIR, file), 'utf8');
  expect(source.length, `${file} read as empty`).toBeGreaterThan(0);
  return source;
}

/** A pose's whole identity: a constant or a transcribed copy collapses to one. */
function signatureOf(pose: CameraPose): string {
  return `${pose.positionM.join(',')}|${pose.target}|${pose.fovDeg}`;
}

function referenceTimeline() {
  const cueSheet = CueSheetSchema.parse(JSON.parse(readFileSync(CUE_SHEET_PATH, 'utf8')));
  const resolution = resolve({ cueSheet, utterances: referenceUtterances });
  if (!resolution.ok) {
    throw new Error(
      `resolve refused the reference cue sheet: ${JSON.stringify(resolution.problems)}`,
    );
  }
  return resolution.timeline;
}

describe('the rendered camera pose follows world.camera.framing (the binding, not the map)', () => {
  it('reads each of the five framings off the world store and poses the camera for that framing', () => {
    const store = createWorldStore(createInitialWorld(referenceSceneSpec));
    const signatures = new Set<string>();

    expect(CameraFramingSchema.options).toHaveLength(5);
    for (const framing of CameraFramingSchema.options) {
      // The world a cue wrote, published to the store exactly as the frame loop
      // publishes it: silently, with no React notification in between.
      const world: WorldState = {
        ...createInitialWorld(referenceSceneSpec),
        camera: { framing, targetAnchor: null },
      };
      store.setWorld(world);

      const snapshot = store.getSnapshot();
      expect(snapshot.camera.framing, `store lost framing ${framing}`).toBe(framing);
      const pose = cameraPose(snapshot.camera.framing);
      expect(pose, `framing ${framing} produced no pose`).toBe(CAMERA_POSES[framing]);
      if (pose !== null) signatures.add(signatureOf(pose));
    }

    // Five different worlds must yield five different poses. A binding that
    // returned one constant pose has a set of one here, not five.
    expect([...signatures], `expected 5 distinct poses, got ${signatures.size}`).toHaveLength(5);
  });
});

describe('the framing at three named instants of the T16 reference cue sheet', () => {
  it('is null before the first camera cue, wideSideProfile after c-lock-off-open and closeUpFace after c-cut-july', () => {
    // The worlds come from the real player over the real fixture; the store is
    // fed one advance at a time, as use-player's frame does. No camera executor
    // reads the graph, and adding @sce/scene to apps/web would change the
    // lockfile, so the anchors are names only.
    const timeline = referenceTimeline();
    const graph = { anchors: new Map(referenceSceneSpec.anchors.map((name) => [name, { name }])) };

    const clock = new ManualClock();
    const player = createPlayer({
      timeline,
      clock,
      graph,
      initialWorld: createInitialWorld(referenceSceneSpec),
    });
    const store = createWorldStore(createInitialWorld(referenceSceneSpec));

    // t = 0 ms: before c-lock-off-open, the first camera cue, which lands at the
    // start of u1 word 0 — 500 ms. No camera cue has run, so the world says
    // `null` and the renderer must leave the camera alone.
    player.advance();
    store.setWorld(player.world());
    expect(clock.now()).toBe(0);
    const firstFraming = store.getSnapshot().camera.framing;
    const firstPose = cameraPose(firstFraming);
    expect(firstFraming).toBeNull();
    expect(firstPose).toBeNull();

    // t = 1,000 ms: after c-lock-off-open (500 ms), well before c-cut-july.
    clock.advance(1000);
    player.advance();
    store.setWorld(player.world());
    expect(clock.now()).toBe(1000);
    expect(store.getSnapshot().camera.framing).toBe('wideSideProfile');
    expect(cameraPose(store.getSnapshot().camera.framing)).toBe(CAMERA_POSES.wideSideProfile);

    // t = 4,600 ms: after c-cut-july (4,500 ms), the second camera cue.
    clock.advance(3600);
    player.advance();
    store.setWorld(player.world());
    expect(clock.now()).toBe(4600);
    const lastFraming = store.getSnapshot().camera.framing;
    const lastPose = cameraPose(lastFraming);
    expect(lastFraming).toBe('closeUpFace');
    expect(lastPose).toBe(CAMERA_POSES.closeUpFace);

    // The two ends of the lesson are not the same shot, so a constant cannot
    // satisfy both halves above.
    expect(firstFraming).not.toBe(lastFraming);
    expect(firstPose).toBeNull();
    expect(lastPose).not.toBeNull();
  });
});

// P3 has no duration-bearing camera primitive (`P3-camera-scope`), so a framing
// change is applied whole in the frame that carries it. Any of these tokens
// appearing on the camera path would mean transition state exists before a
// primitive that could own its duration; that is a P4 decision, not a P3 one.
const BANNED_CAMERA_TOKENS = [
  'lerp',
  'damp',
  'tween',
  'spring',
  'elapsed',
  'delta',
  'duration',
  'transition',
  'interpolat',
  'performance.now',
  'requestanimationframe',
] as const;

describe('the camera path holds no interpolation, easing or transition state', () => {
  it.each(['scene.tsx', 'scene-description.ts'])(
    '%s reads cameraPose and carries no motion token',
    (file) => {
      const source = sourceOf(file);
      // Non-vacuity: the scan must look at a file that drives the camera, so an
      // empty file or a renamed helper cannot pass by having nothing to find.
      expect(source, `${file} no longer reads cameraPose`).toContain('cameraPose');

      // Why this pin exists: the five-framing and three-instant tests prove the
      // pose *follows* the framing value; this pins *where the value comes from*
      // — the frame loop poses from the world it read out of the store snapshot,
      // so a camera fed from a prop or a constant fails here even while a unit
      // test of the map alone would stay green.
      if (file === 'scene.tsx') {
        expect(source, 'scene.tsx no longer poses from the world snapshot').toContain(
          'cameraPose(world.camera.framing)',
        );
        expect(source, 'scene.tsx no longer reads the store snapshot').toContain(
          'store.getSnapshot()',
        );
      }

      const lowered = source.toLowerCase();
      for (const token of BANNED_CAMERA_TOKENS) {
        expect(lowered.includes(token), `${file} contains the banned camera token "${token}"`).toBe(
          false,
        );
      }
      // `ease` only at a word start: `release` and `increase` are words, not
      // easing.
      expect(/\bease/.test(lowered), `${file} contains "ease" at a word start`).toBe(false);
    },
  );
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Vector3, PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { CameraFramingSchema, type CameraFraming } from '@sce/contracts';
import type { WorldState } from '@sce/timeline';
import { ANCHOR_NAMES, ANCHOR_POSITIONS_M } from './anchors';
import { CAMERA_POSES, cameraPose } from './scene-description';
import { createReferenceScene, sunLight, type SunLightDescription } from './reference-scene';
import { createWorldStore } from './world-store';

// The reference scene is presentational data (docs/TECHNICAL_DESIGN.md §11).
// Everything here is a pure value: no renderer, no jsdom canvas, no clock.

const PLAYER_DIR = join(process.cwd(), 'src/features/player');

function sourceOf(file: string): string {
  const source = readFileSync(join(PLAYER_DIR, file), 'utf8');
  expect(source.length, `${file} read as empty`).toBeGreaterThan(0);
  return source;
}

function worldOf(sunElevationDeg: number | null, framing: CameraFraming | null): WorldState {
  return {
    atMs: 12_400,
    camera: { framing, targetAnchor: null },
    teacher: { lookTarget: null, pointTarget: null, hand: null },
    scene: { params: { axisTiltDeg: 23.4 } },
    light: { sunElevationDeg, shadowLengthM: null },
    learner: { grab: null, silenceUntilMs: 0 },
  };
}

/** The sun's height in metres, refusing a description that invented no sun at all. */
function sunHeightM(light: SunLightDescription): number {
  if (light.positionM === null) {
    throw new Error('expected the light to carry a derived position in metres');
  }
  return light.positionM[1];
}

describe('cameraPose', () => {
  it.each(CameraFramingSchema.options)('poses the camera for %s at a signed anchor', (framing) => {
    const pose = cameraPose(framing);
    expect(pose, `no pose for framing ${framing}`).not.toBeNull();
    if (pose === null) {
      return;
    }
    expect(pose).toBe(CAMERA_POSES[framing]);
    expect(ANCHOR_NAMES).toContain(pose.target);
    expect([...pose.positionM]).toHaveLength(3);
    for (const axisM of pose.positionM) {
      expect(Number.isFinite(axisM), `${framing} has a non-finite camera position`).toBe(true);
    }
    expect(pose.fovDeg).toBeGreaterThan(10);
    expect(pose.fovDeg).toBeLessThan(120);
  });

  it('gives the five framings five distinct poses', () => {
    const signs = CameraFramingSchema.options.map((framing) => {
      const pose = CAMERA_POSES[framing];
      return `${pose.positionM.join(',')}|${pose.target}|${pose.fovDeg}`;
    });
    expect(new Set(signs).size, `expected 5 distinct poses, got ${new Set(signs).size}`).toBe(5);
  });

  it('invents no framing for a world without a camera cue', () => {
    expect(cameraPose(null)).toBeNull();
  });
});

describe('camera frame fit', () => {
  // The reference scene's visible content is the 2.4 m board plane at
  // `board.surface` and the 1.2 m Earth sphere at `earth`; the teacher anchors
  // are transform-only placeholders. A pose that fits only its target anchor
  // can still push both surfaces off the 16:9 canvas, which is the bug this
  // projects for.
  const CANVAS_ASPECT = 1232 / 693;
  const NDC_LIMIT = 0.95;

  const boardCentreM = ANCHOR_POSITIONS_M['board.surface'];
  const boardHalfEdgeM = 1.2;
  const boardCornersM = [
    [boardCentreM[0] - boardHalfEdgeM, 0.4, boardCentreM[2]],
    [boardCentreM[0] + boardHalfEdgeM, 0.4, boardCentreM[2]],
    [boardCentreM[0] - boardHalfEdgeM, 2.8, boardCentreM[2]],
    [boardCentreM[0] + boardHalfEdgeM, 2.8, boardCentreM[2]],
  ] as const;

  const earthCentreM = ANCHOR_POSITIONS_M.earth;
  const earthRadiusM = 0.6;
  const earthExtremesM = [-1, 1].flatMap((sign) =>
    [0, 1, 2].map((axis) => {
      const point: [number, number, number] = [...earthCentreM];
      point[axis] = (earthCentreM[axis] ?? 0) + sign * earthRadiusM;
      return point;
    }),
  );

  function projectedNdc(
    pose: (typeof CAMERA_POSES)[CameraFraming],
    pointM: readonly [number, number, number],
  ): Vector3 {
    const camera = new PerspectiveCamera(pose.fovDeg, CANVAS_ASPECT, 0.1, 1000);
    camera.position.set(...pose.positionM);
    camera.lookAt(...ANCHOR_POSITIONS_M[pose.target]);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    return new Vector3(...pointM).project(camera);
  }

  const samplePointsM = [
    ...boardCornersM.map((point) => ['board', point] as const),
    ...earthExtremesM.map((point) => ['earth', point] as const),
  ];

  it.each(CameraFramingSchema.options)(
    'keeps the board plane and Earth sphere inside the 16:9 NDC frame for %s',
    (framing) => {
      const pose = CAMERA_POSES[framing];
      for (const [surface, pointM] of samplePointsM) {
        const ndc = projectedNdc(pose, pointM);
        const label = `${framing}: ${surface} point [${pointM.join(', ')}] projects to NDC (${ndc.x.toFixed(3)}, ${ndc.y.toFixed(3)}, ${ndc.z.toFixed(3)})`;
        expect(Math.abs(ndc.x), `${label} x out of frame`).toBeLessThanOrEqual(NDC_LIMIT);
        expect(Math.abs(ndc.y), `${label} y out of frame`).toBeLessThanOrEqual(NDC_LIMIT);
        expect(Math.abs(ndc.z), `${label} z out of range`).toBeLessThan(1);
      }
    },
  );
});

describe('sunLight', () => {
  it('raises the sun from 20 to 60 degrees and lights more alongside it', () => {
    const low = sunLight(20);
    const high = sunLight(60);

    expect(sunHeightM(low)).toBeCloseTo(4.104, 3);
    expect(sunHeightM(high)).toBeCloseTo(10.392, 3);
    expect(high.positionM).not.toEqual(low.positionM);
    expect(low.intensity).toBeGreaterThan(0);
    expect(high.intensity).toBeGreaterThan(low.intensity);
  });

  it('keeps a null elevation null: no position, no intensity, no fake sun', () => {
    expect(sunLight(null)).toEqual({ elevationDeg: null, positionM: null, intensity: 0 });
  });

  it('moves the light when the world elevation changes', () => {
    const at20 = createReferenceScene(worldOf(20, null)).light;
    const at60 = createReferenceScene(worldOf(60, null)).light;
    expect(at20.elevationDeg).toBe(20);
    expect(at60.elevationDeg).toBe(60);
    expect(at60.positionM).not.toEqual(at20.positionM);
    expect(sunHeightM(at60)).toBeGreaterThan(sunHeightM(at20));
  });
});

describe('createReferenceScene', () => {
  it('describes a known world as ten anchors, two surfaces, the derived sun and one pose', () => {
    const description = createReferenceScene(worldOf(20, 'mediumFront'));

    expect(description.anchors.map((anchor) => anchor.name)).toEqual([...ANCHOR_NAMES]);
    for (const anchor of description.anchors) {
      expect(anchor.positionM).toEqual(ANCHOR_POSITIONS_M[anchor.name]);
    }
    expect(description.anchors.some((anchor) => anchor.geometry === 'sphere')).toBe(true);
    expect(description.anchors.some((anchor) => anchor.geometry === 'plane')).toBe(true);

    expect(description.surfaces.map((surface) => surface.anchor)).toEqual([
      'board.surface',
      'earth',
    ]);

    expect(description.light.elevationDeg).toBe(20);
    expect(sunHeightM(description.light)).toBeCloseTo(4.104, 3);
    expect(description.camera).toEqual(CAMERA_POSES.mediumFront);
  });

  it('leaves the camera alone when the world has no framing', () => {
    expect(createReferenceScene(worldOf(null, null)).camera).toBeNull();
    expect(createReferenceScene(worldOf(null, null)).light).toEqual({
      elevationDeg: null,
      positionM: null,
      intensity: 0,
    });
  });

  it('carries no Three.js value: reference-scene.ts imports no renderer', () => {
    expect(sourceOf('reference-scene.ts')).not.toMatch(/from ['"]three/);
  });
});

describe('the frame path into the renderer', () => {
  it('samples 120 silent frame writes and notifies 0 subscribers, reading the newest world', () => {
    const store = createWorldStore(worldOf(null, null));
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    const silentFrameCount = 120;
    for (let frame = 1; frame <= silentFrameCount; frame += 1) {
      store.setWorld({ ...worldOf(frame < 100 ? null : 20, null), atMs: frame });
    }

    expect(notifications, `${silentFrameCount} silent frame writes must notify 0 subscribers`).toBe(
      0,
    );
    // The renderer reads the store per frame, so the newest world must be the
    // one the description sees, without a React notification in between.
    expect(createReferenceScene(store.getSnapshot()).light.elevationDeg).toBe(20);
  });
});

describe('scene.tsx source', () => {
  it('drives the world through refs and the frame loop, never React state', () => {
    const source = sourceOf('scene.tsx');
    expect(source).not.toContain('useState');
    expect(source).not.toContain('useReducer');
    expect(source).not.toContain('setState');
    expect(source).toContain('useFrame');
    expect(source).toContain('useRef');
    expect(source).toContain('useThree');
  });
});

describe('T32 scope', () => {
  const NEW_SOURCES = ['scene.tsx', 'anchors.ts', 'reference-scene.ts', 'scene-description.ts'];

  it.each(NEW_SOURCES)('%s carries no teacher aim: lookTarget and pointTarget are T32B', (file) => {
    const source = sourceOf(file);
    expect(source).not.toContain('lookTarget');
    expect(source).not.toContain('pointTarget');
  });

  it.each(NEW_SOURCES)('%s imports no drei', (file) => {
    expect(sourceOf(file)).not.toMatch(/@react-three\/drei|from ['"]drei/);
  });
});

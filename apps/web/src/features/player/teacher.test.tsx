import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WorldState } from '@sce/timeline';
import type { Vec3M } from './anchors';
import { headRotationRad, selectedHandPositionM, teacherAimProps } from './teacher';
import { createWorldStore } from './world-store';

// Props, not pixels: no Three.js render in jsdom and no WebGL mock. The aim the
// component tree receives is pure data (docs/TECHNICAL_DESIGN.md §11).

const PLAYER_DIR = join(process.cwd(), 'src/features/player');

function sourceOf(file: string): string {
  const source = readFileSync(join(PLAYER_DIR, file), 'utf8');
  expect(source.length, `${file} read as empty`).toBeGreaterThan(0);
  return source;
}

/** Every non-test player source, so the reference-reader guard cannot miss one. */
function playerSourceNames(): string[] {
  return readdirSync(PLAYER_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name))
    .sort();
}

const POSITIONS: Readonly<Record<string, Vec3M>> = {
  'teacher.eyes': [0, 0, 0],
  'teacher.hand.right': [0, 0, 0],
  'board.surface': [0, 4, -4],
  'earth.patch': [0, 3, 4],
};

function worldOf(teacher: WorldState['teacher']): WorldState {
  return {
    atMs: 0,
    camera: { framing: null, targetAnchor: null },
    teacher,
    scene: { params: {} },
    light: { sunElevationDeg: null, shadowLengthM: null },
    learner: { grab: null, silenceUntilMs: 0 },
  };
}

describe('teacherAimProps', () => {
  it('hands the component tree the head and arm aim for a world that names both targets', () => {
    const props = teacherAimProps(
      worldOf({ lookTarget: 'board.surface', pointTarget: 'earth.patch', hand: null }),
      POSITIONS,
    );

    expect(props).toEqual({
      head: { yawDeg: 0, pitchDeg: 45 },
      arm: { direction: { x: 0, y: 0.6, z: 0.8 } },
      refusal: null,
    });
  });

  it('keeps both nodes neutral when the aim names a missing anchor', () => {
    const props = teacherAimProps(
      worldOf({ lookTarget: 'sun', pointTarget: 'earth.patch', hand: null }),
      POSITIONS,
    );

    expect(props).toEqual({
      head: null,
      arm: null,
      refusal: { code: 'ANCHOR_NOT_FOUND', anchor: 'sun' },
    });
  });

  it('notifies 0 subscribers across 120 silent frame writes and reads the newest world', () => {
    const store = createWorldStore(worldOf({ lookTarget: null, pointTarget: null, hand: null }));
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    const silentFrameCount = 120;
    for (let frame = 1; frame <= silentFrameCount; frame += 1) {
      store.setWorld({
        ...worldOf({
          lookTarget: frame < 60 ? null : 'board.surface',
          pointTarget: 'earth.patch',
          hand: null,
        }),
        atMs: frame,
      });
    }

    expect(notifications, `${silentFrameCount} silent frame writes must notify 0 subscribers`).toBe(
      0,
    );
    // The rig samples the store each frame, so the newest world is the aim read.
    expect(teacherAimProps(store.getSnapshot(), POSITIONS).head).toEqual({
      yawDeg: 0,
      pitchDeg: 45,
    });
  });
});

describe('headRotationRad', () => {
  it('applies yaw about +Y with ADR 0007s opposite sign, before pitch', () => {
    // Yaw +90deg means the target lies toward +X. A positive rotation about +Y
    // turns -Z toward -X, so the rig needs -90deg about Y, and 'YXZ' turns yaw
    // first. The positive yaw with the default 'XYZ' order is the T32B defect.
    expect(headRotationRad({ yawDeg: 90, pitchDeg: 30 })).toEqual([
      30 * (Math.PI / 180),
      -(90 * (Math.PI / 180)),
      0,
      'YXZ',
    ]);
  });

  it('leaves a head with no gaze at identity in the same order, inventing no pose', () => {
    expect(headRotationRad(null)).toEqual([0, 0, 0, 'YXZ']);
  });
});

describe('selectedHandPositionM', () => {
  const LEFT_M: Vec3M = [-2, 1.25, 0.5];
  const RIGHT_M: Vec3M = [2, 1.25, -0.1];

  it('takes the left anchor when the world names the left hand', () => {
    expect(selectedHandPositionM('left', LEFT_M, RIGHT_M)).toEqual(LEFT_M);
  });

  it('defaults a null hand and an explicit right hand to the right anchor', () => {
    // A null hand is "no arm selected", never the left one: the default is right.
    expect(selectedHandPositionM(null, LEFT_M, RIGHT_M)).toEqual(RIGHT_M);
    expect(selectedHandPositionM('right', LEFT_M, RIGHT_M)).toEqual(RIGHT_M);
  });
});

describe('teacher.tsx source boundaries', () => {
  it('carries no Three.js import in the pure aim module', () => {
    expect(sourceOf('aim.ts')).not.toMatch(/from ['"]three/);
  });

  it('does no geometry, anchor lookup or React state; it only applies the result', () => {
    const source = sourceOf('teacher.tsx');
    expect(source).not.toMatch(/Math\.(atan2|sin|cos|tan|asin|acos)/);
    expect(source).not.toContain('ANCHOR_POSITIONS_M');
    expect(source).not.toMatch(/Object\.hasOwn/);
    expect(source).not.toMatch(/\.find\(/);
    expect(source).not.toContain('useState');
    expect(source).not.toContain('useReducer');
    expect(source).not.toContain('setState');
    expect(source).toContain('useFrame');
  });

  it('is mounted by the reference scene', () => {
    expect(sourceOf('scene.tsx')).toContain('<Teacher');
  });

  it('places the rig from the anchor positions the scene passes, never from the origin', () => {
    const scene = sourceOf('scene.tsx');
    expect(scene).toContain('anchorPositionsM={anchorPositionsM}');

    const teacher = sourceOf('teacher.tsx');
    expect(teacher).toContain("requireAnchorPositionM(anchorPositionsM, 'teacher.eyes')");
    expect(teacher).toContain("requireAnchorPositionM(anchorPositionsM, 'teacher.hand.left')");
    expect(teacher).toContain("requireAnchorPositionM(anchorPositionsM, 'teacher.hand.right')");
    expect(teacher).toContain('position={[headPositionM[0], headPositionM[1], headPositionM[2]]}');
    expect(teacher).toContain('selectedHandPositionM(');
  });

  it.each(['aim.ts', 'teacher.tsx'])(
    '%s imports no T33 camera policy, T36 shadow, T37 DOM fallback or diveThrough',
    (file) => {
      expect(sourceOf(file)).not.toMatch(/shadowLength|cameraTransition|diveThrough|DomFallback/);
    },
  );
});

describe('anchor positions enter the renderer only through the supplied map', () => {
  // The ten signed positions live in anchors.ts, are read by the reference
  // scene description and by the pure stored layout, and are handed to the
  // renderer by the /player reference surface. No other component reads the
  // reference constant directly (P6W-stored-layout-guard).
  const REFERENCE_READERS = [
    'anchors.ts',
    'reference-scene.ts',
    'stored-layout.ts',
    'player-surface.tsx',
  ];

  it('scans a non-vacuous set of player sources', () => {
    const sources = playerSourceNames();
    expect(sources.length).toBeGreaterThan(3);
    for (const name of ['scene.tsx', 'teacher.tsx', 'player-surface.tsx']) {
      expect(sources).toContain(name);
    }
  });

  it('forbids ANCHOR_POSITIONS_M in scene.tsx, teacher.tsx and every other non-reference component', () => {
    const sources = playerSourceNames();
    expect(sources.length).toBeGreaterThan(3);
    for (const name of sources) {
      if (REFERENCE_READERS.includes(name)) {
        continue;
      }
      const source = sourceOf(name);
      expect(source.length, `${name} read as empty`).toBeGreaterThan(0);
      expect(
        source.includes('ANCHOR_POSITIONS_M'),
        `${name} reads the reference anchor map directly`,
      ).toBe(false);
    }
  });

  it('has the reference surface supply the map and both renderer components take it as a prop', () => {
    const surface = sourceOf('player-surface.tsx');
    expect(surface).toContain("import { ANCHOR_POSITIONS_M } from './anchors'");
    expect(surface).toContain('anchorPositionsM={ANCHOR_POSITIONS_M}');
    expect(surface).toContain('<ReferenceScene');

    const scene = sourceOf('scene.tsx');
    expect(scene).toContain('anchorPositionsM: AnchorPositionMap');
    expect(scene).toContain('requireAnchorPositionM(anchorPositionsM, pose.target)');
    expect(scene).toContain('name={anchor.name}');
    expect(scene).toContain('position={requireAnchorPositionM(anchorPositionsM, anchor.name)}');
    expect(scene).not.toContain('position={anchor.positionM}');
    expect(scene).not.toContain('ANCHOR_POSITIONS_M');

    const teacher = sourceOf('teacher.tsx');
    expect(teacher).toContain('anchorPositionsM: AnchorPositionMap');
    expect(teacher).toContain('teacherAimProps(world, anchorPositionsM)');
    expect(teacher).not.toContain('ANCHOR_POSITIONS_M');
  });
});

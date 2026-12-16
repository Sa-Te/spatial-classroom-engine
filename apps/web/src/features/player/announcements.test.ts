import { describe, expect, it } from 'vitest';
import { PlayerError } from '@sce/timeline';
import { announce, type AnnouncementInput } from './announcements.js';

// The pure announcement diff (docs/TECHNICAL_DESIGN.md §19, `P3-a11y-announce`).
// No React, no DOM: the live region's flood control is asserted in numbers.

const TEACHER_SUN: AnnouncementInput['teacher'] = {
  lookTarget: 'sun',
  pointTarget: 'earth.patch',
  hand: 'right',
};

const UNKNOWN_PRIMITIVE = new PlayerError('c4.2', 'light.keyFromSun');

function baseline(overrides: Partial<AnnouncementInput> = {}): AnnouncementInput {
  return {
    status: 'idle',
    error: null,
    sceneId: 'solar-system',
    teacher: { lookTarget: null, pointTarget: null, hand: null },
    atMs: 0,
    scene: { params: { sunElevationDeg: 25 } },
    light: { sunElevationDeg: 25, shadowLengthM: 2.145 },
    camera: { framing: null, targetAnchor: null },
    ...overrides,
  };
}

describe('announce', () => {
  it('produces zero announcements across 120 frames that change only atMs and scene.params', () => {
    let previous = baseline();
    let announcements = 0;

    for (let frame = 1; frame <= 120; frame += 1) {
      const next: AnnouncementInput = {
        ...previous,
        atMs: frame * 16.666,
        scene: { params: { sunElevationDeg: 25 + frame * 0.1, axisTiltDeg: frame % 70 } },
        light: { sunElevationDeg: 25 + frame * 0.1, shadowLengthM: 1 + frame * 0.01 },
        camera: {
          framing: frame % 2 === 0 ? 'closeUpFace' : 'wideSideProfile',
          targetAnchor: 'earth.patch',
        },
      };
      if (announce(previous, next) !== null) {
        announcements += 1;
      }
      previous = next;
    }

    expect(announcements).toBe(0);
  });

  const transitions = [
    {
      name: 'play',
      from: baseline(),
      to: baseline({ status: 'playing', atMs: 16 }),
      expected: 'Playing',
    },
    {
      name: 'pause',
      from: baseline({ status: 'playing' }),
      to: baseline({ status: 'paused', atMs: 4000 }),
      expected: 'Paused',
    },
    {
      name: 'finish',
      from: baseline({ status: 'playing' }),
      to: baseline({ status: 'finished', atMs: 12000 }),
      expected: 'Lesson finished',
    },
    {
      name: 'error',
      from: baseline({ status: 'playing' }),
      to: baseline({ status: 'error', error: UNKNOWN_PRIMITIVE }),
      expected: 'Playback failed at cue c4.2 (light.keyFromSun)',
    },
    {
      name: 'scene change',
      from: baseline(),
      to: baseline({ sceneId: 'phases-of-the-moon' }),
      expected: 'Scene changed to phases-of-the-moon',
    },
    {
      name: 'teacher action change',
      from: baseline(),
      to: baseline({ teacher: TEACHER_SUN }),
      expected: 'Teacher action: look sun, point earth.patch, hand right',
    },
  ] as const;

  it.each(transitions)('announces $name exactly once', ({ from, to, expected }) => {
    const announcements = [announce(from, to)].filter((message) => message !== null);
    expect(announcements).toHaveLength(1);
    expect(announcements[0]).toBe(expected);
  });

  it('counts exactly six announcements across the six single-change transitions', () => {
    const counts = transitions.map(
      ({ from, to }) => [announce(from, to)].filter((message) => message !== null).length,
    );
    expect(counts).toEqual([1, 1, 1, 1, 1, 1]);
    expect(counts.reduce((total, count) => total + count, 0)).toBe(6);
  });

  it('names a resume separately from the first play', () => {
    expect(announce(baseline({ status: 'paused' }), baseline({ status: 'playing' }))).toBe(
      'Resumed',
    );
    expect(announce(baseline(), baseline({ status: 'playing' }))).toBe('Playing');
  });

  it('returns null for an unchanged snapshot and for a return to idle', () => {
    const snapshot = baseline({ status: 'playing' });
    expect(announce(snapshot, snapshot)).toBeNull();
    expect(announce(snapshot, baseline({ status: 'idle' }))).toBeNull();
  });

  it('announces at most one message and keeps the status change when two change together', () => {
    const next = baseline({
      status: 'playing',
      sceneId: 'phases-of-the-moon',
      teacher: TEACHER_SUN,
    });
    expect(announce(baseline(), next)).toBe('Playing');
  });

  it('still announces an error with no detail rather than staying silent', () => {
    const next = baseline({ status: 'error', error: null });
    expect(announce(baseline({ status: 'playing' }), next)).toBe('Playback failed');
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WorldState } from '@sce/timeline';
import { createWorldStore, type WorldEvent } from './world-store.js';

// The mutable world cache (docs/TECHNICAL_DESIGN.md §5.1). The point of the
// store is that a frame-rate write is cheap and invisible to React: only a
// discrete play/pause/finish/error event notifies a subscriber.

const initialWorld: WorldState = {
  atMs: 0,
  camera: { framing: null, targetAnchor: null },
  teacher: { lookTarget: null, pointTarget: null, hand: null },
  scene: { params: { axisTiltDeg: 23.4, orbitSpeed: 0.5 } },
  light: { sunElevationDeg: null, shadowLengthM: null },
  learner: { grab: null, silenceUntilMs: 0 },
};

function worldAt(atMs: number): WorldState {
  return { ...initialWorld, atMs };
}

describe('createWorldStore', () => {
  it('starts on the initial world by identity', () => {
    const store = createWorldStore(initialWorld);
    expect(store.getSnapshot()).toBe(initialWorld);
    expect(store.getSnapshot().scene.params.axisTiltDeg).toBe(23.4);
  });

  it('writes silently: 120 frame ticks notify 0 subscribers', () => {
    const store = createWorldStore(initialWorld);
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    const silentFrameCount = 120;
    for (let frame = 1; frame <= silentFrameCount; frame += 1) {
      store.setWorld(worldAt(frame));
    }

    expect(store.getSnapshot().atMs).toBe(silentFrameCount);
    expect(notifications, `${silentFrameCount} silent frame writes must notify 0 subscribers`).toBe(
      0,
    );
  });

  it('notifies exactly once per discrete event, four events four notifications', () => {
    const store = createWorldStore(initialWorld);
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });

    const events: WorldEvent[] = ['play', 'pause', 'finish', 'error'];
    for (const [index, event] of events.entries()) {
      store.setWorld(worldAt(index + 1), event);
      expect(notifications, `event "${event}" must notify exactly once`).toBe(index + 1);
    }

    expect(notifications).toBe(events.length);
    expect(notifications).toBe(4);
  });

  it('stops notifying after unsubscribe', () => {
    const store = createWorldStore(initialWorld);
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    store.setWorld(worldAt(1), 'play');
    expect(notifications).toBe(1);

    unsubscribe();
    store.setWorld(worldAt(2), 'pause');
    store.setWorld(worldAt(3), 'finish');
    expect(notifications).toBe(1);
    expect(store.getSnapshot().atMs).toBe(3);
  });

  it('imports no React: the store is mutable state outside the component tree', () => {
    const source = readFileSync(join(process.cwd(), 'src/features/player/world-store.ts'), 'utf8');
    expect(source.length).toBeGreaterThan(0);
    expect(source).not.toContain("from 'react'");
    expect(source).not.toContain('useState');
    expect(source).not.toContain('useSyncExternalStore');
  });
});

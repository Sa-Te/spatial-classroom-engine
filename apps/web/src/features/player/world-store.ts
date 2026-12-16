import type { WorldState } from '@sce/timeline';

/**
 * The four discrete moments that may wake a subscriber. Per-frame world writes
 * are deliberately not among them: the render loop samples the mutable world at
 * frame rate and React re-renders only when the lesson changes state
 * (AGENTS.md §1.11, docs/TECHNICAL_DESIGN.md §5.1).
 */
export type WorldEvent = 'play' | 'pause' | 'finish' | 'error';

export interface WorldStore {
  /** The current world. A new object per executor step, never mutated in place. */
  getSnapshot(): WorldState;
  /**
   * Writes the world. With no event the write is silent (a frame tick); with an
   * event the write notifies every subscriber exactly once.
   */
  setWorld(world: WorldState, event?: WorldEvent): void;
  /** Registers a listener; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /**
   * Registers a frame listener, called on every `setWorld` including the silent
   * per-frame writes, with the world that was just stored (docs/TECHNICAL_DESIGN.md
   * §5.1). Returns the unsubscribe function.
   */
  subscribeFrames(listener: (world: WorldState) => void): () => void;
}

/**
 * The mutable world cache the hook and the renderer share without React state
 * (docs/TECHNICAL_DESIGN.md §5.1). It is a plain closure over one world and a
 * listener set — no clock, no I/O, no React — so it is testable in a node
 * process. Notifying over a copy means a listener that unsubscribes during the
 * notification set cannot skip its neighbour.
 */
export function createWorldStore(initialWorld: WorldState): WorldStore {
  let world = initialWorld;
  const listeners = new Set<() => void>();
  const frameListeners = new Set<(world: WorldState) => void>();

  return {
    getSnapshot: () => world,
    setWorld(nextWorld, event) {
      world = nextWorld;
      // Frame subscribers see every stored world, silent or not, after the
      // write so a listener reading `getSnapshot()` sees the same world.
      for (const listener of [...frameListeners]) {
        listener(nextWorld);
      }
      if (event === undefined) {
        return;
      }
      for (const listener of [...listeners]) {
        listener();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeFrames(listener) {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },
  };
}

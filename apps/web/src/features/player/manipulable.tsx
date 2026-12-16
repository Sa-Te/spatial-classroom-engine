'use client';

import type { Manipulable } from '@sce/contracts';
import { applyManipulable } from '@sce/timeline';
import type { ChangeEvent } from 'react';
import type { WorldStore } from './world-store.js';

// The manipulable is simulation state, not a canned animation: the learner sets
// a named parameter and the render follows (AGENTS.md §1.7.6, §11, §19). It is a
// native range input carrying the spec's own `min`/`max`/`default`, so its
// accessibility, keyboard behaviour and bounds are the platform's, not a
// hand-rolled widget's. No Three.js object, no React state: the write is one
// world transition through the store the scene reads.

export interface ManipulableControlProps {
  readonly manipulable: Manipulable;
  readonly store: WorldStore;
}

export function ManipulableControl({ manipulable, store }: ManipulableControlProps) {
  const inputId = `manipulable-${manipulable.parameter}`;

  function handleChange(event: ChangeEvent<HTMLInputElement>): void {
    const value = Number(event.target.value);
    store.setWorld(applyManipulable(store.getSnapshot(), manipulable.parameter, value));
  }

  return (
    <div>
      <label htmlFor={inputId}>
        {manipulable.parameter} ({manipulable.unit})
      </label>
      <input
        id={inputId}
        type="range"
        min={manipulable.min}
        max={manipulable.max}
        defaultValue={manipulable.default}
        onChange={handleChange}
      />
    </div>
  );
}

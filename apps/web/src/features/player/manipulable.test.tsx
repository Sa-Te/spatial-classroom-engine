import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Manipulable, SceneSpec } from '@sce/contracts';
import { createInitialWorld } from '@sce/timeline';
import { ManipulableControl } from './manipulable.js';
import { createWorldStore } from './world-store.js';

// The control, not the renderer: jsdom asserts the semantic DOM element and the
// world transition it writes (docs/TECHNICAL_DESIGN.md §11, §19). No WebGL mock,
// no screenshot — the pixels are T38's (`P3-visual-proof`).

// Bounds deliberately differ from the reference fixture's, so a hard-coded
// constant cannot pass: the control must read them from the Manipulable entry.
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

function spec(): SceneSpec {
  return {
    schemaVersion: 1,
    sceneId: 'solar-system',
    anchors: ['sun', 'earth.patch'],
    objects: [],
    lights: [{ id: 'sun', kind: 'sun' }],
    manipulables: [TILT, SUN],
  };
}

function renderControl(manipulable: Manipulable) {
  const store = createWorldStore(createInitialWorld(spec()));
  render(<ManipulableControl manipulable={manipulable} store={store} />);
  return store;
}

/** The one accessible slider, typed as an input or refused — never a silent cast. */
function sliderOf(name: RegExp): HTMLInputElement {
  const slider = screen.getByRole('slider', { name });
  if (!(slider instanceof HTMLInputElement)) {
    throw new Error(`${String(name)} did not render an <input type="range">`);
  }
  return slider;
}

describe('ManipulableControl', () => {
  it('renders a labelled native range input with the spec bounds and default', () => {
    renderControl(SUN);

    const slider = sliderOf(/sunElevationDeg/);
    expect(slider.min).toBe('10');
    expect(slider.max).toBe('80');
    expect(slider.value).toBe('25');
  });

  it('writes the exact value and the derived shadow at two elevations', () => {
    const store = renderControl(SUN);
    const slider = sliderOf(/sunElevationDeg/);

    fireEvent.change(slider, { target: { value: '30' } });

    const atThirty = store.getSnapshot();
    expect(atThirty.scene.params.sunElevationDeg).toBe(30);
    expect(atThirty.light.sunElevationDeg).toBe(30);
    // 1 / tan(30°) for the 1 m reference upright (§12.1).
    expect(atThirty.light.shadowLengthM).toBeCloseTo(1.732, 3);

    fireEvent.change(slider, { target: { value: '60' } });

    const atSixty = store.getSnapshot();
    expect(atSixty.scene.params.sunElevationDeg).toBe(60);
    expect(atSixty.light.sunElevationDeg).toBe(60);
    // 1 / tan(60°): a higher sun casts a shorter shadow.
    expect(atSixty.light.shadowLengthM).toBeCloseTo(0.577, 3);
  });

  it('writes a non-sun parameter exactly and leaves the light untouched', () => {
    const store = renderControl(TILT);
    const lightBefore = store.getSnapshot().light;
    expect(lightBefore.sunElevationDeg).toBe(25);
    expect(lightBefore.shadowLengthM).toBeCloseTo(2.145, 3);

    fireEvent.change(sliderOf(/axisTiltDeg/), { target: { value: '60' } });

    const after = store.getSnapshot();
    expect(after.scene.params.axisTiltDeg).toBe(60);
    expect(after.scene.params.sunElevationDeg).toBe(25);
    expect(after.light).toEqual(lightBefore);
  });
});

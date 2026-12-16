import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Manipulable, SceneSpec } from '@sce/contracts';
import { createInitialWorld, PlayerError } from '@sce/timeline';
import { DomFallback, type DomFallbackProps } from './dom-fallback';
import { createWorldStore } from './world-store';

// The semantic DOM fallback (docs/TECHNICAL_DESIGN.md §19). jsdom asserts roles,
// accessible names, the live region and the injected handlers. Real Tab-key
// navigation, zoom, contrast and focus visibility are T38's browser run and the
// human's sign-off; nothing here claims them.

const PLAYER_DIR = join(process.cwd(), 'src/features/player');
const NARRATION = 'The higher the sun, the shorter the shadow.';

const SUN: Manipulable = {
  parameter: 'sunElevationDeg',
  min: 10,
  max: 80,
  default: 25,
  unit: 'deg',
  affordance: 'slider',
};

function spec(): SceneSpec {
  return {
    schemaVersion: 1,
    sceneId: 'solar-system',
    anchors: ['sun', 'earth.patch'],
    objects: [],
    lights: [{ id: 'sun', kind: 'sun' }],
    manipulables: [SUN],
  };
}

function makeProps(overrides: Partial<DomFallbackProps> = {}): DomFallbackProps {
  return {
    status: 'idle',
    error: null,
    narrationText: NARRATION,
    manipulable: SUN,
    store: createWorldStore(createInitialWorld(spec())),
    announcement: null,
    onPlay: vi.fn(),
    onPause: vi.fn(),
    onRestart: vi.fn(),
    ...overrides,
  };
}

function sourceOf(file: string): string {
  const source = readFileSync(join(PLAYER_DIR, file), 'utf8');
  expect(source.length, `${file} read as empty`).toBeGreaterThan(0);
  return source;
}

describe('DomFallback', () => {
  it('renders every essential control by role and accessible name', () => {
    render(<DomFallback {...makeProps()} />);

    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: /sunElevationDeg/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('renders exactly one slider, the T36 ManipulableControl', () => {
    render(<DomFallback {...makeProps()} />);

    expect(screen.getAllByRole('slider')).toHaveLength(1);
    const slider = screen.getByRole('slider', { name: /sunElevationDeg/ });
    if (!(slider instanceof HTMLInputElement)) {
      throw new Error('the manipulable did not render an <input type="range">');
    }
    expect(slider.id).toBe('manipulable-sunElevationDeg');
    expect(slider.min).toBe('10');
    expect(slider.max).toBe('80');
    expect(slider.value).toBe('25');
  });

  it('exposes the current status on the play/pause control and renames it per status', () => {
    const props = makeProps();
    const { rerender } = render(<DomFallback {...props} />);

    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('data-status', 'idle');

    rerender(<DomFallback {...props} status="playing" />);
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveAttribute('data-status', 'playing');

    rerender(<DomFallback {...props} status="paused" />);
    expect(screen.getByRole('button', { name: 'Resume' })).toHaveAttribute('data-status', 'paused');

    rerender(<DomFallback {...props} status="finished" />);
    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('data-status', 'finished');
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
  });

  it('calls the injected handlers from the matching control', () => {
    const props = makeProps();
    const { rerender } = render(<DomFallback {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(props.onPlay).toHaveBeenCalledTimes(1);
    expect(props.onPause).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(props.onRestart).toHaveBeenCalledTimes(1);

    rerender(<DomFallback {...props} status="playing" />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(props.onPause).toHaveBeenCalledTimes(1);

    rerender(<DomFallback {...props} status="paused" />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(props.onPlay).toHaveBeenCalledTimes(2);
  });

  it('keeps every control natively focusable in a defined DOM order with no negative tabIndex', () => {
    const { container } = render(<DomFallback {...makeProps()} />);
    const controls = Array.from(container.querySelectorAll<HTMLElement>('button, input'));

    expect(
      controls.map((control) => (control.tagName === 'BUTTON' ? control.textContent : control.id)),
    ).toEqual(['Play', 'Restart', 'manipulable-sunElevationDeg']);

    for (const control of controls) {
      expect(control.getAttribute('tabindex')).not.toBe('-1');
      expect(control.tabIndex).toBeGreaterThanOrEqual(0);
      expect(control.closest('[aria-hidden="true"]')).toBeNull();
      control.focus();
      expect(document.activeElement).toBe(control);
    }
  });

  it('keeps a polite live region empty until the first announcement, then shows exactly it', () => {
    const props = makeProps();
    const { rerender } = render(<DomFallback {...props} />);

    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region.textContent).toBe('');

    rerender(<DomFallback {...props} announcement="Playing" />);
    expect(screen.getByRole('status').textContent).toBe('Playing');
  });

  it('keeps every accessible name matched to its visible label text', () => {
    const { container } = render(<DomFallback {...makeProps()} />);

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      const visibleText = button.textContent?.trim() ?? '';
      expect(visibleText.length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: visibleText })).toBe(button);
    }

    const visibleLabel = screen.getByText('sunElevationDeg (deg)');
    const labelText = visibleLabel.textContent ?? '';
    expect(labelText.length).toBeGreaterThan(0);
    expect(screen.getByRole('slider', { name: labelText })).toBe(
      screen.getByRole('slider', { name: /sunElevationDeg/ }),
    );
  });

  it('renders the current narration as visible text, not aria-hidden', () => {
    render(<DomFallback {...makeProps()} />);

    const narration = screen.getByText(NARRATION);
    expect(narration).toBeVisible();
    expect(narration.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('shows the playback error text when the status is error', () => {
    const error = new PlayerError('c4.2', 'light.keyFromSun');
    render(<DomFallback {...makeProps({ status: 'error', error })} />);

    expect(screen.getByRole('button', { name: 'Play' })).toHaveAttribute('data-status', 'error');
    expect(screen.getByText(/no executor for primitive "light\.keyFromSun"/)).toBeVisible();
  });
});

describe('dom-fallback.tsx source', () => {
  it('imports the reused T36 control and no renderer, physics or network module', () => {
    const source = sourceOf('dom-fallback.tsx');

    expect(source).toMatch(/from ['"]\.\/manipulable['"]/);
    expect(source).not.toMatch(/from ['"]\.\/manipulable\.js['"]/);
    expect(source).not.toMatch(/from ['"]three/);
    expect(source).not.toMatch(/@react-three/);
    expect(source).not.toMatch(/@sce\/scene\/physics/);
    expect(source).not.toMatch(/node:http|node:https|node:net/);
    expect(source).not.toMatch(/\bfetch\s*\(/);
  });

  it('carries no CSS motion or reduced-motion guard, because it has no CSS motion', () => {
    const source = sourceOf('dom-fallback.tsx');

    expect(source).not.toMatch(/matchMedia|prefers-reduced-motion/);
    expect(source).not.toMatch(/(?:^|[^a-z-])(?:transition|animation)\s*:/);
    expect(source).not.toMatch(/style=\{/);
  });
});

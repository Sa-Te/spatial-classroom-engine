import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { ManualClock, type Clock } from '@sce/timeline';
import { BrowserClock } from './clock.js';

// The clock contract (AGENTS.md §1.2 invariant 4, docs/TECHNICAL_DESIGN.md
// §5.1): one method, `now()`. Only the manual clock may move time by hand.

describe('Clock', () => {
  it('is exactly { now(): number } and nothing more', () => {
    expectTypeOf<keyof Clock>().toEqualTypeOf<'now'>();
    const clock: Clock = { now: () => 0 };
    expect(Object.keys(clock)).toEqual(['now']);
  });

  it('ManualClock keeps advance() and moves time only when told', () => {
    const clock = new ManualClock();
    expect(clock.now()).toBe(0);
    expect(clock.advance(250)).toBe(250);
    expect(clock.now()).toBe(250);
    expect(typeof clock.advance).toBe('function');
  });
});

describe('BrowserClock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads performance.now on every call rather than caching a start instant', () => {
    const nowSpy = vi.spyOn(performance, 'now');
    nowSpy.mockReturnValue(1_234.5);
    const clock = new BrowserClock();
    expect(clock.now()).toBe(1_234.5);

    nowSpy.mockReturnValue(2_000);
    expect(clock.now()).toBe(2_000);
  });

  it('has no advance(): production time only moves forward', () => {
    const clock = new BrowserClock();
    expect(clock).not.toHaveProperty('advance');
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(clock))).toEqual([
      'constructor',
      'now',
    ]);
  });
});

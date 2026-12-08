import { describe, expect, it } from 'vitest';
import { computeDrift, type DriftReport } from './drift.js';
import type { Timeline, TimelineEntry } from './timeline.js';

// Fixtures are concrete Timeline values, not cue sheets run through the
// resolver: the drift report only reads placements, and a fixture that resolved
// a sheet would test the resolver a second time.

function entryOf(cueId: string, atMs: number): TimelineEntry {
  return {
    cueId,
    atMs,
    primitive: 'camera.cut',
    params: { framing: 'wideSideProfile' },
    track: 'camera',
    durationMs: 0,
    approximate: false,
  };
}

function timelineOf(
  entries: readonly TimelineEntry[],
  approximateCueIds: readonly string[] = [],
): Timeline {
  return { entries, durationMs: 10_000, approximateCueIds };
}

/** The success arm of the shared Result; a refusal here is the fixture's fault. */
function reportOf(result: ReturnType<typeof computeDrift>): DriftReport {
  if (!result.ok) {
    throw new Error(`computeDrift refused the fixture: ${JSON.stringify(result.problems)}`);
  }
  return result.report;
}

describe('computeDrift', () => {
  it('splits exact and approximate cues into their own summaries', () => {
    const timeline = timelineOf(
      [entryOf('e-early', 1_000), entryOf('a-fallback', 2_000), entryOf('e-late', 3_000)],
      ['a-fallback'],
    );

    const result = computeDrift(timeline, {
      'e-early': 1_000,
      'a-fallback': 1_880,
      'e-late': 2_950,
    });

    expect(result.ok).toBe(true);
    const report = reportOf(result);
    // A merged worst case would report 120 for exact too, hiding that every
    // measured cue landed where it was meant to.
    expect(report.exact).toEqual({ worstCaseDriftMs: 50, cueCount: 2 });
    expect(report.approximate).toEqual({ worstCaseDriftMs: 120, cueCount: 1 });
  });

  it('keeps an empty approximate summary instead of omitting it', () => {
    const report = reportOf(computeDrift(timelineOf([entryOf('e1', 1_000)]), { e1: 990 }));

    expect(report.approximate).toEqual({ worstCaseDriftMs: 0, cueCount: 0 });
    expect(report.exact).toEqual({ worstCaseDriftMs: 10, cueCount: 1 });
  });

  it('measures absolute drift, so a cue placed early reads positive too', () => {
    const timeline = timelineOf([entryOf('early', 1_000), entryOf('late', 3_000)]);

    const report = reportOf(computeDrift(timeline, { early: 1_250, late: 2_700 }));

    expect(report.cues.map((cue) => cue.driftMs)).toEqual([250, 300]);
    expect(report.exact.worstCaseDriftMs).toBe(300);
  });

  it('preserves the resolved entry order and does not sort', () => {
    const timeline = timelineOf([
      entryOf('second', 5_000),
      entryOf('first', 1_000),
      entryOf('third', 3_000),
    ]);

    const report = reportOf(computeDrift(timeline, { first: 1_000, second: 5_000, third: 3_000 }));

    expect(report.cues.map((cue) => cue.cueId)).toEqual(['second', 'first', 'third']);
  });

  it('rejects an intended cue id that has no timeline entry', () => {
    const result = computeDrift(timelineOf([entryOf('e1', 1_000)]), { e1: 1_000, ghost: 4_000 });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({
      cueId: 'ghost',
      code: 'DRIFT_INTENDED_UNPAIRED',
    });
    // No half-built report: a caller cannot read a number the data does not support.
    expect(Object.keys(result).sort()).toEqual(['ok', 'problems']);
  });

  it('rejects a timeline entry that has no intended value', () => {
    const result = computeDrift(timelineOf([entryOf('e1', 1_000), entryOf('e2', 2_000)]), {
      e1: 1_000,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({
      cueId: 'e2',
      code: 'DRIFT_INTENDED_UNPAIRED',
    });
  });

  it('rejects a cue id that only exists on Object.prototype', () => {
    const result = computeDrift(timelineOf([entryOf('toString', 1_000)]), {});

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.problems[0]).toMatchObject({
      cueId: 'toString',
      code: 'DRIFT_INTENDED_UNPAIRED',
    });
  });

  it('carries no threshold field, because the ceiling arrives with OPEN-2', () => {
    const report = reportOf(computeDrift(timelineOf([entryOf('e1', 1_000)]), { e1: 1_200 }));

    expect(Object.keys(report).sort()).toEqual(['approximate', 'cues', 'exact']);
    // @ts-expect-error the report measures drift; it does not compare it.
    expect(report.threshold).toBeUndefined();
  });
});

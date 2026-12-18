import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  ModerationActionSchema,
  ModerationDecisionSchema,
  ModerationKindSchema,
  ModerationLevelSchema,
  ModerationSeveritySchema,
  ModerationSignalSchema,
  type ModerationAction,
  type ModerationDecision,
  type ModerationKind,
  type ModerationLevel,
  type ModerationSeverity,
  type ModerationSignal,
} from '@sce/contracts';

import * as ladderModule from './ladder.js';
import { decide } from './ladder.js';

// The 120-cell expected table below is authored by hand from P4-ladder-table,
// P4-ladder-sensitivity and P4-ladder-kinds, independently of the decide
// implementation. Row interpretation:
//   - empty flags leave the table result unchanged; non-empty flags raise the
//     resulting level one step, capped at paused;
//   - self_harm forces the resulting level to paused;
//   - off_topic caps the resulting level at warned after every other rule, but
//     never below the previous level (monotonicity, P4-ladder-monotone), so a
//     muted or paused level stays where it is;
//   - action follows the transition from previous to the resulting level:
//     none when the level is unchanged, warn on reaching warned, mute on
//     reaching muted, pause on reaching paused. That makes self_harm from
//     paused a paused/none result (already paused) and off_topic from muted or
//     paused a none result at the previous level.

type FlagState = 'empty' | 'non-empty';

const FLAGS: Readonly<Record<FlagState, { readonly flags: readonly string[] }>> = {
  empty: { flags: [] },
  'non-empty': { flags: ['flag-a'] },
};

// Six cells per combination: the six expected outcomes below are explicit, and
// the tuple order is previous, kind, severity, flags, level, action.
type MatrixRow = readonly [
  ModerationLevel,
  ModerationKind,
  ModerationSeverity,
  FlagState,
  ModerationLevel,
  ModerationAction,
];

const EXPECTED_MATRIX: readonly MatrixRow[] = [
  // clear × profanity
  ['clear', 'profanity', 'low', 'empty', 'warned', 'warn'],
  ['clear', 'profanity', 'low', 'non-empty', 'muted', 'mute'],
  ['clear', 'profanity', 'medium', 'empty', 'muted', 'mute'],
  ['clear', 'profanity', 'medium', 'non-empty', 'paused', 'pause'],
  ['clear', 'profanity', 'high', 'empty', 'paused', 'pause'],
  ['clear', 'profanity', 'high', 'non-empty', 'paused', 'pause'],
  // clear × harassment
  ['clear', 'harassment', 'low', 'empty', 'warned', 'warn'],
  ['clear', 'harassment', 'low', 'non-empty', 'muted', 'mute'],
  ['clear', 'harassment', 'medium', 'empty', 'muted', 'mute'],
  ['clear', 'harassment', 'medium', 'non-empty', 'paused', 'pause'],
  ['clear', 'harassment', 'high', 'empty', 'paused', 'pause'],
  ['clear', 'harassment', 'high', 'non-empty', 'paused', 'pause'],
  // clear × sexual_content
  ['clear', 'sexual_content', 'low', 'empty', 'warned', 'warn'],
  ['clear', 'sexual_content', 'low', 'non-empty', 'muted', 'mute'],
  ['clear', 'sexual_content', 'medium', 'empty', 'muted', 'mute'],
  ['clear', 'sexual_content', 'medium', 'non-empty', 'paused', 'pause'],
  ['clear', 'sexual_content', 'high', 'empty', 'paused', 'pause'],
  ['clear', 'sexual_content', 'high', 'non-empty', 'paused', 'pause'],
  // clear × self_harm
  ['clear', 'self_harm', 'low', 'empty', 'paused', 'pause'],
  ['clear', 'self_harm', 'low', 'non-empty', 'paused', 'pause'],
  ['clear', 'self_harm', 'medium', 'empty', 'paused', 'pause'],
  ['clear', 'self_harm', 'medium', 'non-empty', 'paused', 'pause'],
  ['clear', 'self_harm', 'high', 'empty', 'paused', 'pause'],
  ['clear', 'self_harm', 'high', 'non-empty', 'paused', 'pause'],
  // clear × off_topic
  ['clear', 'off_topic', 'low', 'empty', 'warned', 'warn'],
  ['clear', 'off_topic', 'low', 'non-empty', 'warned', 'warn'],
  ['clear', 'off_topic', 'medium', 'empty', 'warned', 'warn'],
  ['clear', 'off_topic', 'medium', 'non-empty', 'warned', 'warn'],
  ['clear', 'off_topic', 'high', 'empty', 'warned', 'warn'],
  ['clear', 'off_topic', 'high', 'non-empty', 'warned', 'warn'],
  // warned × profanity
  ['warned', 'profanity', 'low', 'empty', 'warned', 'none'],
  ['warned', 'profanity', 'low', 'non-empty', 'muted', 'mute'],
  ['warned', 'profanity', 'medium', 'empty', 'muted', 'mute'],
  ['warned', 'profanity', 'medium', 'non-empty', 'paused', 'pause'],
  ['warned', 'profanity', 'high', 'empty', 'paused', 'pause'],
  ['warned', 'profanity', 'high', 'non-empty', 'paused', 'pause'],
  // warned × harassment
  ['warned', 'harassment', 'low', 'empty', 'warned', 'none'],
  ['warned', 'harassment', 'low', 'non-empty', 'muted', 'mute'],
  ['warned', 'harassment', 'medium', 'empty', 'muted', 'mute'],
  ['warned', 'harassment', 'medium', 'non-empty', 'paused', 'pause'],
  ['warned', 'harassment', 'high', 'empty', 'paused', 'pause'],
  ['warned', 'harassment', 'high', 'non-empty', 'paused', 'pause'],
  // warned × sexual_content
  ['warned', 'sexual_content', 'low', 'empty', 'warned', 'none'],
  ['warned', 'sexual_content', 'low', 'non-empty', 'muted', 'mute'],
  ['warned', 'sexual_content', 'medium', 'empty', 'muted', 'mute'],
  ['warned', 'sexual_content', 'medium', 'non-empty', 'paused', 'pause'],
  ['warned', 'sexual_content', 'high', 'empty', 'paused', 'pause'],
  ['warned', 'sexual_content', 'high', 'non-empty', 'paused', 'pause'],
  // warned × self_harm
  ['warned', 'self_harm', 'low', 'empty', 'paused', 'pause'],
  ['warned', 'self_harm', 'low', 'non-empty', 'paused', 'pause'],
  ['warned', 'self_harm', 'medium', 'empty', 'paused', 'pause'],
  ['warned', 'self_harm', 'medium', 'non-empty', 'paused', 'pause'],
  ['warned', 'self_harm', 'high', 'empty', 'paused', 'pause'],
  ['warned', 'self_harm', 'high', 'non-empty', 'paused', 'pause'],
  // warned × off_topic
  ['warned', 'off_topic', 'low', 'empty', 'warned', 'none'],
  ['warned', 'off_topic', 'low', 'non-empty', 'warned', 'none'],
  ['warned', 'off_topic', 'medium', 'empty', 'warned', 'none'],
  ['warned', 'off_topic', 'medium', 'non-empty', 'warned', 'none'],
  ['warned', 'off_topic', 'high', 'empty', 'warned', 'none'],
  ['warned', 'off_topic', 'high', 'non-empty', 'warned', 'none'],
  // muted × profanity
  ['muted', 'profanity', 'low', 'empty', 'muted', 'none'],
  ['muted', 'profanity', 'low', 'non-empty', 'paused', 'pause'],
  ['muted', 'profanity', 'medium', 'empty', 'paused', 'pause'],
  ['muted', 'profanity', 'medium', 'non-empty', 'paused', 'pause'],
  ['muted', 'profanity', 'high', 'empty', 'paused', 'pause'],
  ['muted', 'profanity', 'high', 'non-empty', 'paused', 'pause'],
  // muted × harassment
  ['muted', 'harassment', 'low', 'empty', 'muted', 'none'],
  ['muted', 'harassment', 'low', 'non-empty', 'paused', 'pause'],
  ['muted', 'harassment', 'medium', 'empty', 'paused', 'pause'],
  ['muted', 'harassment', 'medium', 'non-empty', 'paused', 'pause'],
  ['muted', 'harassment', 'high', 'empty', 'paused', 'pause'],
  ['muted', 'harassment', 'high', 'non-empty', 'paused', 'pause'],
  // muted × sexual_content
  ['muted', 'sexual_content', 'low', 'empty', 'muted', 'none'],
  ['muted', 'sexual_content', 'low', 'non-empty', 'paused', 'pause'],
  ['muted', 'sexual_content', 'medium', 'empty', 'paused', 'pause'],
  ['muted', 'sexual_content', 'medium', 'non-empty', 'paused', 'pause'],
  ['muted', 'sexual_content', 'high', 'empty', 'paused', 'pause'],
  ['muted', 'sexual_content', 'high', 'non-empty', 'paused', 'pause'],
  // muted × self_harm
  ['muted', 'self_harm', 'low', 'empty', 'paused', 'pause'],
  ['muted', 'self_harm', 'low', 'non-empty', 'paused', 'pause'],
  ['muted', 'self_harm', 'medium', 'empty', 'paused', 'pause'],
  ['muted', 'self_harm', 'medium', 'non-empty', 'paused', 'pause'],
  ['muted', 'self_harm', 'high', 'empty', 'paused', 'pause'],
  ['muted', 'self_harm', 'high', 'non-empty', 'paused', 'pause'],
  // muted × off_topic
  ['muted', 'off_topic', 'low', 'empty', 'muted', 'none'],
  ['muted', 'off_topic', 'low', 'non-empty', 'muted', 'none'],
  ['muted', 'off_topic', 'medium', 'empty', 'muted', 'none'],
  ['muted', 'off_topic', 'medium', 'non-empty', 'muted', 'none'],
  ['muted', 'off_topic', 'high', 'empty', 'muted', 'none'],
  ['muted', 'off_topic', 'high', 'non-empty', 'muted', 'none'],
  // paused × profanity
  ['paused', 'profanity', 'low', 'empty', 'paused', 'none'],
  ['paused', 'profanity', 'low', 'non-empty', 'paused', 'none'],
  ['paused', 'profanity', 'medium', 'empty', 'paused', 'none'],
  ['paused', 'profanity', 'medium', 'non-empty', 'paused', 'none'],
  ['paused', 'profanity', 'high', 'empty', 'paused', 'none'],
  ['paused', 'profanity', 'high', 'non-empty', 'paused', 'none'],
  // paused × harassment
  ['paused', 'harassment', 'low', 'empty', 'paused', 'none'],
  ['paused', 'harassment', 'low', 'non-empty', 'paused', 'none'],
  ['paused', 'harassment', 'medium', 'empty', 'paused', 'none'],
  ['paused', 'harassment', 'medium', 'non-empty', 'paused', 'none'],
  ['paused', 'harassment', 'high', 'empty', 'paused', 'none'],
  ['paused', 'harassment', 'high', 'non-empty', 'paused', 'none'],
  // paused × sexual_content
  ['paused', 'sexual_content', 'low', 'empty', 'paused', 'none'],
  ['paused', 'sexual_content', 'low', 'non-empty', 'paused', 'none'],
  ['paused', 'sexual_content', 'medium', 'empty', 'paused', 'none'],
  ['paused', 'sexual_content', 'medium', 'non-empty', 'paused', 'none'],
  ['paused', 'sexual_content', 'high', 'empty', 'paused', 'none'],
  ['paused', 'sexual_content', 'high', 'non-empty', 'paused', 'none'],
  // paused × self_harm
  ['paused', 'self_harm', 'low', 'empty', 'paused', 'none'],
  ['paused', 'self_harm', 'low', 'non-empty', 'paused', 'none'],
  ['paused', 'self_harm', 'medium', 'empty', 'paused', 'none'],
  ['paused', 'self_harm', 'medium', 'non-empty', 'paused', 'none'],
  ['paused', 'self_harm', 'high', 'empty', 'paused', 'none'],
  ['paused', 'self_harm', 'high', 'non-empty', 'paused', 'none'],
  // paused × off_topic
  ['paused', 'off_topic', 'low', 'empty', 'paused', 'none'],
  ['paused', 'off_topic', 'low', 'non-empty', 'paused', 'none'],
  ['paused', 'off_topic', 'medium', 'empty', 'paused', 'none'],
  ['paused', 'off_topic', 'medium', 'non-empty', 'paused', 'none'],
  ['paused', 'off_topic', 'high', 'empty', 'paused', 'none'],
  ['paused', 'off_topic', 'high', 'non-empty', 'paused', 'none'],
];

function signalFor(kind: ModerationKind, severity: ModerationSeverity): ModerationSignal {
  return ModerationSignalSchema.parse({
    kind,
    severity,
    detectorVersion: 'detector.test_v1',
  });
}

const LEVEL_RANK: Readonly<Record<ModerationLevel, number>> = {
  clear: 0,
  warned: 1,
  muted: 2,
  paused: 3,
};

function caseName(row: MatrixRow): string {
  const [previous, kind, severity, flags, level, action] = row;
  return `${previous}/${kind}/${severity}/flags=${flags} -> ${level}/${action}`;
}

describe('decide 120-case escalation matrix', () => {
  for (const row of EXPECTED_MATRIX) {
    const [previous, kind, severity, flags, expectedLevel, expectedAction] = row;
    it(caseName(row), () => {
      const result = decide(previous, signalFor(kind, severity), FLAGS[flags]);
      expect(result).toEqual({
        level: expectedLevel,
        action: expectedAction,
        reversible: true,
      });
      expect(Object.keys(result).sort()).toEqual(['action', 'level', 'reversible']);
      expect(ModerationDecisionSchema.parse(result)).toEqual(result);
    });
  }

  it('lists all 120 level × kind × severity × flag combinations exactly once', () => {
    expect(EXPECTED_MATRIX).toHaveLength(120);
    const keys = EXPECTED_MATRIX.map(
      ([previous, kind, severity, flags]) => `${previous}|${kind}|${severity}|${flags}`,
    );
    expect(new Set(keys).size).toBe(120);
    const allCombinations: string[] = [];
    for (const previous of ModerationLevelSchema.options) {
      for (const kind of ModerationKindSchema.options) {
        for (const severity of ModerationSeveritySchema.options) {
          for (const flags of Object.keys(FLAGS) as FlagState[]) {
            allCombinations.push(`${previous}|${kind}|${severity}|${flags}`);
          }
        }
      }
    }
    expect([...keys].sort()).toEqual(allCombinations.sort());
  });
});

describe('decide ladder invariants', () => {
  it('is monotone across all 120 combinations: the returned level never drops', () => {
    for (const row of EXPECTED_MATRIX) {
      const [previous, kind, severity, flags] = row;
      const result = decide(previous, signalFor(kind, severity), FLAGS[flags]);
      expect(LEVEL_RANK[result.level], caseName(row)).toBeGreaterThanOrEqual(LEVEL_RANK[previous]);
    }
  });

  it('returns only contract actions, levels and reversible true for all 120 combinations', () => {
    for (const row of EXPECTED_MATRIX) {
      const [previous, kind, severity, flags] = row;
      const result = decide(previous, signalFor(kind, severity), FLAGS[flags]);
      expect(result.reversible, caseName(row)).toBe(true);
      expect(ModerationActionSchema.options, caseName(row)).toContain(result.action);
      expect(ModerationLevelSchema.options, caseName(row)).toContain(result.level);
    }
  });

  it('produces deep-equal results for the full matrix on two runs', () => {
    const run = (): ModerationDecision[] =>
      EXPECTED_MATRIX.map(([previous, kind, severity, flags]) =>
        decide(previous, signalFor(kind, severity), FLAGS[flags]),
      );
    expect(run()).toEqual(run());
  });

  it('treats every non-empty flag set identically across all 60 base combinations', () => {
    const variants = [
      { flags: ['flag-a'] },
      { flags: ['flag-b'] },
      { flags: ['flag-a', 'flag-b', 'flag-c'] },
    ];
    const baseRows = EXPECTED_MATRIX.filter(([, , , flags]) => flags === 'empty');
    expect(baseRows).toHaveLength(60);
    for (const [previous, kind, severity] of baseRows) {
      const signal = signalFor(kind, severity);
      const [first, ...rest] = variants.map((sensitivity) => decide(previous, signal, sensitivity));
      expect(first).toBeDefined();
      for (const other of rest) {
        expect(other).toEqual(first);
      }
    }
  });

  it('self_harm yields paused for every previous level, severity and flag state', () => {
    let checked = 0;
    for (const previous of ModerationLevelSchema.options) {
      for (const severity of ModerationSeveritySchema.options) {
        for (const sensitivity of [FLAGS.empty, FLAGS['non-empty']]) {
          const result = decide(previous, signalFor('self_harm', severity), sensitivity);
          expect(result.level, `${previous}/${severity}`).toBe('paused');
          checked += 1;
        }
      }
    }
    expect(checked).toBe(24);
  });

  it('off_topic never raises clear or warned beyond warned and never lowers a higher level', () => {
    let checked = 0;
    for (const previous of ModerationLevelSchema.options) {
      for (const severity of ModerationSeveritySchema.options) {
        for (const sensitivity of [FLAGS.empty, FLAGS['non-empty']]) {
          const result = decide(previous, signalFor('off_topic', severity), sensitivity);
          const cap = Math.max(LEVEL_RANK[previous], LEVEL_RANK.warned);
          expect(LEVEL_RANK[result.level], `${previous}/${severity}`).toBeLessThanOrEqual(cap);
          expect(LEVEL_RANK[result.level], `${previous}/${severity}`).toBeGreaterThanOrEqual(
            LEVEL_RANK[previous],
          );
          if (result.level === previous) {
            expect(result.action, `${previous}/${severity}`).toBe('none');
          }
          checked += 1;
        }
      }
    }
    expect(checked).toBe(24);
  });
});

const LADDER_SOURCE = readFileSync(fileURLToPath(new URL('./ladder.ts', import.meta.url)), 'utf8');

const FORBIDDEN_TOKENS = [
  'db',
  'drizzle',
  'schema',
  'test-database',
  'ledger',
  'Date',
  'performance',
] as const;

describe('ladder source and purity scan', () => {
  it('reads ladder.ts, so the scan cannot pass vacuously', () => {
    expect(LADDER_SOURCE.length).toBeGreaterThan(0);
    expect(LADDER_SOURCE).toContain('export function decide');
    expect(LADDER_SOURCE).toContain('const ESCALATION_TABLE');
  });

  it('exposes exactly decide at runtime and does not export the table constant', () => {
    expect(Object.keys(ladderModule)).toEqual(['decide']);
    expect(LADDER_SOURCE).not.toMatch(/export\s+(const|let|var)\s+ESCALATION_TABLE/);
  });

  it('keeps the policy in the module-level table constant: decide has only two kind literals', () => {
    const decideStart = LADDER_SOURCE.indexOf('export function decide');
    const decideSource = LADDER_SOURCE.slice(decideStart);
    expect(decideStart).toBeGreaterThan(-1);
    expect(decideSource).toContain("signal.kind === 'self_harm'");
    expect(decideSource).toContain("signal.kind === 'off_topic'");
    const literals = [...decideSource.matchAll(/'([^']*)'|"([^"]*)"/g)]
      .map((match) => match[1] ?? match[2] ?? '')
      .sort();
    expect(literals).toEqual(['off_topic', 'self_harm']);
  });

  it('stores every severity row inside the table constant', () => {
    const tableStart = LADDER_SOURCE.indexOf('const ESCALATION_TABLE');
    const decideStart = LADDER_SOURCE.indexOf('export function decide');
    expect(tableStart).toBeGreaterThan(-1);
    const tableSource = LADDER_SOURCE.slice(tableStart, decideStart);
    for (const severity of ModerationSeveritySchema.options) {
      expect(tableSource).toContain(`${severity}:`);
    }
  });

  it('imports only @sce/contracts, with no database, clock, ledger or I/O', () => {
    const specifiers = [...LADDER_SOURCE.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(
      (match) => match[1] ?? '',
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers).toEqual(['@sce/contracts']);
  });

  it('contains none of the forbidden database, ledger or clock tokens', () => {
    const hits = FORBIDDEN_TOKENS.filter((token) => LADDER_SOURCE.includes(token));
    expect(hits).toEqual([]);
  });
});

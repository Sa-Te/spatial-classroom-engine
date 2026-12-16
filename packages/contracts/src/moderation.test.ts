import { describe, expect, it } from 'vitest';
import { issuePaths, unrecognizedKeys } from '../test-helpers.js';
import {
  ModerationActionSchema,
  ModerationDecisionSchema,
  ModerationKindSchema,
  ModerationLevelSchema,
  ModerationSeveritySchema,
  ModerationSignalSchema,
} from './moderation.js';

const signalExample = {
  kind: 'harassment',
  severity: 'medium',
  detectorVersion: 'v1.2.3_a-b',
};

const decisionExample = {
  level: 'warned',
  action: 'warn',
  reversible: true,
};

describe('ModerationSignalSchema', () => {
  it('parses a signal with its kind, severity and detectorVersion unchanged', () => {
    const parsed = ModerationSignalSchema.parse(signalExample);

    expect(parsed).toEqual(signalExample);
  });

  it('accepts every adopted moderation kind', () => {
    for (const kind of ['profanity', 'harassment', 'sexual_content', 'self_harm', 'off_topic']) {
      const parsed = ModerationSignalSchema.parse({ ...signalExample, kind });

      expect(parsed.kind).toBe(kind);
    }
  });

  it('accepts every adopted severity', () => {
    for (const severity of ['low', 'medium', 'high']) {
      const parsed = ModerationSignalSchema.parse({ ...signalExample, severity });

      expect(parsed.severity).toBe(severity);
    }
  });

  it('accepts a detectorVersion with dots, underscore and hyphen', () => {
    const parsed = ModerationSignalSchema.parse({
      ...signalExample,
      detectorVersion: 'v1.2.3_a-b',
    });

    expect(parsed.detectorVersion).toBe('v1.2.3_a-b');
  });

  it.each([
    'media',
    'audio',
    'video',
    'frames',
    'image',
    'dataUrl',
    'base64',
    'url',
    'transcript',
    'text',
    'rawText',
  ])('rejects %s as an unknown key, because the signal carries no media or text', (key) => {
    const signal = { ...signalExample, [key]: 'payload' };

    expect(ModerationSignalSchema.safeParse(signal).success).toBe(false);
    expect(unrecognizedKeys(ModerationSignalSchema, signal)).toContain(key);
  });

  it.each(['kind', 'severity', 'detectorVersion'])('rejects a signal missing %s', (field) => {
    const signal: Record<string, unknown> = { ...signalExample };
    delete signal[field];

    expect(ModerationSignalSchema.safeParse(signal).success).toBe(false);
    expect(issuePaths(ModerationSignalSchema, signal)).toContain(field);
  });

  it.each(['bullying', 'violence', ''])('rejects unknown kind %j', (kind) => {
    const signal = { ...signalExample, kind };

    expect(ModerationSignalSchema.safeParse(signal).success).toBe(false);
    expect(issuePaths(ModerationSignalSchema, signal)).toContain('kind');
  });

  it.each(['critical', 'none', 'HIGH', ''])('rejects unknown severity %j', (severity) => {
    const signal = { ...signalExample, severity };

    expect(ModerationSignalSchema.safeParse(signal).success).toBe(false);
    expect(issuePaths(ModerationSignalSchema, signal)).toContain('severity');
  });

  it('rejects a data URL smuggled into detectorVersion, so the one string field cannot carry media', () => {
    const signal = { ...signalExample, detectorVersion: 'data:audio/wav;base64,AAAA' };

    expect(ModerationSignalSchema.safeParse(signal).success).toBe(false);
    expect(issuePaths(ModerationSignalSchema, signal)).toContain('detectorVersion');
  });

  it.each([
    ['an empty string', ''],
    ['a string over 32 characters', 'a'.repeat(33)],
    ['a string containing a space', 'v1 2'],
    ['a string containing a slash', 'v1/2'],
    ['a string containing prose', 'detector version one'],
  ])('rejects detectorVersion that is %s', (_label, detectorVersion) => {
    const signal = { ...signalExample, detectorVersion };

    expect(ModerationSignalSchema.safeParse(signal).success).toBe(false);
    expect(issuePaths(ModerationSignalSchema, signal)).toContain('detectorVersion');
  });

  it('rejects a non-string detectorVersion', () => {
    const signal = { ...signalExample, detectorVersion: 1 };

    expect(ModerationSignalSchema.safeParse(signal).success).toBe(false);
    expect(issuePaths(ModerationSignalSchema, signal)).toContain('detectorVersion');
  });

  it('exposes the closed kind and severity sets with no extra values', () => {
    expect(ModerationKindSchema.options).toEqual([
      'profanity',
      'harassment',
      'sexual_content',
      'self_harm',
      'off_topic',
    ]);
    expect(ModerationSeveritySchema.options).toEqual(['low', 'medium', 'high']);
  });
});

describe('ModerationLevelSchema', () => {
  it.each(['clear', 'warned', 'muted', 'paused'])('parses the level %s unchanged', (level) => {
    expect(ModerationLevelSchema.parse(level)).toBe(level);
  });

  it('rejects removed, because autonomous permanent removal is unrepresentable', () => {
    expect(ModerationLevelSchema.safeParse('removed').success).toBe(false);
  });

  it('rejects an unknown level such as suspended', () => {
    expect(ModerationLevelSchema.safeParse('suspended').success).toBe(false);
  });
});

describe('ModerationActionSchema', () => {
  it.each(['none', 'warn', 'mute', 'pause'])('parses the action %s unchanged', (action) => {
    expect(ModerationActionSchema.parse(action)).toBe(action);
  });

  it('rejects remove, because the ladder never permanently removes', () => {
    expect(ModerationActionSchema.safeParse('remove').success).toBe(false);
  });

  it('rejects removed as an action value', () => {
    expect(ModerationActionSchema.safeParse('removed').success).toBe(false);
  });

  it('offers no remove action and no removed level', () => {
    expect(ModerationActionSchema.options).toEqual(['none', 'warn', 'mute', 'pause']);
    expect(ModerationLevelSchema.options).toEqual(['clear', 'warned', 'muted', 'paused']);
    expect(ModerationActionSchema.options).not.toContain('remove');
    expect(ModerationLevelSchema.options).not.toContain('removed');
  });
});

describe('ModerationDecisionSchema', () => {
  it('parses a decision with its level, action and reversible unchanged', () => {
    const parsed = ModerationDecisionSchema.parse(decisionExample);

    expect(parsed).toEqual(decisionExample);
  });

  it('rejects reversible: false, so an irreversible autonomous decision is unrepresentable', () => {
    const decision = { ...decisionExample, reversible: false };

    expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
    expect(issuePaths(ModerationDecisionSchema, decision)).toContain('reversible');
  });

  it('rejects the string "true" for reversible, because re-parse after JSON must not be needed', () => {
    const decision = { ...decisionExample, reversible: 'true' };

    expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
    expect(issuePaths(ModerationDecisionSchema, decision)).toContain('reversible');
  });

  it('rejects a missing reversible field', () => {
    const decision: Record<string, unknown> = { ...decisionExample };
    delete decision.reversible;

    expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
    expect(issuePaths(ModerationDecisionSchema, decision)).toContain('reversible');
  });

  it.each(['message', 'reason', 'copy'])(
    'rejects %s as an unknown key, because the decision stores no learner-facing copy',
    (key) => {
      const decision = { ...decisionExample, [key]: 'Please stop.' };

      expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
      expect(unrecognizedKeys(ModerationDecisionSchema, decision)).toContain(key);
    },
  );

  it.each(['level', 'action'])('rejects a decision missing %s', (field) => {
    const decision: Record<string, unknown> = { ...decisionExample };
    delete decision[field];

    expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
    expect(issuePaths(ModerationDecisionSchema, decision)).toContain(field);
  });

  it('rejects the removed level', () => {
    const decision = { ...decisionExample, level: 'removed', action: 'pause' };

    expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
    expect(issuePaths(ModerationDecisionSchema, decision)).toContain('level');
  });

  it('rejects the remove action', () => {
    const decision = { ...decisionExample, action: 'remove' };

    expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
    expect(issuePaths(ModerationDecisionSchema, decision)).toContain('action');
  });

  it('rejects a stale level and a stale action together, naming both paths', () => {
    const decision = { ...decisionExample, level: 'removed', action: 'remove' };

    expect(ModerationDecisionSchema.safeParse(decision).success).toBe(false);
    expect(issuePaths(ModerationDecisionSchema, decision)).toEqual(
      expect.arrayContaining(['level', 'action']),
    );
  });
});

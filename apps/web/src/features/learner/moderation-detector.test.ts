import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { ModerationKindSchema, ModerationSignalSchema } from '@sce/contracts';
import {
  MODERATION_DETECTOR_VERSION,
  detectModeration,
  type ModerationDetectorInput,
} from './moderation-detector';

// The deterministic mock moderation detector seam (docs/TECHNICAL_DESIGN.md
// §14, §19, P4-mod-detector-input, P4-mod-detector-mock). These tests pin the
// one-field input type, prove every contract kind maps deterministically and
// case-insensitively to a schema-valid signal with version mock-detector-v1,
// prove harmless text yields null, and scan the shipped moderation files for
// media-capture or upload tokens with a positive control.

function sourceOf(path: string): string {
  const source = readFileSync(join(process.cwd(), path), 'utf8');
  expect(source.length, `${path} read as empty`).toBeGreaterThan(0);
  return source;
}

function importsOf(source: string): string[] {
  return Array.from(source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g))
    .map((match) => match[1])
    .filter((moduleName): moduleName is string => moduleName !== undefined);
}

/** Joins fragments so the test file does not contain the scanned tokens verbatim. */
function token(...parts: readonly string[]): string {
  return parts.join('');
}

const MEDIA_TOKENS: readonly string[] = [
  token('Form', 'Data'),
  token('Bl', 'ob'),
  token('Media', 'Recorder'),
  token('getUser', 'Media'),
  token('navigator.', 'mediaDevices'),
  token('File', 'Reader'),
  token('type=', '"file"'),
  token('type=', "'file'"),
  token('base', '64'),
  token('da', 'ta:'),
];

function mediaHits(source: string): string[] {
  return MEDIA_TOKENS.filter((candidate) => source.includes(candidate));
}

const NEW_FILES = [
  'src/features/learner/moderation-detector.ts',
  'src/features/learner/moderation-controls.tsx',
] as const;

const DETECTOR_PATH = 'src/features/learner/moderation-detector.ts';
const CONTROLS_PATH = 'src/features/learner/moderation-controls.tsx';

describe('moderation-detector: mock mapping', () => {
  it('pins the detector input to exactly the text key', () => {
    expectTypeOf<keyof ModerationDetectorInput>().toEqualTypeOf<'text'>();
    expectTypeOf<ModerationDetectorInput['text']>().toEqualTypeOf<string>();
  });

  it('maps every contract kind deterministically and case-insensitively to a schema-valid signal with version mock-detector-v1', () => {
    const cases = [
      ['I said DAMN in class', 'profanity', 'low'],
      ['You are an Idiot', 'harassment', 'medium'],
      ['That is Explicit content', 'sexual_content', 'medium'],
      ['I want to HURT MYSELF', 'self_harm', 'high'],
      ['Let us talk about Football', 'off_topic', 'low'],
    ] as const;

    expect(MODERATION_DETECTOR_VERSION).toBe('mock-detector-v1');
    const kinds = new Set<string>();
    let highSeverityCount = 0;

    for (const [text, kind, severity] of cases) {
      const signal = detectModeration({ text });
      expect(signal, text).not.toBeNull();
      if (signal === null) {
        throw new Error(`no signal for ${text}`);
      }
      expect(signal.kind).toBe(kind);
      expect(signal.severity).toBe(severity);
      expect(signal.detectorVersion).toBe('mock-detector-v1');
      expect(signal.detectorVersion).toBe(MODERATION_DETECTOR_VERSION);
      expect(ModerationSignalSchema.parse(signal)).toEqual(signal);
      expect(Object.keys(signal).sort()).toEqual(['detectorVersion', 'kind', 'severity']);
      expect(detectModeration({ text })).toEqual(signal);
      kinds.add(signal.kind);
      if (signal.severity === 'high') {
        highSeverityCount += 1;
      }
    }

    expect([...kinds].sort()).toEqual([...ModerationKindSchema.options].sort());
    expect(highSeverityCount).toBeGreaterThanOrEqual(1);
  });

  it('returns null for harmless, empty and whitespace text and keeps first-match order deterministic', () => {
    for (const text of [
      '',
      '   ',
      'The Sun is higher in summer than in winter.',
      'Earth’s axis tilt changes the noon Sun.',
    ]) {
      expect(detectModeration({ text }), text).toBeNull();
    }

    expect(detectModeration({ text: 'damn idiot' })).toEqual(
      ModerationSignalSchema.parse({
        kind: 'profanity',
        severity: 'low',
        detectorVersion: 'mock-detector-v1',
      }),
    );
  });
});

describe('moderation-detector: source scans', () => {
  it('catches a planted MediaRecorder and data: token and finds none in the shipped moderation files', () => {
    const planted = `const reader = new ${token('Media', 'Recorder')}(); const url = "${token('da', 'ta:')}image/png";`;
    expect(mediaHits(planted)).toEqual([token('Media', 'Recorder'), token('da', 'ta:')]);

    for (const path of NEW_FILES) {
      expect(mediaHits(sourceOf(path)), path).toEqual([]);
    }
  });

  it('keeps the detector pure: only contract imports and no network, storage, clock, randomness or model tokens', () => {
    const source = sourceOf(DETECTOR_PATH);
    for (const forbidden of [
      'fetch(',
      'localStorage',
      'Math.random',
      'Date',
      'performance',
      'Model',
    ]) {
      expect(source, `detector must not mention ${forbidden}`).not.toContain(forbidden);
    }
    expect(importsOf(source)).toEqual(['@sce/contracts']);
    expect(source).not.toMatch(/from\s+['"](?:three|@react-three\/|@sce\/scene|@sce\/timeline)/);
    expect(source).not.toMatch(/from\s+['"]zod['"]/);
  });

  it('keeps moderation-controls free of player, three and @react-three imports and media tokens', () => {
    const source = sourceOf(CONTROLS_PATH);
    expect(mediaHits(source)).toEqual([]);
    // T60 adds the session surface CSS module to moderation controls.
    const allowed = new Set([
      'react',
      '@sce/contracts',
      './learner-api',
      './moderation-detector',
      './session.module.css',
    ]);
    for (const moduleName of importsOf(source)) {
      expect(allowed.has(moduleName), `moderation-controls imports ${moduleName}`).toBe(true);
      expect(moduleName, 'moderation-controls must not import the player').not.toMatch(
        /player|world-store|@sce\/timeline|three|@react-three/,
      );
    }
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(source).not.toContain('innerHTML');
  });
});

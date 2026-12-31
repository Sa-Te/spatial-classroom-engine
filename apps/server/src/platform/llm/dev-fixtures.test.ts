import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CueSheetSchema,
  EvidencePacketSchema,
  LessonPlanSchema,
  NoteArtifactSchema,
  SceneSpecSchema,
  TutorAnswerSchema,
  type ZodType,
} from '@sce/contracts';
import { DEV_LLM_FIXTURES } from './dev-fixtures.js';
import { MockLlmProvider } from './mock.js';
import type { LlmTaskKind } from './provider.js';
import { MockTtsProvider } from '../tts/mock.js';

// The dev composition root's fixtures (docs/TECHNICAL_DESIGN.md §15): no
// database, no network, no provider key. These tests prove the fixtures parse
// at every caller's schema and remain grounded in the one research packet, so
// a local dev build and the P4 tutor/notes routes can reach their success states.

const KINDS: readonly LlmTaskKind[] = ['research', 'plan', 'compose', 'direct', 'tutor', 'notes'];

const SCHEMAS: Readonly<Record<LlmTaskKind, ZodType<unknown>>> = {
  research: EvidencePacketSchema,
  plan: LessonPlanSchema,
  compose: SceneSpecSchema,
  direct: CueSheetSchema,
  tutor: TutorAnswerSchema,
  notes: NoteArtifactSchema,
};

const SCHEMA_NAMES: Readonly<Record<LlmTaskKind, string>> = {
  research: 'EvidencePacketSchema',
  plan: 'LessonPlanSchema',
  compose: 'SceneSpecSchema',
  direct: 'CueSheetSchema',
  tutor: 'TutorAnswerSchema',
  notes: 'NoteArtifactSchema',
};

function request(kind: LlmTaskKind) {
  return { kind, promptVersion: 'dev-v1', user: `produce the ${kind} artefact` };
}

describe('dev LLM fixtures', () => {
  it('registers one schema-named fixture for every task kind', () => {
    expect(Object.keys(DEV_LLM_FIXTURES).sort()).toEqual([...KINDS].sort());

    for (const kind of KINDS) {
      const entry = DEV_LLM_FIXTURES[kind];
      expect(entry, `missing dev fixture for '${kind}'`).toBeDefined();
      if (entry === undefined) continue;
      expect(entry.schemaName).toBe(SCHEMA_NAMES[kind]);
      // Parsing is the same boundary the mock applies to untrusted model output.
      expect(() => SCHEMAS[kind].parse(entry.fixture)).not.toThrow();
    }
  });

  it('answers every kind through MockLlmProvider with schema-parsed data', async () => {
    const provider = new MockLlmProvider(DEV_LLM_FIXTURES);

    for (const kind of KINDS) {
      const answer = await provider.complete(request(kind), SCHEMAS[kind]);
      expect(answer.value).toEqual(SCHEMAS[kind].parse(answer.value));
    }

    expect(provider.calls.map((call) => call.kind)).toEqual(KINDS);
    expect(provider.calls.map((call) => call.schemaName)).toEqual(
      KINDS.map((kind) => SCHEMA_NAMES[kind]),
    );
  });

  it('grounds the plan, cue sheet, tutor answer and notes in the research packet', async () => {
    const packet = EvidencePacketSchema.parse(DEV_LLM_FIXTURES.research?.fixture);
    const plan = LessonPlanSchema.parse(DEV_LLM_FIXTURES.plan?.fixture);
    const scene = SceneSpecSchema.parse(DEV_LLM_FIXTURES.compose?.fixture);
    const sheet = CueSheetSchema.parse(DEV_LLM_FIXTURES.direct?.fixture);
    const tutor = TutorAnswerSchema.parse(DEV_LLM_FIXTURES.tutor?.fixture);
    const notes = NoteArtifactSchema.parse(DEV_LLM_FIXTURES.notes?.fixture);

    const packetClaimIds = new Set(packet.claims.map((claim) => claim.id));
    const packetSourceIds = new Set(packet.sources.map((source) => source.id));

    for (const brief of plan.scenes) {
      for (const claimId of brief.evidenceClaimIds) {
        expect(packetClaimIds.has(claimId), `plan cites missing claim '${claimId}'`).toBe(true);
      }
    }

    expect(sheet.sceneId).toBe(scene.sceneId);

    for (const claimId of tutor.groundedClaimIds) {
      expect(packetClaimIds.has(claimId), `tutor cites missing claim '${claimId}'`).toBe(true);
    }

    // Sum of utterance durations with the same mock TTS the dev server uses:
    // the lesson's stored durationMs is the stage's total before the tutor bound.
    const tts = new MockTtsProvider('withWordTimings');
    let lessonDurationMs = 0;
    for (const brief of plan.scenes) {
      const utterance = await tts.synthesise({
        utteranceId: `dev:${brief.index}`,
        text: brief.narrationText,
        voiceId: 'teacher.maya',
      });
      lessonDurationMs += utterance.durationMs;
    }
    expect(lessonDurationMs).toBe(3000);
    expect(tutor.resume.atMs).toBeGreaterThanOrEqual(0);
    expect(tutor.resume.atMs).toBeLessThanOrEqual(lessonDurationMs);

    for (const claim of notes.claims) {
      const packetClaim = packet.claims.find((candidate) => candidate.id === claim.claimId);
      expect(
        packetClaim,
        `notes claim '${claim.claimId}' is missing from the packet`,
      ).toBeDefined();
      expect(claim.text).toBe(packetClaim?.text);
    }
    for (const section of notes.sections) {
      for (const claimId of section.claimIds) {
        expect(packetClaimIds.has(claimId), `notes section cites '${claimId}'`).toBe(true);
      }
    }
    for (const source of notes.sources) {
      expect(packetSourceIds.has(source.id), `notes source '${source.id}' is missing`).toBe(true);
      expect(packet.sources.find((candidate) => candidate.id === source.id)).toEqual(source);
    }
  });

  it('still refuses a kind absent from a partial registry (no defaults inside the mock)', async () => {
    const provider = new MockLlmProvider({ ...DEV_LLM_FIXTURES, notes: undefined });

    await expect(provider.complete(request('notes'), NoteArtifactSchema)).rejects.toMatchObject({
      code: 'PROVIDER_NO_FIXTURE',
    });
    expect(provider.callCount).toBe(0);
  });

  it('wires the dev fixtures into the composition root instead of an empty registry', () => {
    const indexSource = readFileSync(new URL('../../index.ts', import.meta.url), 'utf8');

    expect(indexSource).toContain("from './platform/llm/dev-fixtures.js'");
    expect(indexSource).toMatch(/new MockLlmProvider\(\s*DEV_LLM_FIXTURES\s*\)/);
    expect(indexSource).not.toMatch(/new MockLlmProvider\(\s*\{\s*\}\s*\)/);
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  LessonPlanSchema,
  SceneSpecSchema,
  type AudienceProfile,
  type LessonPlan,
  type SceneSpec,
} from '@sce/contracts';

import { MockLlmProvider } from '../../platform/llm/mock.js';
import type { LlmUsage } from '../../platform/llm/provider.js';
import * as composerModule from './compose.js';
import { ComposerRefusal, runComposer, type ComposerDeps, type ComposerLlm } from './compose.js';

// No database and no clock: the composer returns scene specs and persists
// nothing, so this file runs with no fixture setup at all.

const MODEL = 'mock-compose-model-v1';
const PROMPT_VERSION = 'compose-v1';
const PROVIDER = 'mock';
const ZERO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, estimatedCost: '0.000000' };

const AUDIENCE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
};

const PLAN: LessonPlan = LessonPlanSchema.parse({
  schemaVersion: 1,
  id: 'plan-1',
  evidencePacketId: 'packet-1',
  topic: { id: 'topic-1', rawText: 'Why does Earth have seasons?' },
  audience: AUDIENCE,
  title: 'Why Earth has seasons',
  objective: 'Explain that axial tilt, not distance, causes the seasons.',
  estimatedMinutes: 8,
  arc: {
    setup: ['Seasons change; ask why.'],
    confrontation: ['Distance does not explain opposite seasons.'],
    resolution: ['Tilt changes the angle of sunlight.'],
  },
  scenes: [
    {
      index: 0,
      idea: 'Axial tilt is about 23.4 degrees',
      narrationText: 'Earth leans about twenty-three degrees, and that lean never changes.',
      evidenceClaimIds: ['c1'],
      participation: 'guess',
      durationTargetSec: 75,
    },
    {
      index: 1,
      idea: 'Tilt changes the angle of sunlight, not the distance',
      narrationText: 'In January the north leans away, so sunlight arrives at a shallow angle.',
      evidenceClaimIds: ['c2'],
      participation: 'watch',
      durationTargetSec: 70,
    },
    {
      index: 2,
      idea: 'The seasons come from tilt, not from distance',
      narrationText: 'Tilt, not distance, is what makes the seasons.',
      evidenceClaimIds: ['c1', 'c2'],
      participation: 'do',
      durationTargetSec: 80,
    },
  ],
});

type CapturedCall = {
  readonly kind: 'compose';
  readonly promptVersion: string;
  readonly user: string;
  readonly schema: unknown;
};

/** A valid scene whose id names the call, so the mapping is visible in the result. */
function sceneFor(callIndex: number): SceneSpec {
  return {
    schemaVersion: 1,
    sceneId: `scene-${callIndex}`,
    anchors: ['sun', 'earth'],
    objects: [],
    lights: [],
    manipulables: [],
  };
}

/**
 * A local fake port: it records the request and parses the answer with the
 * schema the composer hands in, which is how a real adapter behaves.
 */
function recordingLlm(
  answer: (callIndex: number) => SceneSpec,
  usageFor: (callIndex: number) => LlmUsage = () => ZERO_USAGE,
): {
  llm: ComposerLlm;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const llm: ComposerLlm = {
    async complete(request, schema) {
      calls.push({
        kind: request.kind,
        promptVersion: request.promptVersion,
        user: request.user,
        schema,
      });
      const callIndex = calls.length - 1;
      return { value: schema.parse(answer(callIndex)), usage: usageFor(callIndex) };
    },
  };
  return { llm, calls };
}

function depsFor(llm: ComposerLlm): ComposerDeps {
  return { llm, provider: PROVIDER, model: MODEL, promptVersion: PROMPT_VERSION };
}

// Read as text on purpose: the no-anchor-construction and no-db/no-tts/no-cue-sheet
// proofs are assertions about what this module contains, not about behaviour.
const COMPOSE_SOURCE = readFileSync(
  fileURLToPath(new URL('./compose.ts', import.meta.url)),
  'utf8',
);

const IMPORT_SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;

describe('runComposer', () => {
  it('issues one compose call per brief and returns one parsed scene per brief, in order', async () => {
    const { llm, calls } = recordingLlm((callIndex) => sceneFor(callIndex));

    const result = await runComposer(PLAN, AUDIENCE, depsFor(llm));

    // One call per brief, not one per lesson and not a reused answer.
    expect(calls).toHaveLength(3);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected scenes');
    expect(result.scenes).toHaveLength(3);
    // The sceneId names the call that produced it, so this array pins order:
    // ['scene-0', 'scene-1', 'scene-2'] is one-to-one with brief indices 0, 1, 2.
    expect(result.scenes.map((scene) => scene.sceneId)).toEqual(['scene-0', 'scene-1', 'scene-2']);
    // Parsed, not a bare copy: every returned spec re-parses against the contract.
    for (const scene of result.scenes) {
      expect(SceneSpecSchema.safeParse(scene).success).toBe(true);
    }
    // One provider call per brief, so `units` is the call count — the same fact
    // the director's per-scene rows sum back to.
    expect(result.provenance).toEqual({
      provider: PROVIDER,
      model: MODEL,
      promptVersion: PROMPT_VERSION,
      units: calls.length,
      estimatedCost: '0.000000',
    });

    for (const [position, call] of calls.entries()) {
      const brief = PLAN.scenes[position];
      if (brief === undefined) throw new Error(`no brief for call ${position}`);

      expect(call.kind).toBe('compose');
      expect(call.promptVersion).toBe(PROMPT_VERSION);
      // The real schema, not a looser stand-in: an unparsed spec cannot pass here.
      expect(call.schema).toBe(SceneSpecSchema);

      // This call's own brief, not the first brief repeated.
      expect(call.user).toContain(brief.idea);
      expect(call.user).toContain(brief.narrationText);
      expect(call.user).toContain(brief.evidenceClaimIds[0] ?? '');
      expect(call.user).toContain(brief.participation ?? '');
      expect(call.user).toContain(String(brief.durationTargetSec));

      // Audience drives terminology and pacing; a brief-only prompt would miss all four.
      expect(call.user).toContain(AUDIENCE.ageBand);
      expect(call.user).toContain(AUDIENCE.readingLevel);
      expect(call.user).toContain(AUDIENCE.priorKnowledge);
      expect(call.user).toContain(AUDIENCE.pace);
    }
  });

  it("sums every brief's estimatedCost into the stage provenance without float drift", async () => {
    // 0.1 + 0.2 + 0.06 in binary floating point is 0.36000000000000004; the
    // stage must sum in integer micro-dollars so the stored string is exact.
    const costs = ['0.100000', '0.200000', '0.060000'];
    const { llm } = recordingLlm(
      (callIndex) => sceneFor(callIndex),
      (callIndex) => ({
        inputTokens: 1,
        outputTokens: 1,
        estimatedCost: costs[callIndex] ?? '0.000000',
      }),
    );

    const result = await runComposer(PLAN, AUDIENCE, depsFor(llm));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected scenes');
    expect(result.provenance.estimatedCost).toBe('0.360000');
  });

  it('states the anchor-name rule with examples, non-empty anchors and manipulable ordering in every compose request', async () => {
    const { llm, calls } = recordingLlm((callIndex) => sceneFor(callIndex));

    const result = await runComposer(PLAN, AUDIENCE, depsFor(llm));

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(PLAN.scenes.length);
    const rules = [
      'Every anchor name is a short identifier-like name: lowercase ASCII letters and digits in dot-separated segments, at most 32 characters, no spaces, no colons, no claim ids and no sentences - for example sun, earth.axis, board.surface.',
      'The scene must declare at least one anchor: anchors is a non-empty list of those names.',
      'Anchor names must be unique: no name may appear twice in the anchors list.',
      'Every manipulable must satisfy min <= default <= max, with min <= max.',
    ];
    // Every brief's request, not just the first: a rule built once per stage
    // still has to survive each call.
    for (const call of calls) {
      for (const rule of rules) {
        expect(call.user, rule).toContain(rule);
      }
    }
  });

  it('throws on an estimatedCost that is not a decimal cost string, never summing garbage', async () => {
    const { llm } = recordingLlm(
      (callIndex) => sceneFor(callIndex),
      () => ({ inputTokens: 0, outputTokens: 0, estimatedCost: 'free' }),
    );

    await expect(runComposer(PLAN, AUDIENCE, depsFor(llm))).rejects.toThrow(/estimatedCost/);
  });

  it('refuses a scene spec that fails its schema as SCENE_INVALID, naming the brief index', async () => {
    // The first scene is fine; the second fails at the provider boundary, as a
    // real adapter reports a fixture that does not satisfy SceneSpecSchema.
    let callIndex = 0;
    const llm: ComposerLlm = {
      async complete(_request, schema) {
        const current = callIndex;
        callIndex += 1;
        if (current === 1) {
          throw Object.assign(new Error('the fixture does not satisfy SceneSpecSchema'), {
            code: 'PROVIDER_SCHEMA_MISMATCH',
          });
        }
        return { value: schema.parse(sceneFor(current)), usage: ZERO_USAGE };
      },
    };

    const result = await runComposer(PLAN, AUDIENCE, depsFor(llm));

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal).toBeInstanceOf(ComposerRefusal);
    expect(result.refusal.code).toBe('SCENE_INVALID');
    expect(result.refusal.briefIndex).toBe(1);
    expect(result.refusal.message).toContain('1');
  });

  it('rethrows a provider failure that is not a schema mismatch unchanged', async () => {
    // No fixture for 'compose': the mock refuses before any parse. Wrapping that
    // as SCENE_INVALID would hide a wiring fault as bad model data.
    const attempt = runComposer(PLAN, AUDIENCE, depsFor(new MockLlmProvider({})));

    await expect(attempt).rejects.toMatchObject({ code: 'PROVIDER_NO_FIXTURE' });
    await expect(attempt).rejects.not.toBeInstanceOf(ComposerRefusal);
  });

  it('invents no anchor: the returned anchors are the model fixture anchors', async () => {
    const { llm } = recordingLlm((callIndex) => sceneFor(callIndex));

    const result = await runComposer(PLAN, AUDIENCE, depsFor(llm));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected scenes');
    expect(result.scenes).toHaveLength(3);
    // §7's SceneBrief has no anchors field, so every name here came from the
    // model's own SceneSpec. Membership is the scene graph's check (T14).
    for (const scene of result.scenes) {
      expect(scene.anchors).toEqual(['sun', 'earth']);
    }
    expect(COMPOSE_SOURCE).not.toMatch(/anchors\s*(?:\.\s*push|=(?!=)|:)/);
  });

  it('imports no database, TTS or cue-sheet module', () => {
    const specifiers = [...COMPOSE_SOURCE.matchAll(IMPORT_SPECIFIER)].map(
      (match) => match[1] ?? '',
    );

    // A broken extractor would pass the assertion below for the wrong reason.
    expect(specifiers.length).toBeGreaterThan(0);
    const forbidden = specifiers.filter((specifier) =>
      /(^|\/)db(\/|$)|drizzle-orm|schema\.js|test-database|tts|cue-sheet/.test(specifier),
    );
    expect(forbidden).toEqual([]);
  });

  it('exposes exactly the refusal type and the one entry point', () => {
    expect(Object.keys(composerModule).sort()).toEqual(['ComposerRefusal', 'runComposer']);
  });
});

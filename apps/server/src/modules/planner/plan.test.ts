import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  EvidencePacketSchema,
  LessonPlanSchema,
  type AudienceProfile,
  type EvidencePacket,
  type LessonPlan,
  type TopicRef,
} from '@sce/contracts';

import { MockLlmProvider } from '../../platform/llm/mock.js';
import type { LlmUsage } from '../../platform/llm/provider.js';
import * as plannerModule from './plan.js';
import { PlanRefusal, runPlanner, type PlannerDeps, type PlannerLlm } from './plan.js';

// No database and no clock: the plan is returned, not persisted (T25 writes
// `lessons.plan`), so this file runs with no fixture setup at all.

const MODEL = 'mock-plan-model-v1';
const PROMPT_VERSION = 'plan-v1';
const PROVIDER = 'mock';
const ZERO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, estimatedCost: '0.000000' };

const TOPIC: TopicRef = { id: 'topic-1', rawText: 'Why does Earth have seasons?' };

const AUDIENCE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
};

/** Parsed by the real schema, so the packet is the only source of claims. */
const PACKET: EvidencePacket = EvidencePacketSchema.parse({
  schemaVersion: 1,
  id: 'packet-1',
  topic: TOPIC,
  researchedAt: '2026-12-01T00:00:00.000Z',
  claims: [
    {
      id: 'c1',
      text: "Earth's axis is tilted about 23.4 degrees, which causes the seasons.",
      numericValue: 23.4,
      unit: 'deg',
      websiteRefs: ['https://example.org/earth-tilt'],
      confidence: 'verified',
    },
    {
      id: 'c2',
      text: 'Axial tilt changes the angle of sunlight, not the distance to the Sun.',
      websiteRefs: ['https://example.org/seasons'],
      confidence: 'single-source',
    },
  ],
  sources: [
    {
      id: 's1',
      url: 'https://example.org/earth-tilt',
      title: 'Axial tilt',
      publisher: 'Example Observatory',
      retrievedAt: '2026-12-01T00:00:00.000Z',
      excerpt: "Earth's axis is tilted about 23.4 degrees from the orbital plane.",
    },
  ],
  misconceptions: [],
  unresolved: [],
});

const PLAN: LessonPlan = LessonPlanSchema.parse({
  schemaVersion: 1,
  id: 'plan-1',
  evidencePacketId: PACKET.id,
  topic: TOPIC,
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
  ],
});

type CapturedCall = {
  readonly kind: 'plan';
  readonly promptVersion: string;
  readonly system?: string;
  readonly user: string;
  readonly schema: unknown;
};

/**
 * A local fake port: it records the request and parses the answer with the
 * schema the planner hands in, which is how a real adapter behaves.
 */
function recordingLlm(
  answer: unknown,
  usage: LlmUsage = ZERO_USAGE,
): { llm: PlannerLlm; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const llm: PlannerLlm = {
    async complete(request, schema) {
      calls.push({
        kind: request.kind,
        promptVersion: request.promptVersion,
        system: request.system,
        user: request.user,
        schema,
      });
      return { value: schema.parse(answer), usage };
    },
  };
  return { llm, calls };
}

function depsFor(llm: PlannerLlm): PlannerDeps {
  return { llm, provider: PROVIDER, model: MODEL, promptVersion: PROMPT_VERSION };
}

// Read as text on purpose: the no-database and no-second-gate proofs are
// assertions about what this module imports and mentions, not about behaviour.
const PLAN_SOURCE = readFileSync(fileURLToPath(new URL('./plan.ts', import.meta.url)), 'utf8');

const IMPORT_SPECIFIER = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;

describe('runPlanner', () => {
  it('returns the schema-parsed plan when every cited claim is in the packet', async () => {
    const { llm } = recordingLlm(PLAN);

    const result = await runPlanner(PACKET, AUDIENCE, depsFor(llm));

    // Exact object: a refusal branch and a plan cannot both be present, and the
    // planner makes one provider call, so `units` is 1.
    expect(result).toEqual({
      ok: true,
      plan: PLAN,
      provenance: {
        provider: PROVIDER,
        model: MODEL,
        promptVersion: PROMPT_VERSION,
        units: 1,
        estimatedCost: '0.000000',
      },
    });
    if (!result.ok) throw new Error('expected a plan');
    // Parsed, not a bare copy: the port's schema is the boundary and its output
    // re-parses against the real contract.
    expect(LessonPlanSchema.safeParse(result.plan).success).toBe(true);
  });

  it("carries the provider usage's estimatedCost into provenance", async () => {
    const { llm } = recordingLlm(PLAN, {
      inputTokens: 100,
      outputTokens: 20,
      estimatedCost: '0.000054',
    });

    const result = await runPlanner(PACKET, AUDIENCE, depsFor(llm));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected a plan');
    expect(result.provenance.estimatedCost).toBe('0.000054');
  });

  it('sends kind plan, the prompt version, the topic, all four audience values and every claim id', async () => {
    const { llm, calls } = recordingLlm(PLAN);

    await runPlanner(PACKET, AUDIENCE, depsFor(llm));

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error('the planner made no provider call');

    expect(call.kind).toBe('plan');
    expect(call.promptVersion).toBe(PROMPT_VERSION);
    // The real schema, not a looser stand-in: an unparsed plan cannot pass here.
    expect(call.schema).toBe(LessonPlanSchema);

    // Audience drives terminology and pace; a topic-only prompt would miss all four.
    expect(call.user).toContain(TOPIC.rawText);
    expect(call.user).toContain(AUDIENCE.ageBand);
    expect(call.user).toContain(AUDIENCE.readingLevel);
    expect(call.user).toContain(AUDIENCE.priorKnowledge);
    expect(call.user).toContain(AUDIENCE.pace);

    // The citation gate requires packet claim ids, so the model must be shown
    // them: a topic-and-audience-only prompt produced invented ids in T79.
    for (const claim of PACKET.claims) {
      expect(call.user).toContain(JSON.stringify(claim.id));
    }
    // The grounding rule lives in `system`, apart from the packet data in `user`.
    const system = call.system ?? '';
    expect(system).toContain('evidenceClaimIds');
    expect(system.toLowerCase()).toContain('do not invent claim ids');
  });

  it('states the estimatedMinutes and durationTargetSec ranges in the system prompt', async () => {
    const { llm, calls } = recordingLlm(PLAN);

    await runPlanner(PACKET, AUDIENCE, depsFor(llm));

    const call = calls[0];
    if (call === undefined) throw new Error('the planner made no provider call');
    const system = call.system ?? '';
    const rules = [
      'estimatedMinutes is an integer from 5 to 12 inclusive.',
      "Each scene brief's durationTargetSec is an integer from 60 to 90 inclusive.",
      "Each scene brief's narrationText must be non-blank text.",
    ];
    // Each rule is stated verbatim: a rule dropped from the module-level
    // constant fails here, not silently at schema parse time.
    for (const rule of rules) {
      expect(system, rule).toContain(rule);
    }
  });

  it('sends every claim id of an eleven-claim packet and no claim the packet lacks', async () => {
    // T79's real packet carried eleven claims (c1..c11) and the plan cited
    // "claim-distance-not-cause-1"; a prompt with only a sample of ids, or none,
    // could still produce that failure.
    const manyClaimsPacket: EvidencePacket = EvidencePacketSchema.parse({
      ...PACKET,
      claims: Array.from({ length: 11 }, (_, index) => ({
        id: `c${index + 1}`,
        text: `Claim number ${index + 1} about the seasons.`,
        websiteRefs: ['https://example.org/seasons'],
        confidence: 'single-source',
      })),
    });
    const { llm, calls } = recordingLlm(PLAN);

    await runPlanner(manyClaimsPacket, AUDIENCE, depsFor(llm));

    const call = calls[0];
    if (call === undefined) throw new Error('the planner made no provider call');
    const match = /^Evidence packet claims: (.+)$/m.exec(call.user);
    if (match === null) throw new Error('the planner request carried no packet claims');
    const sent: unknown = JSON.parse(match[1] ?? '');

    // Exact equality: every id c1..c11 reaches the model and nothing outside
    // the packet is sent alongside them.
    expect(sent).toEqual(manyClaimsPacket.claims);
    expect(call.user).not.toContain('claim-distance-not-cause-1');
  });

  it('refuses a plan that fails LessonPlanSchema as PLAN_INVALID without throwing', async () => {
    const invalidPlan: Record<string, unknown> = { ...PLAN };
    delete invalidPlan.objective;
    const llm = new MockLlmProvider({
      plan: { fixture: invalidPlan, schemaName: 'LessonPlanSchema' },
    });

    const result = await runPlanner(PACKET, AUDIENCE, depsFor(llm));

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal).toBeInstanceOf(PlanRefusal);
    expect(result.refusal.code).toBe('PLAN_INVALID');
  });

  it('refuses a brief citing a claim the packet does not carry, naming the brief and the id', async () => {
    // The missing id sits in the second brief, so a gate that only checks the
    // first scene would return a plan here and fail this assertion.
    const planWithMissingClaim: LessonPlan = {
      ...PLAN,
      scenes: PLAN.scenes.map((brief, position) =>
        position === 1 ? { ...brief, evidenceClaimIds: ['c-missing'] } : brief,
      ),
    };
    const { llm } = recordingLlm(planWithMissingClaim);

    const result = await runPlanner(PACKET, AUDIENCE, depsFor(llm));

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal).toBeInstanceOf(PlanRefusal);
    expect(result.refusal.code).toBe('PLAN_CITATION_UNRESOLVED');
    expect(result.refusal.sceneIndex).toBe(1);
    expect(result.refusal.claimId).toBe('c-missing');
    expect(result.refusal.message).toContain('c-missing');
  });

  it('proves structurally that an empty-websiteRefs claim cannot reach a brief', async () => {
    // The packet schema, not the planner, is the gate: a claim with no refs
    // cannot be parsed, so no such claim can exist in a packet the planner reads.
    const claimWithNoRefs = {
      id: 'c-empty',
      text: 'Seasons are caused by distance from the Sun.',
      websiteRefs: [],
      confidence: 'contested' as const,
    };
    expect(
      EvidencePacketSchema.safeParse({ ...PACKET, claims: [...PACKET.claims, claimWithNoRefs] })
        .success,
    ).toBe(false);

    // And every id this plan cites is carried by the parsed packet. Non-empty,
    // so the proof is not vacuously true.
    const packetClaimIds = new Set(PACKET.claims.map((claim) => claim.id));
    const cited = PLAN.scenes.flatMap((brief) => brief.evidenceClaimIds);
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.filter((claimId) => !packetClaimIds.has(claimId))).toEqual([]);

    // No second empty-refs gate in the planner: the builder owns that runtime
    // refusal under `P2-DoD-2`.
    expect(PLAN_SOURCE).not.toContain('websiteRefs');
  });

  it('imports no database module; the plan is returned, not persisted', () => {
    const specifiers = [...PLAN_SOURCE.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? '');

    // A broken extractor would pass the assertion below for the wrong reason.
    expect(specifiers.length).toBeGreaterThan(0);
    const forbidden = specifiers.filter((specifier) =>
      /(^|\/)db(\/|$)|drizzle-orm|schema\.js|test-database/.test(specifier),
    );
    expect(forbidden).toEqual([]);
  });

  it('rethrows a provider failure that is not a schema mismatch unchanged', async () => {
    // No fixture for 'plan': the mock refuses before any parse. Wrapping that as
    // PLAN_INVALID would hide a wiring fault as bad model data.
    const attempt = runPlanner(PACKET, AUDIENCE, depsFor(new MockLlmProvider({})));

    await expect(attempt).rejects.toMatchObject({ code: 'PROVIDER_NO_FIXTURE' });
    await expect(attempt).rejects.not.toBeInstanceOf(PlanRefusal);
  });

  it('exposes exactly the refusal type and the one entry point', () => {
    expect(Object.keys(plannerModule).sort()).toEqual(['PlanRefusal', 'runPlanner']);
  });
});

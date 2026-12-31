import { describe, expect, it } from 'vitest';

import {
  EvidencePacketSchema,
  LessonPlanSchema,
  NoteArtifactSchema,
  SceneSpecSchema,
  TeacherViewSchema,
  TutorAnswerSchema,
  TutorQuestionSchema,
  type AudienceProfile,
  type EvidencePacket,
  type LessonPlan,
  type NoteArtifact,
  type SceneSpec,
  type Source,
  type TeacherView,
  type TopicRef,
  type TutorAnswer,
  type TutorQuestion,
  type ZodType,
} from '@sce/contracts';

import { runComposer } from '../composer/compose.js';
import { runNotes } from '../notes/notes.js';
import { runPlanner } from '../planner/plan.js';
import { runTutor } from '../tutor/tutor.js';

// Audience-propagation evidence for the four generation stages: plan, compose,
// tutor and notes (T52, P4-audience-claim). Research is excluded: it carries no
// AudienceProfile because it gathers evidence, not content (P4-audience-research).
//
// ageBand has a single legal value, "16+", under ADR 0010, so it is proved
// present in the payload and cannot be varied; the enum is deliberately not
// widened to make this evidence look complete (P4-audience-claim).
//
// The evidence is distinct captured request payloads, produced by a local
// recording LLM per stage; the mock provider's fixture registry is keyed by kind
// only (`Partial<Record<LlmTaskKind, LlmFixtureEntry>>`), so it cannot produce
// distinct outputs and no distinct-output claim is made (P4-audience-mock).
// Whether real content actually differs is P5's Tier 4 and is not claimed here.
//
// These variation legs complement, without duplicating, the existing presence
// assertions in: plan.test.ts "sends kind plan, the prompt version, the topic,
// all four audience values and every claim id"; compose.test.ts "issues one
// compose call per brief..." (its audience assertions); tutor.test.ts "sends
// kind tutor with the real schema, persona in system, and data in user";
// notes.test.ts "sends kind notes with the real schema, persona in system, and
// data in user".

const RESEARCHED_AT = '2026-12-01T00:00:00.000Z';
const GENERATED_AT = '2026-12-18T09:30:00.000Z';
const LESSON_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70';
const PACKET_ID = '1f2c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f71';
const ANSWER_ID = '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f72';
const LESSON_DURATION_MS = 420_000;

const BASE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
};

const ALTERNATIVE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'advanced',
  priorKnowledge: 'strong',
  pace: 'brisker',
};

const TOPIC: TopicRef = { id: 'topic-1', rawText: 'Why does Earth have seasons?' };
const CLAIM_TEXT = "Earth's axis is tilted about 23.4 degrees, which causes the seasons.";

const SOURCE: Source = {
  id: 's1',
  url: 'https://example.org/earth-tilt',
  title: 'Axial tilt',
  publisher: 'Example Observatory',
  retrievedAt: RESEARCHED_AT,
  excerpt: "Earth's axis is tilted about 23.4 degrees from the orbital plane.",
};

const PACKET: EvidencePacket = EvidencePacketSchema.parse({
  schemaVersion: 1,
  id: PACKET_ID,
  topic: TOPIC,
  researchedAt: RESEARCHED_AT,
  claims: [
    {
      id: 'c1',
      text: CLAIM_TEXT,
      numericValue: 23.4,
      unit: 'deg',
      websiteRefs: [SOURCE.url],
      confidence: 'verified',
    },
  ],
  sources: [SOURCE],
  misconceptions: [],
  unresolved: [],
});

const PLAN: LessonPlan = LessonPlanSchema.parse({
  schemaVersion: 1,
  id: 'plan-1',
  evidencePacketId: PACKET_ID,
  topic: TOPIC,
  audience: BASE,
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
  ],
});

const SCENE: SceneSpec = SceneSpecSchema.parse({
  schemaVersion: 1,
  sceneId: 'scene-0',
  anchors: ['sun', 'earth'],
  objects: [],
  lights: [],
  manipulables: [],
});

const TEACHER: TeacherView = TeacherViewSchema.parse({
  id: 'teacher.maya',
  displayName: 'Maya',
  archetype: 'warm Socratic explainer',
  voiceId: 'voice.maya',
  registerByAge: { '16+': 'You are Maya, a warm Socratic explainer for learners aged 16+.' },
  style: 'Warm, questioning tone; lead with a genuine question.',
  avatarRef: 'procedural.teacher.a',
});

const QUESTION: TutorQuestion = TutorQuestionSchema.parse({
  text: 'Why is it summer in July when Earth is farthest from the Sun?',
  atMs: 12_400,
});

const ANSWER: TutorAnswer = TutorAnswerSchema.parse({
  id: ANSWER_ID,
  answer: 'Earth’s tilt changes the angle of sunlight; distance from the Sun is not the cause.',
  groundedClaimIds: ['c1'],
  resume: { atMs: 12_400 },
});

const NOTE: NoteArtifact = NoteArtifactSchema.parse({
  schemaVersion: 1,
  lessonId: LESSON_ID,
  lessonVersion: 1,
  evidencePacketId: PACKET_ID,
  generatedAt: GENERATED_AT,
  title: 'Why Earth has seasons',
  topic: TOPIC.rawText,
  sections: [{ heading: 'Tilt shapes sunlight', claimIds: ['c1'] }],
  claims: [{ claimId: 'c1', text: CLAIM_TEXT }],
  sources: [SOURCE],
});

type CapturedRequest = {
  readonly kind: string;
  readonly promptVersion: string;
  readonly system?: string;
  readonly user: string;
};

/**
 * A local recording port: it captures the outgoing request and parses the
 * fixture with the schema the stage handed in, as a real adapter would.
 */
function recordingLlm<K extends string>(
  answer: unknown,
): {
  complete: <T>(
    request: { kind: K; promptVersion: string; system?: string; user: string },
    schema: ZodType<T>,
  ) => Promise<{
    readonly value: T;
    readonly usage: {
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly estimatedCost: string;
    };
  }>;
  calls: CapturedRequest[];
} {
  const calls: CapturedRequest[] = [];
  const complete = async <T>(
    request: { kind: K; promptVersion: string; system?: string; user: string },
    schema: ZodType<T>,
  ): Promise<{
    readonly value: T;
    readonly usage: {
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly estimatedCost: string;
    };
  }> => {
    calls.push({
      kind: request.kind,
      promptVersion: request.promptVersion,
      system: request.system,
      user: request.user,
    });
    return {
      value: schema.parse(answer),
      usage: { inputTokens: 0, outputTokens: 0, estimatedCost: '0.000000' },
    };
  };
  return { complete, calls };
}

type StageName = 'plan' | 'compose' | 'tutor' | 'notes';

interface StageEvidence {
  readonly name: StageName;
  capture(audience: AudienceProfile): Promise<CapturedRequest>;
}

function onlyCall(calls: readonly CapturedRequest[], stage: StageName): CapturedRequest {
  if (calls.length !== 1) {
    throw new Error(`${stage} made ${calls.length} provider calls; expected exactly one`);
  }
  const call = calls[0];
  if (call === undefined) throw new Error(`${stage} made no provider call`);
  return call;
}

const STAGES: readonly StageEvidence[] = [
  {
    name: 'plan',
    async capture(audience) {
      const { complete, calls } = recordingLlm<'plan'>(PLAN);
      const result = await runPlanner(PACKET, audience, {
        llm: { complete },
        provider: 'mock',
        model: 'mock-plan-model-v1',
        promptVersion: 'plan-v1',
      });
      if (!result.ok) throw new Error(`plan refused: ${result.refusal.code}`);
      return onlyCall(calls, 'plan');
    },
  },
  {
    name: 'compose',
    async capture(audience) {
      const { complete, calls } = recordingLlm<'compose'>(SCENE);
      const result = await runComposer(PLAN, audience, {
        llm: { complete },
        provider: 'mock',
        model: 'mock-compose-model-v1',
        promptVersion: 'compose-v1',
      });
      if (!result.ok) throw new Error(`compose refused: ${result.refusal.code}`);
      return onlyCall(calls, 'compose');
    },
  },
  {
    name: 'tutor',
    async capture(audience) {
      const { complete, calls } = recordingLlm<'tutor'>(ANSWER);
      const result = await runTutor(
        {
          question: QUESTION,
          lessonId: LESSON_ID,
          plan: PLAN,
          packet: PACKET,
          audience,
          teacher: TEACHER,
          lessonDurationMs: LESSON_DURATION_MS,
        },
        {
          llm: { complete },
          provider: 'mock',
          model: 'mock-tutor-model-v1',
          promptVersion: 'tutor-v1',
        },
      );
      if (!result.ok) throw new Error(`tutor refused: ${result.refusal.code}`);
      return onlyCall(calls, 'tutor');
    },
  },
  {
    name: 'notes',
    async capture(audience) {
      const { complete, calls } = recordingLlm<'notes'>(NOTE);
      const result = await runNotes(
        {
          lessonId: LESSON_ID,
          lessonVersion: 1,
          evidencePacketId: PACKET_ID,
          plan: PLAN,
          packet: PACKET,
          audience,
          teacher: TEACHER,
          topic: TOPIC.rawText,
          generatedAt: GENERATED_AT,
        },
        {
          llm: { complete },
          provider: 'mock',
          model: 'mock-notes-model-v1',
          promptVersion: 'notes-v1',
        },
      );
      if (!result.ok) throw new Error(`notes refused: ${result.refusal.code}`);
      return onlyCall(calls, 'notes');
    },
  },
];

const VARIATIONS: readonly { readonly field: 'readingLevel' | 'priorKnowledge' | 'pace' }[] = [
  { field: 'readingLevel' },
  { field: 'priorKnowledge' },
  { field: 'pace' },
];

describe('audience propagation across plan, compose, tutor and notes', () => {
  it('carries all four AudienceProfile values in each stage request', async () => {
    for (const stage of STAGES) {
      const request = await stage.capture(BASE);

      expect(request.user, `${stage.name}: ageBand must reach the payload`).toContain(BASE.ageBand);
      expect(request.user, `${stage.name}: readingLevel must reach the payload`).toContain(
        BASE.readingLevel,
      );
      expect(request.user, `${stage.name}: priorKnowledge must reach the payload`).toContain(
        BASE.priorKnowledge,
      );
      expect(request.user, `${stage.name}: pace must reach the payload`).toContain(BASE.pace);
    }
  });

  for (const stage of STAGES) {
    for (const { field } of VARIATIONS) {
      const alternative: AudienceProfile = {
        ...BASE,
        [field]: ALTERNATIVE[field],
      };

      it(`${stage.name}: changing ${field} to ${ALTERNATIVE[field]} changes the captured request`, async () => {
        const baseline = await stage.capture(BASE);
        const varied = await stage.capture(alternative);

        expect(
          varied.user,
          `${stage.name}: ${field} must change the captured request, not be a constant`,
        ).not.toBe(baseline.user);
      });
    }
  }

  for (const stage of STAGES) {
    it(`${stage.name}: two distinct audiences produce distinct captured requests`, async () => {
      const first = await stage.capture(BASE);
      const second = await stage.capture(ALTERNATIVE);

      expect(
        second,
        `${stage.name}: distinct audiences must not collapse to one captured request`,
      ).not.toEqual(first);
    });
  }
});

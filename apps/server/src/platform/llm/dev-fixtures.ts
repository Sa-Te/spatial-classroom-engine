import type {
  AudienceProfile,
  Claim,
  CueSheet,
  EvidencePacket,
  LessonPlan,
  NoteArtifact,
  SceneSpec,
  Source,
  TutorAnswer,
} from '@sce/contracts';
import type { LlmFixtureRegistry } from './mock.js';

/**
 * Deterministic fixtures for the local dev server. `MockLlmProvider` itself
 * ships no defaults (frozen decision `P2-mock-fixtures`); the composition root
 * supplies one answer per kind here, and every test supplies its own registry
 * the same way. Without this the dev server's first build fails honestly at
 * research with `RESEARCH_FAILED` (docs/TECHNICAL_DESIGN.md §15,
 * docs/GOTCHAS.md §3.10).
 *
 * The shapes are the seasons example the pipeline tests already prove; ids and
 * instants are fixed literals so two local runs produce identical artefacts.
 */

const TOPIC = 'Why does Earth have seasons?';
const AUDIENCE: AudienceProfile = {
  ageBand: '16+',
  readingLevel: 'intro',
  priorKnowledge: 'none',
  pace: 'standard',
};

/** Shared claim and source values so the plan, tutor and notes cite the same packet. */
const CLAIM_C1: Claim = {
  id: 'c1',
  text: 'Earth’s axis is tilted about 23.4 degrees.',
  numericValue: 23.4,
  unit: 'deg',
  websiteRefs: ['https://example.org/tilt'],
  confidence: 'verified',
};
const CLAIM_C2: Claim = {
  id: 'c2',
  text: 'The tilt points the same way throughout the orbit.',
  websiteRefs: ['https://example.org/tilt'],
  confidence: 'verified',
};
const SOURCE_S1: Source = {
  id: 's1',
  url: 'https://example.org/tilt',
  title: 'Axial tilt',
  publisher: 'Example Observatory',
  retrievedAt: '2024-01-01T00:00:00.000Z',
  excerpt: 'Earth’s axis is tilted about 23.4 degrees from the orbital plane.',
};

/** Research is re-pinned to the requested topic and instant by `runResearch`. */
const PACKET: EvidencePacket = {
  schemaVersion: 1,
  id: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: TOPIC },
  researchedAt: '2024-01-01T00:00:00.000Z',
  claims: [CLAIM_C1, CLAIM_C2],
  sources: [SOURCE_S1],
  misconceptions: [],
  unresolved: [],
};

/** Two briefs, so the pipeline composes and directs two scenes. */
const PLAN: LessonPlan = {
  schemaVersion: 1,
  id: 'plan-fixture-1',
  evidencePacketId: 'packet-fixture-1',
  topic: { id: 'packet-topic', rawText: TOPIC },
  audience: AUDIENCE,
  title: 'Why the seasons happen',
  objective: 'Explain that axial tilt, not distance, causes the seasons.',
  estimatedMinutes: 6,
  arc: {
    setup: ['Notice summer is hotter'],
    confrontation: ['Test the distance idea'],
    resolution: ['Tilt explains it'],
  },
  scenes: [
    {
      index: 0,
      idea: 'Earth leans',
      narrationText: 'Earth leans about twenty-three degrees.',
      evidenceClaimIds: ['c1'],
      participation: 'watch',
      durationTargetSec: 60,
    },
    {
      index: 1,
      idea: 'The lean never changes',
      narrationText: 'That lean stays fixed as Earth orbits.',
      evidenceClaimIds: ['c2'],
      participation: 'watch',
      durationTargetSec: 60,
    },
  ],
};

/** The composer returns the same scene spec for each brief in P2's one-fixture-per-kind mock. */
const SCENE: SceneSpec = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  anchors: ['earth', 'earth.patch', 'teacher.hand.right', 'sun'],
  objects: [],
  lights: [{ id: 'sun', kind: 'sun' }],
  manipulables: [],
};

/** Two word-anchored teacher cues (lookAt before point) plus one offset camera cue. */
const SHEET: CueSheet = {
  schemaVersion: 1,
  sceneId: 'seasons/s1',
  utterances: [],
  cues: [
    {
      id: 'c-look',
      track: 'teacher',
      primitive: 'teacher.lookAt',
      params: { target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 0 },
    },
    {
      id: 'c-point',
      track: 'teacher',
      primitive: 'teacher.point',
      params: { hand: 'right', target: 'earth.patch' },
      at: { utteranceId: 'seasons/s1:u1', wordIndex: 1 },
    },
    {
      id: 'c-camera',
      track: 'camera',
      primitive: 'camera.lockOff',
      params: { framing: 'wideSideProfile' },
      at: { offsetMs: 0 },
      motivation: 'hold the frame while the tilt is explained',
    },
  ],
};

/** Grounded in c1/c2; `resume.atMs` 0 is inside the lesson's resolved duration bound. */
const TUTOR_ANSWER: TutorAnswer = {
  id: '6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70',
  answer:
    'Earth’s axis is tilted about 23.4 degrees and points the same way throughout the orbit, so each hemisphere gets more direct sunlight at different times of year.',
  groundedClaimIds: ['c1', 'c2'],
  resume: { atMs: 0 },
};

/**
 * The notes service checks packet claim and source ids only and rewrites no
 * payload ids, so fixed valid uuids are acceptable for the P2/P4 mock artefact.
 */
const NOTE_ARTIFACT: NoteArtifact = {
  schemaVersion: 1,
  lessonId: '0b9a8c7d-6e5f-4a3b-9c2d-1e0f2a3b4c5d',
  lessonVersion: 1,
  evidencePacketId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  generatedAt: '2024-01-01T00:00:00.000Z',
  title: 'Why the seasons happen: study notes',
  topic: TOPIC,
  sections: [{ heading: 'Tilt drives the seasons', claimIds: ['c1', 'c2'] }],
  claims: [
    { claimId: CLAIM_C1.id, text: CLAIM_C1.text },
    { claimId: CLAIM_C2.id, text: CLAIM_C2.text },
  ],
  sources: [SOURCE_S1],
};

export const DEV_LLM_FIXTURES: LlmFixtureRegistry = {
  research: { fixture: PACKET, schemaName: 'EvidencePacketSchema' },
  plan: { fixture: PLAN, schemaName: 'LessonPlanSchema' },
  compose: { fixture: SCENE, schemaName: 'SceneSpecSchema' },
  direct: { fixture: SHEET, schemaName: 'CueSheetSchema' },
  tutor: { fixture: TUTOR_ANSWER, schemaName: 'TutorAnswerSchema' },
  notes: { fixture: NOTE_ARTIFACT, schemaName: 'NoteArtifactSchema' },
};

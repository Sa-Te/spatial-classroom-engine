export type { HealthResponse, HealthStatus } from './health.js';
export { ApiErrorSchema, type ApiError } from './errors.js';
export {
  ClaimSchema,
  EvidencePacketSchema,
  MisconceptionSchema,
  SourceSchema,
  TopicRefSchema,
  type Claim,
  type EvidencePacket,
  type Misconception,
  type Source,
  type TopicRef,
} from './evidence.js';
export {
  AudienceProfileSchema,
  LessonPlanSchema,
  SceneBriefSchema,
  type AudienceProfile,
  type LessonPlan,
  type SceneBrief,
} from './lesson.js';
export { SessionViewSchema, type SessionView } from './session-view.js';
export {
  LessonSceneViewSchema,
  LessonUtteranceViewSchema,
  LessonViewSchema,
  type LessonSceneView,
  type LessonUtteranceView,
  type LessonView,
} from './lesson-view.js';
export { BUILD_EVENT_STATES, BuildEventViewSchema, type BuildEventView } from './build-event.js';
export {
  LightSpecSchema,
  ManipulableSchema,
  SceneObjectSchema,
  SceneSpecSchema,
  type LightSpec,
  type Manipulable,
  type SceneObject,
  type SceneSpec,
} from './scene-spec.js';
export {
  CueSchema,
  CueSheetSchema,
  UtteranceScriptSchema,
  WordTimingSchema,
  type Cue,
  type CueSheet,
  type UtteranceScript,
  type WordTiming,
} from './cue-sheet.js';
export {
  CameraCutSchema,
  CameraFramingSchema,
  CameraLockOffSchema,
  PrimitiveIdSchema,
  TeacherLookAtSchema,
  TeacherPointSchema,
  type CameraCut,
  type CameraFraming,
  type CameraLockOff,
  type PrimitiveId,
  type TeacherLookAt,
  type TeacherPoint,
} from './primitives/index.js';
export { REGISTER_AGE_BAND, TeacherViewSchema, type TeacherView } from './teacher.js';
export {
  AgeGateAcceptanceSchema,
  ConsentViewSchema,
  type AgeGateAcceptance,
  type ConsentView,
} from './consent.js';
export {
  TutorAnswerSchema,
  TutorQuestionSchema,
  type TutorAnswer,
  type TutorQuestion,
} from './tutor.js';
export { NoteArtifactSchema, type NoteArtifact } from './note.js';
export { NoteViewSchema, type NoteView } from './note-view.js';
export {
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
} from './moderation.js';
export {
  AxisParameterSchema,
  LearnerEnableGrabSchema,
  LearnerHoldSilenceSchema,
  LightKeyFromSunSchema,
  PrimitiveTrackSchema,
  SceneAnimateParamSchema,
  SceneSetParamSchema,
  lookupPrimitive,
  primitiveRegistry,
  type AxisParameter,
  type LearnerEnableGrab,
  type LearnerHoldSilence,
  type LightKeyFromSun,
  type PrimitiveEntry,
  type PrimitiveLookup,
  type PrimitiveParams,
  type PrimitiveTrack,
  type SceneAnimateParam,
  type SceneSetParam,
} from './primitives/index.js';

// The schema type a provider port takes. Re-exported here because apps/server
// depends on @sce/contracts, not on zod, and the port must name ZodType<T>.
export type { ZodType } from 'zod';

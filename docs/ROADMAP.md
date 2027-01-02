# ROADMAP

> **DERIVED ROADMAP.** This roadmap is derived from `AGENTS.md`, `docs/TECHNICAL_DESIGN.md`, and `docs/adr/`. It is not a supplied plan. **Human sign-off is required before any P1 task may be added to `docs/TASKS.md`.** P1–P6 are complete (P6 closed 2026-12-20); P6V is complete (closed 2027-01-01); P6W is agreed (human, 2027-01-01); P7 is `status: not-started`, `agreed: pending-human`.

Phases are ordered by dependency. Each phase has a definition of done and a scope-cut rule: if a phase exceeds twice its effort estimate, cut scope — never extend the phase. P4V is signed between P4 and P5 (human, 2026-12-18); P5 is closed (2026-12-19), with its tasks T62 to T67, and P6 task numbering starts at T68. P6V is signed between P6 and P7 (human, 2026-12-31) with tasks T77–T79F; P6W is signed between P6V and P7 (human, 2027-01-01) with tasks T80–T86, and P7 numbering begins after P6W.

## P0 — Foundation

**Status:** complete  
**Agreed:** human  
**Objective:** a clean clone runs web and server, health endpoints report correctly, database-backed readiness is proven, and CI is green on a real PR.

**Closure:** Setup closed with merge commit history preserved; the pull request policy in `AGENTS.md` governs every later phase.

**In scope**
- pnpm workspace, TypeScript, Next.js web, Fastify server, shared `@sce/contracts`.
- PostgreSQL with Drizzle migrations and `/health/live` + `/health/ready`.
- CI check/test/build and the verified setup document.
- Canonical documentation, agent configuration, and project skills.

**Out of scope**
- Any P1 feature, lesson model, timeline resolver, or scene runtime.
- Multiplayer, media, PDF ingestion, video export, or brand assets.

**Dependencies:** none.

**Definition of done**
1. `pnpm install --frozen-lockfile` succeeds from a clean clone.
2. `pnpm dev` starts web on 3000 and server on 8081.
3. `curl -i http://localhost:8081/health/live` returns 200 with `{"status":"ok"}`.
4. `/health/ready` returns 200 only when PostgreSQL is reachable, and 503 when it is stopped.
5. `pnpm verify` exits 0.
6. `.github/workflows/ci.yml` passes on a real PR.
7. `docs/SETUP_AND_VERIFY.md` §17 verification matrix is satisfied except rows that belong to later phases.
8. ADR 0001 and ADR 0014 are present and link from the technical design.

**Evidence required to exit:** the command output for items 1–5, the GitHub Actions run URL for item 6, and a clean `git status` for the setup commit.

**Scope-cut rule:** if setup work expands, cut documentation polish and non-blocking CI caching first; never cut the health/readiness separation, the migration proof, or the fresh-clone check.

## P1 — Contracts and pure core

**Status:** complete  
**Agreed:** human, 2026-11-27; closed 2026-12-01  
**Objective:** freeze the shapes and pure logic that every later phase depends on: contracts, timeline resolution, scene graph, anchors, primitive registry, and the clock port.

### Frozen decisions (human, 2026-11-27)

Signed off with P1. These are decided. A later phase does not re-open them, does not soften them, and does not re-litigate them with alternatives. Reversing one requires an ADR that supersedes this record.

| ID | Decision |
| --- | --- |
| Q1 | PrimitiveId is a closed union of the 9 core primitive ids only. Deferred ids are absent from the type. |
| Q2 | Primitive id strings are dotted, for example teacher.point. |
| Q3 | Cue.params is a discriminated union keyed on primitive id. ADR 0016 and TECHNICAL_DESIGN section 8.2 change in the same pull request as the code. |
| Q4 | The camera framing enum is exactly: wideSideProfile, mediumFront, closeUpFace, wideHighAngle, overShoulderBoard. |
| Q5 | sunSide is dropped. It is derived from keyFromSun. |
| Q6 | WordTiming is { word: string; startMs: number; endMs: number }. wordIndex is the array position and is never stored. |
| Q7 | camera pushIn.from/to, pullOut.to and cut.to are deferred to P3. |
| Q8 | The validator rejects a camera.* primitive id on a teacher track. |
| Q9 | scene.setParam takes effect at atMs and holds until the next cue touching the same parameter. A second setParam inside that window with no intervening animateParam is rejected. |
| Q10 | Manipulable.parameter is a closed set of axisTiltDeg, orbitSpeed and sunElevationDeg. A scene declares which of them it exposes. |
| Q11 | light.keyFromSun accepts 1 to 90 inclusive and rejects 0. The shadow clamp constant belongs to the P3 physics helper and is documented there. |
| Q12 | camera.orbitArc.degrees sign convention and bound are deferred to P3. |
| S1 | P1 asserts entriesDueAt(timeline, atMs) over resolved entries, not world state. The world.teacher.pointTarget assertion belongs to P3. |
| S2 | P1 keeps src-only package exports. Package builds become the first P2 task. |
| OPEN-7 | The ten anchor names are signed as the v1 asset contract: sun, earth, earth.axis, earth.patch, teacher.root, teacher.hand.left, teacher.hand.right, teacher.eyes, learner.camera, board.surface. Rig, clip and LOD conventions are deferred to P3. |
| PR policy | "One phase per pull request" means never mix two phases in one pull request. Within P1, one task per pull request, unless two adjacent tasks cannot be split because they change the same file's public shape in the same step — then the reason is stated in the pull-request body. Every pull request states its own revert story. |
| T4-Q1 | SceneObject in P1 is a thin envelope: id and kind. Per-kind payload (radius, endpoints, text, image reference) lands in P3 with the renderer that consumes it. |
| T4-Q2 | light.keyFromSun owns sunElevationDeg. LightSpec carries identity only. The design must not have two authoring sites for one number. |
| T4-Q3 | The anchors schema accepts any non-empty string array. Unknown anchor names are rejected at scene-graph load in T14, not by the schema, because a schema could only pin the signed ten if every scene used all ten. |
| T4-Q4 | Manipulable.unit is a non-empty string, not a closed enum. Its three values in use are not pinned in tests because the design never states the unit of orbitSpeed. |
| T4-shape | SceneObject, LightSpec and Manipulable are strict schemas: an unknown key is a parse failure, so absence of a field is testable. Relaxing strictness later requires an ADR. |
| T4-units | Vec3 and src/units.ts move with the first real transform, which arrives in P3 with the glTF asset. |
| ADR-renumber | ADR 0015 records the minimal scene-identity decision. The discriminated-union change to Cue.params becomes ADR 0016 at T6. |

The ten anchor names in OPEN-7 are frozen because renaming an anchor is a breaking change requiring an ADR (`AGENTS.md` §1.7.3; `docs/TECHNICAL_DESIGN.md` §11), so signing them now costs nothing and prevents an invented set later.

Q7 and Q12 are deliberately unanswered. They are deferred scope, not decisions, and a later phase must not treat them as settled.

Amended 2026-11-27 after T1: T1 shipped as its own pull request (`3e977bd`), not inside a bundled first pull request. The six-pull-request sketch in the original sign-off is superseded by the one-task-per-pull-request rule above. The phase scope and every definition of done are unchanged.

`LessonPlan` gained `topic: TopicRef` at T6B under ADR 0016, together with the discriminated-union change to `Cue.params`. The pre-T6B shape — `evidencePacketId` and no `topic` — is superseded; the P1 shape is now final.

T6B follows T7 on purpose. The discriminated union for `Cue.params` needs all nine core parameter schemas to be exhaustive: camera and teacher land in T6, scene, light and learner in T7. T6B then carries ADR 0016, the union, `LessonPlan.topic: TopicRef`, and the cue-sheet test updates. This ordering is deliberate; do not renumber it to look tidy.

**In scope**
- Zod schemas and inferred types in `packages/contracts` for `EvidencePacket`, `LessonPlan`, `SceneSpec`, `CueSheet`, `PrimitiveId`, and API error shapes. [DERIVED: docs/TECHNICAL_DESIGN.md §5, §6, §7, §8, §9, §14]
- Pure `packages/timeline`: `Clock`, `resolve`, `Timeline`, `TimelineEntry`, ordering rules, and drift reporting. [DERIVED: docs/TECHNICAL_DESIGN.md §10; docs/adr/0003-pure-timeline-resolver.md]
- Pure `packages/scene`: scene graph, anchors, primitive registry, validators, and physics helpers. [DERIVED: docs/TECHNICAL_DESIGN.md §4, §9, §11, §12]
- Coordinate and unit convention from ADR 0007.
- Provider ports and deterministic mocks from ADR 0008 where a later phase needs them.

**Out of scope**
- The server pipeline, React UI, player, camera director, and lesson content.
- Any provider implementation beyond a mock.
- Any primitive not needed by the first golden scene.

**Dependencies:** P0.

**Definition of done**
1. `packages/contracts` exports the schemas in the technical design, and `pnpm typecheck` passes.
2. `resolve` is pure: no `Date.now()`, `performance.now()`, `fetch`, `fs`, or randomness in `packages/timeline`.
3. A `ManualClock` test proves two reads without advancement are equal and advancing by 500 returns exactly 500 more.
4. A resolver test asserts state at three named instants and a negative case for a missing anchor, unknown primitive, NaN/Infinity, and out-of-order word timings.
5. `packages/timeline` and `packages/scene` tests run under plain Node with no jsdom; `pnpm test` passes.
6. ADR 0003, 0004, 0006, 0007, and 0008 are present and accepted.
7. `docs/TECHNICAL_DESIGN.md` §4–§11 reflects the shipped contracts.

**Evidence required to exit:** `pnpm verify`, the named test files and test names, the purity check output, and links to the accepted ADRs.

### Exit evidence (human, 2026-12-01)

P1 closed on 2026-12-01. Each item is recorded against what satisfied it. The two items marked **amended** were read differently from their original wording during the phase; the amendment is named rather than hidden.

| # | Definition of done | Evidence |
| --- | --- | --- |
| 1 | `packages/contracts` exports the schemas in the technical design, and `pnpm typecheck` passes. | `packages/contracts/src/index.ts` re-exports the health, error, evidence, lesson, cue-sheet, scene-spec and primitive schemas; `pnpm typecheck` runs `tsc --noEmit` in all five projects and is green on the P1 close commit. |
| 2 | `resolve` is pure: no `Date.now()`, `performance.now()`, `fetch`, `fs`, or randomness in `packages/timeline`. **Amended:** read as the scanned production source, because the purity guard's own test must import `node:fs` to read it (T8). | `packages/timeline/src/purity.test.ts` scans `src/**/*.ts` minus `*.test.ts` for all five patterns and asserts the scan is non-empty; the guard was demonstrated failing on a temporary violation in `clock.ts` (T8), `timeline.ts` (T9), `fallback.ts` (T11) and `drift.ts` (T13), then green after removal. |
| 3 | A `ManualClock` test proves two reads without advancement are equal and advancing by 500 returns exactly 500 more. | `packages/timeline/src/clock.test.ts`: `starts at zero and reads the same value twice without advancement`, and `advance(500) returns exactly 500 and leaves now() at exactly 500`. |
| 4 | A resolver test asserts state at three named instants and a negative case for a missing anchor, unknown primitive, NaN/Infinity, and out-of-order word timings. **Amended by S1:** "state" became `entriesDueAt` over resolved entries; the unknown-primitive and non-finite cases are refused at the parse boundary, and anchor existence belongs to `validateCues`. | `packages/timeline/src/reference.test.ts` asserts `[]` at 0 ms, six cue ids at 6,200 ms and twelve at 12,000 ms; `packages/contracts/src/cue-sheet.test.ts` proves an unknown primitive and a mismatched params shape are parse failures; the non-finite number is refused by `z.number()` itself (established against zod 4.6.7 at T4, and not re-tested per `AGENTS.md` §1.10.2); `packages/timeline/src/resolve.test.ts` proves out-of-order and overlapping timings are refused; `packages/scene/src/validate.test.ts` proves an anchor outside the graph is refused. |
| 5 | `packages/timeline` and `packages/scene` tests run under plain Node with no jsdom; `pnpm test` passes. | Both packages carry a `purity.test.ts` asserting `typeof window === 'undefined'`; the scene guard was demonstrated failing on a temporary violation in `graph.ts` (T14); `pnpm test` runs timeline and scene under the node environment and is green on the P1 close commit. |
| 6 | ADR 0003, 0004, 0006, 0007, and 0008 are present and accepted. | All five are in `docs/adr/` with `Status: Accepted`; ADR 0015 and 0016 were added during the phase for the scene-identity and cue-params decisions. |
| 7 | `docs/TECHNICAL_DESIGN.md` §4–§11 reflects the shipped contracts. | Consistency pass on 2026-12-01, listed in the pull request: §4's package table places the primitive registry in `packages/contracts` and marks the player, camera interpolation and physics helpers as P3; §5 records that `Utterance` is a P2 shape and names `UtteranceMeasurement` as the shipped timing shape; §7's `estimatedMinutes` comment matches the single 5–12 range; §9's `setParam` and `enableGrab` validation cells name the checks T15 shipped. |

**Scope-cut rule:** cut primitive coverage to the smallest set that supports one hand-authored reference scene; never cut purity, anchor validation, or the timeline contract.

## P2 — Lesson authoring pipeline

**Status:** complete  
**Agreed:** human, 2026-12-01; closed 2026-12-05  
**Objective:** turn a topic and audience profile into a persisted, validated lesson through the documented pipeline.

### Frozen decisions (human, 2026-12-01)

Signed off with P2. These are decided. A later task does not re-open them, does not soften them, and does not re-litigate them with alternatives.

| ID | Decision |
| --- | --- |
| P2-DoD-1 | Definition of done item 1 is amended to: a mock-provider run from a topic and AudienceProfile produces one EvidencePacket, one LessonPlan, one SceneSpec per scene and one CueSheet per scene, all persisted in PostgreSQL, with at least two scenes and the scene count derived from the plan rather than hardcoded. |
| P2-DoD-2 | Item 2 is amended to: a claim with empty websiteRefs is refused by the builder at the pipeline boundary with a named code, asserted through the pipeline rather than through a directly called helper. |
| P2-DoD-3 | Item 3 is amended to: the SSE endpoint delivers queued, researching, planning, composing, directing, validating, ready and failed in order, asserted from a captured stream, and replays after reconnect from stored events. |
| P2-DoD-4 | Item 4 is amended to: each response body is parsed by its contract schema inside the test, and each error asserts its stable code. |
| P2-DoD-6 | Item 6 is amended to: pnpm test and pnpm verify pass without a real provider key, and the mock was called once per stage with the expected schema. |
| P2-DoD-7 | Item 7 is amended to: TECHNICAL_DESIGN section 13 to 15 is updated in the same pull request that changes a persisted shape or the pipeline order. |
| P2-build | Packages build with tsc to dist. Each of contracts, timeline and scene gains tsconfig.build.json, a build script, and an exports map pointing at dist with types. scene keeps ./graph and ./validate subpaths. Root build runs build:packages before the apps, and typecheck and test run build:packages first. No bundler, no project references, no new dependency. |
| P2-ports | Provider ports live in apps/server/src/platform/{llm,tts}/ and no module outside platform imports them, with one exception: the composition root apps/server/src/index.ts assembles the adapters. Mocks return schema-parsed fixtures and record every call with kind, promptVersion and count. The TTS mock has two modes, with word timings and with wordTimings null plus a measured duration, so both the exact and the approximate resolver paths are exercised without a provider. |
| P2-tables | P2 adds sessions, topics, evidence_packets, lessons, scenes, utterances, cost_entries and build_events. build_events is added beyond the data model because SSE must replay after reconnect, and an in-memory queue cannot. |
| P2-schema-gaps | lessons and scenes gain schema_version int. cost_entries gains artefact_kind text and artefact_id uuid, so TECHNICAL_DESIGN 13.1's provenance requirement is checkable by a join. |
| P2-versioning | A rebuild inserts a new lessons row with version = max(version) + 1 per session, unique on (session_id, version). A shipped row is never mutated, so a built lesson stays reproducible. |
| P2-orchestration | One builder function with an explicit table of stage functions, each (state) => next state, persisting before it returns. No event bus, no framework: a reviewer must be able to read it top to bottom. |
| P2-cost | P2 spends nothing. The mock reports units and a zero cost, and the ledger is exercised end to end. A real adapter may be added behind the port later without touching the pipeline. |
| OPEN-1 | Resolved: no free TTS returns per-word boundaries, so the proportional fallback is the permanent path for free engines and is not a temporary measure. A paid provider that returns timestamps may be added behind TtsProvider later, with no change to the resolver. P2 therefore ships the port and the mock only. |
| P2-db | From T19 onward every test that touches the database uses 127.0.0.1 rather than localhost, and fails loudly with a named error when the database is unreachable. A skipped database test is treated as a failed one. |
| P2-utterance | Utterance is { utteranceId, durationMs, wordTimings: WordTiming[] \| null }. It carries no audio field in P2: nothing consumes audio before P3's player, and a nullable audio placeholder would be an invented field later phases must work around. Its shape matches UtteranceMeasurement so a TTS result feeds ResolveInput.utterances without an adapter. |
| P2-mock-fixtures | The LLM mock ships no default fixtures. It is constructed with a fixture registry, parses each fixture against the schema the caller passes, and refuses with a named code when a kind has no fixture. T18 therefore invents no product data; T21 onward supply the real fixtures. |

**Recorded correction (2026-12-02).** The `P2-utterance` row omits `startMs`, but `ResolveInput.utterances` values are `UtteranceMeasurement` (`docs/TECHNICAL_DESIGN.md` §10.2), which has it. Without `startMs` the row's "no adapter" claim is false and T18's type-level compatibility test cannot pass, so `Utterance` carries `startMs` and the TTS mock returns `0` for it. The row's prohibition stands: no audio field.

**Recorded correction (2026-12-05, human).** The `P2-ports` row's "nothing outside platform imports them" is amended: the composition root `apps/server/src/index.ts` may import the adapters, because that is where the object graph is assembled. Modules may still not import `platform/`; only the root is exempt, and the boundary scan asserts exactly that.

**In scope**
- Server modules: `session`, `research`, `planner`, `composer`, `director`, `validator`, `builder`, and `cost`. [DERIVED: docs/TECHNICAL_DESIGN.md §3.2]
- Immutable `EvidencePacket` creation and versioning. [DERIVED: docs/TECHNICAL_DESIGN.md §6]
- `LessonPlan`, `SceneSpec`, and `CueSheet` production. [DERIVED: docs/TECHNICAL_DESIGN.md §7, §8]
- Pipeline states and progress events. [DERIVED: docs/TECHNICAL_DESIGN.md §15]
- Session/build/lesson HTTP endpoints and typed errors. [DERIVED: docs/TECHNICAL_DESIGN.md §14]
- Persistence in the tables named in the data model. [DERIVED: docs/TECHNICAL_DESIGN.md §13]

**Out of scope**
- The browser player, camera direction runtime, interaction, Q&A, notes, moderation, and release hardening.
- Live search beyond the chosen V1 answer to `OPEN-4`.
- Materials, PDF ingestion, courses, rooms, and pgvector.

**Dependencies:** P1.

**Definition of done**
1. Starting from a topic and `AudienceProfile`, a mock-provider run produces one `EvidencePacket`, one `LessonPlan`, one `SceneSpec` per scene, and one `CueSheet` per scene, persisted in PostgreSQL.
2. A claim with empty `websiteRefs` cannot enter a lesson, and an unresolved citation fails the build path.
3. The pipeline emits `queued`, `researching`, `planning`, `composing`, `directing`, `validating`, `ready`, or `failed`.
4. `POST /api/v1/sessions`, `POST /api/v1/sessions/:id/build`, `GET /api/v1/sessions/:id/build/events`, and `GET /api/v1/sessions/:id/lesson` have typed tests.
5. A failed validation names the scene, cue, and rule violated.
6. `pnpm test` and `pnpm verify` pass without a real provider key.
7. `docs/TECHNICAL_DESIGN.md` §13–§15 is updated if the pipeline order or persisted shapes change.

**Evidence required to exit:** a recorded mock-provider pipeline test, database rows for each artefact, SSE event capture, and `pnpm verify`.

**Scope-cut rule:** cut live search and non-essential progress events first; never cut the evidence packet, citation failure, persistence, or typed error shape.

### Exit evidence (human, 2026-12-05)

Closed against the `P2-DoD-*` amendments signed with the phase. Item 1 and item 6 are the two the exit test most directly amends — the test requires at least two scenes with the scene count derived from the plan, and proves the mock was called once per stage with the expected schema. Items 2, 3, 4 and 7 are also met in their amended wording; item 5 was not amended.

| # | Definition of done | Evidence |
| --- | --- | --- |
| 1 | **Amended by `P2-DoD-1`:** a mock-provider run produces one EvidencePacket, one LessonPlan, one SceneSpec per scene and one CueSheet per scene, persisted in PostgreSQL, with at least two scenes and the scene count derived from the plan. | `apps/server/src/pipeline.e2e.test.ts` happy path: one packet, one lesson, two scene specs, two cue sheets; scene count is `PLAN.scenes.length` (2); `cost_entries` is `2 + 2 * sceneCount`; the eight tables are read directly. |
| 2 | **Amended by `P2-DoD-2`:** a claim with empty websiteRefs is refused at the pipeline boundary with a named code, and an unresolved citation fails the build. | `research.test.ts` empty websiteRefs → `EVIDENCE_INVALID` with 0 rows; `plan.test.ts` `PLAN_CITATION_UNRESOLVED`; the e2e failed-build stream ends `RESEARCH_FAILED`. |
| 3 | **Amended by `P2-DoD-3`:** the SSE endpoint delivers queued, researching, planning, composing, directing, validating, ready and failed in order from a captured stream, and replays after reconnect. | `pipeline.e2e.test.ts` seven-state stream and failed stream; `event-stream.test.ts` replay by `Last-Event-ID` and `?afterSeq`. |
| 4 | **Amended by `P2-DoD-4`:** each response body is parsed by its contract schema inside the test, and each error asserts its stable code. | `pipeline.e2e.test.ts` parses `SessionViewSchema`, `BuildEventViewSchema`, `LessonViewSchema`; `ApiErrorSchema` in the session/build/lesson tests. |
| 5 | A failed validation names the scene, cue and rule violated. | `validate.test.ts` problems carry `sceneId`/`cueId`/`code`/`detail`; `builder.test.ts` `VALIDATION_FAILED` payload asserts scene, cue and rule. |
| 6 | **Amended by `P2-DoD-6`:** `pnpm test` and `pnpm verify` pass without a real provider key, and the mock was called once per stage with the expected schema. | `pipeline.e2e.test.ts` no-key proof and exact mock call/schema log; `pnpm verify` exit 0; CI green. |
| 7 | **Amended by `P2-DoD-7`:** `TECHNICAL_DESIGN.md` §13–§15 is updated in the same PR as a persisted-shape or pipeline-order change. | T25A §13/§15, T25B §14/§15, T26A §13.1/§17, T26B §13/§14, and this close's §13–§15 consistency pass. |

**Evidence required to exit:** the recorded mock-provider pipeline test (`apps/server/src/pipeline.e2e.test.ts`), the eight table rows it reads, the SSE capture, and `pnpm verify`.

## P3 — Deterministic playback and scene runtime

**Status:** complete  
**Agreed:** human, 2026-12-05; closed 2026-12-16  
**Objective:** perform a validated cue sheet deterministically in the browser, with camera direction, teacher deixis, manipulable parameters, and physics-derived shadows.

### Frozen decisions (human, 2026-12-05)

| ID | Decision |
| --- | --- |
| P3-visual-proof | A rendered frame is proved by two layers and neither alone suffices. (a) Blocking in CI: a state assertion at the named instants. (b) Sign-off: a headless Playwright screenshot of the golden lesson at two named instants, compared to a committed golden image with a small pixel tolerance, reviewed by a human once. A state assertion cannot prove pixels; a screenshot cannot prove a shadow is derived rather than a fake. |
| P3-browser | Both layers run on headless Chromium in CI. P3 makes no frame-rate claim: the 30 fps floor and its reference device are OPEN-11 and belong to P6. P3 records the intended device in §19 without gating on it. |
| P3-drift | DoD 2 is playback-versus-resolved, not resolved-versus-intended. The existing computeDrift stays as the resolver report and does not satisfy DoD 2. A browser harness records appliedAtMs per entry and reports { cueId, intendedMs, appliedAtMs, driftMs }; the two numbers are reported separately so a resolver regression and a frame-budget regression cannot hide behind each other. |
| OPEN-2 | Resolved: the playback drift ceiling is 50 ms worst case, measured in the browser from the intended entry time to the frame that applied it. The build fails above it. Rationale: one frame at 20 fps, ~1.5 frames at 30 fps, against word durations of 200–300 ms. Exact cues have no resolver drift; approximate cues are reported separately. |
| OPEN-8 | Resolved: hand tracking ships behind a flag, default off, with no camera permission at load and no MediaPipe dependency in P3. P4 owns the feature. |
| OPEN-7-rig | Resolved for P3: a procedural rig exposing the ten signed anchors as named empty Object3Ds. Humanoid, metres, +Y up, root at the feet, hands as IK targets, eyes at the head. lookAt and point are procedural constraints, not baked clips. The anchor contract is the names, not an asset's bone names. LOD conventions defer to P6. Record the asset licence before any mesh lands. |
| P3-dod-3-4 | DoD items 3 and 4 are already satisfied by P1's validators (T14/T15 for anchors and unknown primitives, T12 for deixis order). P3 therefore adds a playback-time obligation instead: the player must refuse to apply an entry the validator would reject, proved by feeding a deliberately invalid sheet to the player and asserting a typed PlayerError naming the cue and primitive. Ticking the P1 tests is not P3 evidence. |
| P3-dod-1 | DoD 1 means the golden lesson plays from the stored cue sheet with the state asserted at three named instants AND one screenshot at a named instant. "Plays" without a captured frame is not evidence. |
| P3-dod-5 | DoD 5 means the manipulable changes WorldState AND shadowLengthM recomputes from the light via the documented formula, asserted numerically, with the screenshot as the visual witness. A store value alone is not evidence. |
| P3-camera-scope | T34 (pushIn, orbitArc, pullOut) and T35 (diveThrough) are cut from P3. The golden lesson uses only the nine core ids; the phase's own scope-cut rule cuts camera primitives it does not use; and each addition needs a contract change, an ADR and a golden test. PrimitiveId stays closed at nine for P3. DiveThrough's reference implementation moves to P4. |
| P3-tasks | P3 is ten tasks: T28, T29, T30, T31, T32, T32B, T33, T36, T37, T38. T32B was split from T32 so the teacher's deixis rendering has its own golden. The T34/T35 numbers are retired, not reused. |
| P3-concurrency | One writer at a time. The coder is the only writing agent and exactly one task is in flight. Read-only agents — reviewer, judge, investigation subagents — may run concurrently with a writer because they modify neither the tree nor the database. Two reasons: a shared working tree makes concurrent writers produce stacked branches whose diffs contain each other's uncommitted files, and sce_test is reset by six destructive files serialised by fileParallelism: false, so concurrent database runs corrupt each other. One safe overlap: the judge may review a merged commit while the coder begins the next task on a fresh branch. |
| P3-render-deps | P3 adds three and @react-three/fiber to apps/web, plus @types/three as a type-only devDependency because three@0.187 ships no declarations (human-approved exception, 2026-12-09). drei is not added: it is the largest optional surface and nothing in the reference scene needs it. Any later drei addition needs a stated need and a lockfile review. This is the first external-package addition since P2, so the lockfile change is web-importer-only with the two runtime packages, the type-only @types/three, and their own transitives; no other direct package. |
| P3-render-test | A Three.js scene cannot render in jsdom without a WebGL context, and faking one tests the fake. T32 therefore proves its output as data: the anchor map and the scene description are pure values with their own tests. Pixels are T38's, per P3-visual-proof. No WebGL mock is added to apps/web. |
| P3-teacher-aim | Teacher deixis rendering is T32B, not T32. T32 renders the room and reads world state into props; T32B turns lookTarget and pointTarget into head orientation and arm direction, with its own golden. The phase's visual claim depends on T32B, so it must not be folded into a 300-line renderer task. |
| P3-aim-data | Head and hand aim are computed as pure data: aimFrom(world, anchorPositions) returns head yaw and pitch in degrees plus an arm direction unit vector, with no Three.js type in its signature. The renderer applies the result. This is the same seam as P3-render-test: the pure layer is where the proof lives because nothing else is testable in jsdom. |
| P3-aim-null | lookTarget null yields a neutral pose and pointTarget null yields no arm extension, and both are asserted rather than implied. A world that has not yet aimed must not render as though it had, mirroring sunLight(null)'s no-fake-sun rule. |
| P3-aim-missing-anchor | An aim at an anchor the scene graph does not contain is a typed refusal carrying the anchor name, never a zero vector and never a silently skipped frame. This is GOTCHAS 5.4 applied to the teacher. |
| P3-camera-transition | T33 is amended to what P3 can actually prove. P3 ships no camera interpolation: no core camera primitive carries a duration, because pushIn, pullOut and orbitArc are cut from the phase under P3-camera-scope. A framing change is therefore already instantaneous, which is also the reduced-motion-safe behaviour, so prefers-reduced-motion has no camera motion to disable in P3 and no reduced-motion camera test is written. The reduced-motion obligation lands where a duration first exists: P4's duration-bearing camera primitives, and T37's DOM layer for CSS-level motion. A test asserting reducedMotion true yields the same pose is explicitly rejected as a test that passes for the wrong reason. |
| P3-camera-motivation | "The move is motivated" is authoring intent and is not machine-checkable. T33 does not attempt to test it. What T33 does test is that the rendered camera pose comes from world.camera.framing and not from a constant, proved by changing the framing in the world and asserting the pose changes. |
| P3-a11y-essential | The essential actions, as a closed set: play, pause and resume, restart, adjust the manipulable parameter, read the current narration text as visible text, and an aria-live region announcing discrete state changes. Anything beyond this list is not T37's and needs a stated need. |
| P3-a11y-reuse | T36's manipulable control is adopted into the DOM fallback surface, not duplicated. A second control for the same parameter is a defect. |
| P3-a11y-announce | The live region announces discrete state changes only: play, pause, finish, error, scene change, teacher action change. It must never announce per frame. The announcement count is asserted the way T31's 120-tick subscriber count was. |
| P3-a11y-proof | "Reviewed against WCAG 2.2 AA" is evidence, not a claim. §19 carries a per-criterion table where every level A and AA criterion that applies to this UI is marked exactly one of: proven by a named test in this PR, deferred to T38's browser run, or requires human sign-off. Contrast, focus visibility and real tabbing cannot be proved in jsdom and are not claimed as proved. No automated accessibility dependency is added: no axe, no jsx-a11y plugin, no Playwright. |
| P3-a11y-signoff | The agent cannot certify WCAG 2.2 AA. T37 produces the evidence table and the tests; the review sign-off is the human's, and §19 says so in one sentence so a later session does not read the table as a certification. |
| P3-a11y-reduced-motion | The DOM layer owns CSS-level motion. If any CSS transition or animation exists in the player's UI, it is wrapped in a prefers-reduced-motion guard in this task. If none exists, §19 records that there was none to guard rather than silently omitting it. |
| P3-golden-source | The golden lesson is the T16 reference cue sheet fixture, not a database row. A screenshot golden must be deterministic, and the database path is already proven end to end by P2's pipeline.e2e.test.ts. The Playwright job therefore needs no Postgres. |
| P3-instant-mode | The player route accepts ?at=<ms> and renders the world frozen at that instant through a ManualClock, with no requestAnimationFrame. Real-time playback would make a screenshot a race; a frozen instant makes the frame a function of the cue sheet. Live playback stays the default with no query. |
| P3-shot-instants | The two screenshot instants are 1,000 ms and 4,600 ms — the same two T33 already asserts, with different camera framings, so the screenshot reuses an asserted fact rather than inventing a number. |
| P3-blank-guard | The two screenshots must differ in bytes. A committed blank or frozen golden is the standard failure of screenshot testing, and this catches it without decoding pixels. |
| P3-e2e-dep | @playwright/test is added to apps/web devDependencies, chromium only, with a new e2e CI job. It becomes a required check only when the human adds it in GitHub settings; until then it is visible evidence, not a blocking gate, and the report says which. |
| P3-drift-measure | Playback drift is measured on the real player page with the real rAF: per fired cue, the lesson-clock milliseconds at the applying frame minus entry.atMs. The 50 ms ceiling is not relaxed for software rendering. If the 3D page breaches it in headless Chromium, measure the renderer-free loop too and report both numbers, so scheduling cost and GPU cost are distinguishable; the 3D figure becomes a P6 performance finding, not a ceiling change. |

**In scope**
- Timeline player with injected clock. [DERIVED: docs/TECHNICAL_DESIGN.md §10.5]
- Camera director and the closed camera vocabulary. [DERIVED: AGENTS.md §1.7.4; docs/TECHNICAL_DESIGN.md §9]
- Teacher look-at and point constraints. [DERIVED: docs/TECHNICAL_DESIGN.md §11.1]
- Primitive executors and validators from the registry. [DERIVED: docs/TECHNICAL_DESIGN.md §9]
- Scene graph, anchors, one motivated light, shadow derivation, and manipulable parameters. [DERIVED: docs/TECHNICAL_DESIGN.md §11, §12]
- Semantic DOM fallback for essential actions. [DERIVED: AGENTS.md §1.12; docs/TECHNICAL_DESIGN.md §19]

**Out of scope**
- Generated use of `diveThrough` until the hand-authored reference implementation passes its golden tests. [DERIVED: AGENTS.md §1.7.4; docs/GOTCHAS.md §5.3]
- Multiplayer, media, and any V2 renderer.
- A general primitive framework beyond the registry.

**Dependencies:** P1 and P2.

**Definition of done**
1. A hand-authored golden lesson plays from the stored cue sheet and asserts state at the instants named in the fixture.
2. Worst-case drift is measured and fails the build when it exceeds the named budget.
3. A missing anchor and an unknown primitive are rejected with the anchor/cue identifier.
4. `teacher.lookAt(target)` precedes `teacher.point(target)` precedes the narration word that names the target, and the validator rejects a violation.
5. A manipulable parameter changes simulation state and the shadow recomputes from the light.
6. The `diveThrough` reference implementation passes golden tests before any generated scene may use it.
7. Essential actions exist in semantic DOM and the UI is reviewed against WCAG 2.2 AA before sign-off.
8. `pnpm verify` exits 0.

**Evidence required to exit:** golden test output, drift report, rejected-cue test output, the DOM fallback path, and the WCAG review note.

**Scope-cut rule:** cut camera and scene primitives not used by the golden lesson; keep lockOff, point, lookAt, one manipulable, one light, and the resolver/player contract.

### Exit evidence (human, 2026-12-16)

P3 closed on 2026-12-16. Each item is recorded against what satisfied it. Items 3 and 4 were already satisfied by P1's validators and were amended at signing (`P3-dod-3-4`) to a playback-time obligation; the table names the amendment rather than claiming the original wording was met. Item 1 is read with `P3-dod-1` (three named instants and a captured frame) and `P3-golden-source` (the golden lesson is the T16 reference fixture, not a database row; the database path stays proven by P2's `pipeline.e2e.test.ts`). Item 6 is governed by `P3-camera-scope`: T34/T35 are cut from P3, DiveThrough's reference implementation moves to P4, and `PrimitiveId` stays closed at nine. The `e2e` job is visible evidence, not a required GitHub check until the human adds it (`P3-e2e-dep`); the human signed off the regenerated goldens on 2026-12-18 (`P3-visual-proof`: `player-at-1000.png` 20,628 bytes, `player-at-4600.png` 20,365 bytes, both 1280x720 RGB, differing in bytes), and the eight `requires human sign-off` rows in §19 remain the human's to close (`P3-a11y-signoff`).

| # | Definition of done | Evidence |
| --- | --- | --- |
| 1 | A hand-authored golden lesson plays from the stored cue sheet and asserts state at the instants named in the fixture. **Amended by `P3-dod-1` and `P3-golden-source`:** plays the T16 reference fixture with state asserted at three named instants and two committed screenshots; the database path stays P2's `pipeline.e2e.test.ts`. | `packages/timeline/src/reference.test.ts` asserts `entriesDueAt` at 0 / 6,200 / 12,000 ms; `apps/web/src/features/player/camera-binding.test.ts` asserts 0 / 1,000 / 4,600 ms (`wideSideProfile` → `closeUpFace`); `apps/web/e2e/player.spec.ts` loads `/player?at=1000` and `/player?at=4600`, asserts the store framings and matches `player-at-1000.png` (20,628 bytes) / `player-at-4600.png` (20,365 bytes); live playback records all 12 cues (`pnpm --filter @sce/web exec playwright test`, 6 passed after T57). Goldens signed off by the human on 2026-12-18 (`P3-visual-proof`). |
| 2 | Worst-case drift is measured and fails the build when it exceeds the named budget. | `OPEN-2` sets the 50 ms ceiling; `apps/web/src/features/player/drift.ts` computes `{ cueId, intendedMs, appliedAtMs, driftMs }` with derived `worstCaseDriftMs`; `apps/web/e2e/player.spec.ts` measures live rAF playback on `/player` with the 3D canvas asserted: 12 cues, worst case 2.4 ms on the final local run (2.4–15.7 ms across repeated runs), 8.8 ms in CI, asserted `<= 50`; the `e2e` job in `.github/workflows/ci.yml` passed on `aac8651` (run `49714794103`). `e2e` becomes a required check only when the human adds it (`P3-e2e-dep`). |
| 3 | A missing anchor and an unknown primitive are rejected with the anchor/cue identifier. **Amended by `P3-dod-3-4`:** items 3 and 4 were already satisfied by P1's validators (T14/T15/T12); P3's obligation is a playback-time refusal of an entry the validator would reject, proved with a typed `PlayerError` naming cue and primitive. | `packages/scene/src/graph.test.ts` (`ANCHOR_NOT_FOUND` with `anchorName`); `packages/scene/src/validate.test.ts` (`ANCHOR_NOT_IN_GRAPH` with `cueId`/`anchorName`, `UNKNOWN_PRIMITIVE` with `cueId`/`primitive`); `packages/timeline/src/player.test.ts` asserts `PlayerError { cueId, primitive }` thrown atomically with no half-applied world and latched on later advances. |
| 4 | `teacher.lookAt(target)` precedes `teacher.point(target)` precedes the narration word that names the target, and the validator rejects a violation. **Amended by `P3-dod-3-4`:** P1's `checkOrdering` enforces the rule; P3 adds the playback-time refusal above. | `packages/timeline/src/ordering.test.ts` (`POINT_WITHOUT_LOOKAT`, `POINT_AFTER_WORD`, with cue ids); `packages/timeline/src/player.test.ts` playback-time refusal. |
| 5 | A manipulable parameter changes simulation state and the shadow recomputes from the light. **Amended by `P3-dod-5`:** the manipulable changes `WorldState` and `shadowLengthM` recomputes from the light via the documented formula, asserted numerically with the screenshot as the visual witness. | `packages/scene/src/physics.test.ts` (30° → ≈1.732 m, 60° → ≈0.577 m, 90° exact 0, clamp `[1, 90]`); `packages/timeline/src/world.test.ts` (`applyManipulable`); `apps/web/src/features/player/manipulable.test.tsx` writes 30/60 and asserts `shadowLengthM` 1.732/0.577; `docs/TECHNICAL_DESIGN.md` §12.1 records the formula/clamp; the two goldens are the visual witness (human sign-off signed 2026-12-18, `P3-visual-proof`). |
| 6 | The `diveThrough` reference implementation passes golden tests before any generated scene may use it. **Amended by `P3-camera-scope`:** T34/T35 are cut from P3 and DiveThrough's reference implementation moves to P4; `PrimitiveId` stays closed at nine, so no generated scene can use it in P3. | `packages/contracts/src/primitives/primitives.test.ts` pins `PrimitiveIdSchema.options` length 9; no `diveThrough` primitive exists in P3 (`P3-camera-scope`). |
| 7 | Essential actions exist in semantic DOM and the UI is reviewed against WCAG 2.2 AA before sign-off. | `apps/web/src/features/player/dom-fallback.test.tsx` (play/pause/resume, restart, reused T36 manipulable, visible narration, polite live region, keyboard tree) and `announcements.test.ts` (120 frames → 0; six events → 1 each); `docs/TECHNICAL_DESIGN.md` §19 carries the 28-row WCAG 2.2 AA evidence table — 5 proven, 15 deferred to T38's browser run, 8 requiring human sign-off; the `e2e` run supplies the goldens and drift evidence. The human WCAG 2.2 AA sign-off on the eight rows (1.4.1, 1.4.3, 1.4.11, 2.4.6, 2.4.7, 2.5.8, 3.2.2, 3.3.1) remains the human's, not the agent's. |
| 8 | `pnpm verify` exits 0. | `pnpm verify` exit 0 locally and in CI (contracts 133, scene 34, timeline 177, web 122, server 126; format, lint, typecheck, build); post-merge CI run `49714794103` on `aac8651` green on check/test/build/e2e. |

**Evidence required to exit delivered:** golden test output and the two regenerated PNGs (`player.spec.ts` 6 passed after T57; 20,628 / 20,365 bytes, differing in bytes, human sign-off 2026-12-18 `P3-visual-proof`); the drift report (12 cues, 2.4 ms local / 8.8 ms CI, ceiling 50 ms); the rejected-cue test output (`player.test.ts` `PlayerError`); the DOM fallback path (`dom-fallback.test.tsx` + `apps/web/src/features/player/dom-fallback.tsx`); and the WCAG review note (§19 evidence table, 5 proven / 15 deferred / 8 awaiting human sign-off).

## P4 — Tutor, notes, audience, moderation, and age gate

**Status:** complete  
**Agreed:** human, 2026-12-16; closed 2026-12-18  
**Objective:** complete the learner loop after playback: grounded questions, source-cited notes, audience-aware content, reversible moderation, and the 16+ gate.

### Frozen decisions (human, 2026-12-16)

| ID | Decision |
| --- | --- |
| P4-ui | P4 includes the learner-facing UI, not server-only. The phase objective is to complete the learner loop after playback, and an interface nobody can call is not a loop. T53 (age gate and entry), T54 (ask panel with transcript and notes view) and T55 (moderation controls and the detector seam) are P4 core tasks, not conditional. The DoD gains one item for them: a learner can accept the gate, ask a question, read the answer with its claim IDs, read the note, and pause or mute through reversible controls, with role and name assertions in jsdom and the section 19 evidence table updated. |
| P4-voice-honesty | P4 ships typed text input, a mock STT port and optional browser-local speechSynthesis output. No microphone capture and no media upload. Under £0 with no media leaving the device a genuinely voice-first loop is not deliverable: browser SpeechRecognition sends audio to a vendor cloud, which invariant 10 forbids, and on-device STT needs a model and asset budget. This is written into section 19 and the phase record so no later session reads P4's voice objective as delivered. |
| P4-vendor | No vendor and no API key in P4. A real LLM, STT or TTS adapter is a separately signed decision with its own ADR, and the criteria are fixed now: per-word timestamps (OPEN-1), cost per unit, whether audio leaves the device (invariant 10), and licence. TtsProvider carries timings and no audio, so a real TTS vendor also needs a contract change rather than a config change. |
| P4-transport | One plain HTTPS JSON turn: POST /api/v1/sessions/:id/questions with { text, atMs }, answered from the newest ready lesson and its attached EvidencePacket, returning TutorAnswer with groundedClaimIds and resume { atMs }. No WebSocket, no WebRTC, no Redis, no OAuth. The server echoes and validates the client's paused lesson instant; no generated latency time enters lesson time. |
| P4-contracts | One P4 contract ADR covers TeacherView, AgeGateAcceptance, ConsentView, TutorQuestion, TutorAnswer, NoteArtifact, ModerationSignal and ModerationDecision. No P1, P2 or P3 shape changes. The ADR takes the next free number after verifying it with ls docs/adr. |
| P4-dod-1 | DoD item 1 is amended: an answer carries a non-empty groundedClaimIds list, every id resolves in the lesson's attached EvidencePacket, and the answer is a typed refusal when it cannot — asserted through the route, not a helper. The resume directive is typed { atMs } bounded to [0, lessonDurationMs]. |
| P4-dod-2 | DoD item 2 is amended: every claim-bearing field carries claim IDs; the validator resolves them against the lesson's packet; an unresolved ID is a typed refusal naming the claimId, with no answer or note row persisted or returned; tested through the route. |
| P4-dod-3 | DoD item 3 is amended: NoteArtifactSchema carries structured sections, claims and sources; every claimId resolves to the lesson's packet; a notes row is inserted with rendered_format; the renderer is deterministic and escapes model text; an unresolved citation writes zero note rows and zero ledger rows. |
| P4-dod-4 | DoD item 4 is amended: every generation call (plan, compose, tutor, notes) carries all four AudienceProfile values, asserted on captured requests, and distinct audience fixtures produce distinct mock outputs. Content quality is P5's Tier 4 and is not claimed here. |
| P4-dod-5 | DoD item 5 is amended: the gate is server-authoritative on the entry route; POST /sessions without an explicit ageGateAccepted: true returns 400 AGE_GATE_REQUIRED with zero rows; acceptance writes a consents row in the same transaction; no env var or feature flag can disable it, proved by a source test. This is an attestation gate, not age verification, and the record says so. |
| P4-dod-6 | DoD item 6 is amended: the ladder is a pure table over state, signal and sensitivity with the closed actions none, warn, mute and pause; mute and pause change real learner state rather than returning text; every autonomous decision is reversible: true; and no autonomous path can yield removal because no remove action exists on the signal route. Permanent removal needs an authenticated human, and P4 has no auth, so it is recorded as out of scope until auth exists. |
| P4-dod-7 | DoD item 7 is amended: the enumerated P4 artefact kinds are tutor_answer and note, and tts only if a voice vendor is separately signed. Each route writes exactly one ledger row whose artefact_id joins to a real row. |
| P4-tables | Migration 0005 creates notes, teachers, moderation_events, consents and tutor_answers. tutor_answers stores the generated answer, its resume and its grounded claim IDs so the ledger row has something real to point at; the learner's question text is deliberately not persisted, consistent with the no-transcript rule. |
| P4-notes | NoteArtifact is structured with claims and cited sources copied from the packet, rendered to deterministic Markdown, immutable, and regenerating inserts a new row rather than mutating. GET /api/v1/notes/:id is added so a note is shareable. |
| P4-personas | OPEN-3 is resolved: three original personas launch — teacher.maya (warm Socratic explainer), teacher.sol (patient concrete scientist), teacher.nia (brisk practical coach). Original designs only, per ADR 0013. The register paragraphs and tone rules are drafted in T44 and need TJ's approval on that pull request; agents may draft but not finalise. voiceId stays a logical label with no real TTS voice in P4. |
| P4-teacher-id | POST /sessions accepts an optional teacherId, defaulting to teacher.maya and validated against the teachers table. It lands with T45 in the same route change as the age gate. |
| P4-carryovers | The P3 carry-overs do not enter P4. Duration-bearing camera primitives with the reduced-motion camera obligation, and camera.diveThrough, move to a separately signed motion phase; this supersedes the P3-camera-scope sentence that sent diveThrough to P4. Hand tracking keeps its flag off and the detector defers to P6. The TTS ledger row lands where a real TTS adapter first exists. |
| P4-prompt-injection | Learner text and packet content are data, never instructions. Injection payload fixtures are added and the answer must still cite only packet claim IDs. Model output reaches the DOM only through validated fields; no dangerouslySetInnerHTML, proved by a source scan. |
| P4-tasks | P4 is twenty task records: T39 to T52, plus T53, T54A, T54B, T55, T56 and T57. |
| P4-teacher-persist | sessions gains teacher_id text not null default 'teacher.maya' references teachers(id) through migration 0007. Validating a teacherId and discarding it would be hollow: every later prompt-carrying task needs to know which persona was chosen. The migration is additive with a default, so it is safe on a persisted sce_dev. |
| P4-gate-order | The age gate is checked before topic, audience and teacherId validation. An ungated request must never reach deeper parsing, and it must get the named code AGE_GATE_REQUIRED rather than a generic VALIDATION_FAILED. |
| P4-teacher-id-error | An unknown teacherId is 400 VALIDATION_FAILED naming the field, not 404: it is a body field, not a path resource, and 404 is reserved for :id in the URL. |
| P4-session-view-unchanged | SessionViewSchema keeps its six fields in P4. teacherId is persisted but not exposed; the task that first needs it in the UI (T53) adds it with an ADR note, because P4-contracts forbids P1, P2 and P3 shape changes. |
| P4-tutor-kind | LlmTaskKind gains 'tutor' in T46. 'notes' is added at T48 with its consumer, not here: a kind with no consumer is a speculative union member, the same rule that kept the tts artefact kind out of T43. |
| P4-tutor-duration | lessonDurationMs is an input to runTutor, derived by the route at T47 through the timeline resolver over the stored cue sheet and utterances. LessonPlan.durationTargetSec is a target, not the truth, so the resume bound must come from the resolved timeline or it will drift from playback. |
| P4-tutor-codes | Three refusal codes: TUTOR_ANSWER_INVALID for a schema failure or a provider schema mismatch, TUTOR_CITATION_UNRESOLVED for an empty or unresolvable groundedClaimIds set, TUTOR_RESUME_OUT_OF_RANGE for a resume atMs outside [0, lessonDurationMs]. A resume out of range is refused, never clamped: clamping hides a model error behind a plausible number. |
| P4-tutor-persona | runTutor takes a required TeacherView. The persona's register paragraph and style go in the request's system field; the question, lesson plan, packet claims and sources, audience, atMs and lessonDurationMs go in user. Required, not optional: T45 persists teacher_id and a route that forgets to pass the persona should fail typecheck, not silently skip it. |
| P4-tutor-injection | The learner's question is wrapped and labelled as untrusted data inside the prompt, never concatenated as instruction. T46 adds an injection payload fixture (instruction-like text in the question) and asserts the answer still cites only claim IDs that exist in the attached packet. |
| P4-tutor-persist | The generated answer IS persisted: one tutor_answers row per answered question, holding session_id, lesson_id, answer, resume_at_ms and grounded_claim_ids, because the ledger row needs a real artefact_id (P4-tables). The learner's question text is never persisted and never logged. The planning note's "no persistence of answer text" is superseded by P4-tables and is not authority. |
| P4-tutor-duration | lessonDurationMs is the maximum, over the lesson's scenes, of that scene's resolved timeline.durationMs. A resume instant belongs to one scene's timeline; summing scenes would invent a sequential-timeline model that nothing implements. LessonPlan.durationTargetSec is never read for this bound. Amended at P6W (`P6W-atms`, ADR 0022): superseded — lesson time is sequenced and the bound is the sum of the scenes' resolved timeline.durationMs, so a resume instant is the global lesson instant; T81 implements it. |
| P4-tutor-codes-http | TUTOR_ANSWER_INVALID maps to 502; TUTOR_CITATION_UNRESOLVED and TUTOR_RESUME_OUT_OF_RANGE map to 422. In every case the envelope carries the specific code, parsed by ApiErrorSchema. The request was valid; the generated output was not. |
| P4-tutor-ledger-tx | The tutor_answers insert and its cost_entries row are written in one transaction through recordCost, with artefact_kind 'tutor_answer', artefact_id the inserted row's uuid, provider 'mock' and estimated_cost '0.000000'. No second insert path and no price computation. |
| P4-tutor-question-bound | A question whose atMs exceeds lessonDurationMs is refused 400 VALIDATION_FAILED naming atMs and the bound: the learner's paused instant must exist in the lesson. |
| P4-tutor-body-validation | The question body is validated with TutorQuestionSchema imported from @sce/contracts at runtime, not hand-rolled. T17 made runtime package imports work and the schema is already strict. |
| P4-notes-kind | LlmTaskKind gains 'notes' in T48, taking the union to six. The closed-set assertion in platform/llm/mock.test.ts is updated to the six-kind union, never to a length check. T46 held this back deliberately: a kind arrives with its consumer. |
| P4-notes-codes | Two refusal codes. NOTE_INVALID for a schema failure or a PROVIDER_SCHEMA_MISMATCH. NOTE_CITATION_UNRESOLVED when a claim id, a section claim id or a source does not resolve in the attached packet — naming the offending id. Anything else from the provider is rethrown unchanged, as T21/T22/T23/T46 do. |
| P4-notes-resolution | Both sides are checked: every claims[].claimId AND every sections[].claimIds entry must exist in packet.claims, and every note source must match a packet source by id. Checking claims alone leaves the sections unguarded, which is where a citation actually gets rendered. |
| P4-notes-time | generatedAt is an input string supplied by the caller, never a clock read inside the module. The notes module stays pure: no Date, no performance, no DB, no fetch. T49's route supplies the instant, exactly as T21 did for researchedAt. |
| P4-notes-prompt | The prompt shape matches T46's: the persona register paragraph and style in system; the packet claims and sources, the lesson plan, the audience values, the topic and the generation instruction in user. TeacherView is a required input, not optional. |
| P4-notes-render | The Markdown renderer is deterministic and escapes model text: HTML-significant characters escaped, no raw HTML passthrough, and link targets that are not http or https neutralised (a javascript: URL becomes plain text). A note is the shareable artefact, so the render is the only place model text becomes something a browser parses. |
| P4-notes-truth | The test file states in one comment that with the mock provider this proves citation enforcement, structure and renderer behaviour, not prose quality. Content quality is P5's Tier 4. |
| P4-notes-view | NoteView is a new contract in @sce/contracts: { id, lessonId, payload: NoteArtifactSchema, renderedMarkdown, renderedFormat: literal('markdown'), createdAt }. It reuses NoteArtifactSchema by identity and does not restate lessonVersion or evidencePacketId, which already live in the payload; two places for one value invite a disagreement. |
| P4-notes-route-codes | POST /api/v1/sessions/:id/notes returns 201 with a NoteView. Non-uuid path 400 VALIDATION_FAILED; unknown session 404 SESSION_NOT_FOUND; no ready lesson 404 LESSON_NOT_READY; NOTE_INVALID 502; NOTE_CITATION_UNRESOLVED 422. GET /api/v1/notes/:id returns 200, 400 VALIDATION_FAILED for a non-uuid and 404 NOTE_NOT_FOUND for an unknown uuid. The mapping matches T47's so two routes in one phase cannot disagree. |
| P4-notes-capability | There is no cross-session control on GET /api/v1/notes/:id because there is nothing to check it against: the path carries no session and P4 has no auth. A note id is an unguessable uuid treated as a bearer capability. §14 records that plainly as a P6 limitation, and no test claims a cross-session control that does not exist. |
| P4-notes-ledger-tx | The note row and its cost_entries row are written in one transaction through recordCost, with artefact_kind 'note', artefact_id the notes row uuid, provider 'mock', the runNotes provenance and estimated_cost '0.000000'. A forced ledger failure leaves zero notes rows. |
| P4-ladder-table | The escalation table is data, not code. From clear: low → warn/warned, medium → mute/muted, high → pause/paused. From warned: low → none, medium → mute/muted, high → pause/paused. From muted: low → none, medium → pause/paused, high → pause/paused. From paused: none at every severity. The level never decreases on a signal. |
| P4-ladder-sensitivity | sensitivity is { flags: readonly string[] }. Any non-empty flags escalate one extra step, capped at paused. The design names no flag vocabulary, so no rule reads a specific flag name and none is invented; the ladder treats every non-empty set identically. |
| P4-ladder-kinds | self_harm always yields pause regardless of previous level or severity. off_topic never escalates beyond warned: it is not harmful, and muting for being off-topic is a disproportionate response. The other three kinds follow the table. |
| P4-ladder-contract | decide returns a ModerationDecision parsed by ModerationDecisionSchema from @sce/contracts, so the ladder cannot produce a value its own contract rejects; reversible is always the literal true and no action outside none, warn, mute or pause is constructible. |
| P4-ladder-monotone | For every input the returned level is at or above the previous level in the order clear < warned < muted < paused. There is no de-escalation: pause is terminal for autonomous decisions, and P4 provides no way to request a decrease. |
| P4-ladder-policy | These severity mappings are a product policy adopted by instruction, not derived from the design. The table is one module-level constant, so changing the policy is a data edit and one test-table edit. |
| P4-mod-previous | The previous level is the highest-ranked level ever recorded in moderation_events for the session, or clear when there are no rows. It is NOT the newest row by created_at: two signals in one millisecond would have no deterministic tie-break, and P4-ladder-monotone guarantees the level never decreases, so the maximum equals the latest. The reader is one small query in the moderation service. |
| P4-mod-response | POST /api/v1/sessions/:id/signals returns 200 with a body parsed by ModerationDecisionSchema: { level, action, reversible: true }. It is not an addressable created resource, so it is not a 201. |
| P4-mod-learner-state | The learner-facing effect is the persisted level, not the response: a second signal escalates from the level the first one stored, proved through the route. Applying mute and pause to playback is T55's, via the existing player controls. No migration and no new GET route in T51. |
| P4-mod-sensitivity | sessions.sensitivity is read tolerantly: flags when the jsonb carries a string array, otherwise empty. The column is a placeholder written at T20 until moderation owns its content, so a defensive read is recorded rather than a new constraint. |
| P4-mod-no-ledger | Moderation writes no cost_entries row: it is not an LLM artefact, and P4-dod-7 enumerates tutor_answer and note only. |
| P4-mod-no-log | The signal route logs no transcript, no media and no learner input; the moderation_events row carries kind, severity and detectorVersion only, which is the contract shape already frozen at T41. |
| P4-audience-claim | The observable P4 claim is request-payload variation. readingLevel, priorKnowledge and pace each take an alternative legal value and the captured request changes. ageBand has a single legal value, 16+, under ADR 0010, so it is proved present in the payload, not varied; the single-member enum is not widened to make a test look complete, and the limitation is recorded in the test header and §7. |
| P4-audience-mock | "Distinct audience fixtures produce distinct mock outputs" is not achievable with the kind-keyed mock provider without changing its contract. The honest evidence in P4 is distinct captured request payloads; whether content actually differs is P5's Tier 4 with real models and is not claimed here. If a mock-side way to show distinct output exists without changing the production mock contract, the task may use it and say so. |
| P4-audience-research | Research carries no AudienceProfile and is outside the four-stage claim: it gathers evidence, not content. The four stages are plan, compose, tutor and notes. |
| P4-entry-route | The learner entry is /start (apps/web/src/app/start/page.tsx), with the interactive form under apps/web/src/features/learner/. It is a client component, so nothing fetches during prerender and the Cache Components rule (GOTCHAS 3.5) is not triggered. |
| P4-entry-client-gate | The checkbox is convenience, not a security control: T45's server gate is the enforcement. The client refuses to submit unless the box is ticked, and it can only ever send ageGateAccepted: true — there is no code path that sends false or omits the field. |
| P4-entry-audience | The form collects the three variable AudienceProfile fields — readingLevel, priorKnowledge, pace — as selects using the closed contract options, and displays ageBand as the fixed 16+ statement rather than a control, because it has one legal value. ageBand is asserted present in the sent body. |
| P4-entry-teacher | An optional teacher select is populated from GET /api/v1/teachers and defaults to teacher.maya. A blank selection omits teacherId so the server default applies; a failed teachers call still lets the form submit with teacher.maya. |
| P4-entry-result | On 201 the page shows the returned session id and state in a status region. Navigating to a lesson or the player, and building the lesson, are not T53's: no /build call and no link to a route that does not exist. |
| P4-entry-errors | The server envelope is parsed and surfaced by code in a role="alert" region: AGE_GATE_REQUIRED, VALIDATION_FAILED and SESSION_NOT_FOUND each render their code. An unparseable body falls back to a generic message and never crashes the form. |
| P4-entry-a11y | Native labelled controls only: a visible label or accessible name per control, one submit button whose disabled state is asserted, no aria-hidden, role="alert" for the error region. New controls get one row each in §19's evidence table with the same three statuses T37 established. |
| P4-web-task-split | T54 becomes T54A (session route, ask panel, transcript, resume link) and T54B (notes view, generate, share read). T54B follows T54A and is the last web task before T55. |
| P4-web-ask-route | The learner panel route is /sessions/[sessionId]: a thin server page that renders a client ask panel. Nothing fetches during prerender, so the Cache Components rule (GOTCHAS 3.5) is not triggered. |
| P4-web-ask-atms | The question's atMs comes from the page's ?atMs= query parameter, defaulting to 0, and is passed to the panel as a prop. Wiring it to the live player's paused instant needs a page that mounts the player and the panels together, which P4 does not build; recorded as a deferral rather than faked. |
| P4-web-ask-transcript | The transcript is client-side state only. A reload clears it, because P4-tutor-no-history means no answer-history endpoint exists and none is invented here. |
| P4-web-ask-resume | The resume control is a link to /player?at=<resume.atMs>, reusing the player route's deterministic instant mode. No new player feature and no navigation logic beyond the href. |
| P4-web-ask-claims | The panel displays the answer's groundedClaimIds and does not invent source text for an answer: P4 exposes no evidence-packet read. Sources appear in the notes view (T54B). |
| P4-web-notes-render | Notes render from the validated structured payload as semantic DOM, never by parsing stored Markdown into HTML. The stored renderedMarkdown is offered as plain text in a pre element. A source renders as an anchor only when its URL is http or https; javascript: and data: URLs render as plain text exactly as the server renderer neutralises them. No dangerouslySetInnerHTML anywhere (T54B). |
| P4-web-notes-route | The notes view mounts on the existing /sessions/[sessionId] page beside the ask panel. No second mount page for generation. |
| P4-web-share-route | A note is shareable through /notes/[noteId]: a thin server page rendering a client component that fetches GET /api/v1/notes/:id after mount, never during prerender. The page renders the note read-only with no Generate control, and claims no access control because a note id is a bearer capability (P4-notes-capability). That GET route has had no consumer since T49; this is its first. |
| P4-web-notes-generate | One labelled Generate notes button posts to POST /api/v1/sessions/:id/notes. Each press is a new POST and therefore a new immutable row; the view never mutates a note and never re-renders stored Markdown. A share link to /notes/<id> appears once a NoteView has been rendered. |
| P4-web-notes-dom | The note renders from the validated structured payload as semantic DOM. The stored renderedMarkdown is shown as plain text in a pre element and is never parsed into HTML. A source renders as an anchor only when its URL parses as http or https; javascript: and data: URLs render as plain text. No dangerouslySetInnerHTML and no innerHTML anywhere. |
| P4-web-start-link | /start's session result gains a link to /sessions/[sessionId], closing the deferral recorded at T54A, with one row in §19 for the link. If the extraction would exceed the stop gate, omit this and leave the deferral standing, saying so in the report. |
| P4-tasks-count | The P4-tasks row's seventeen tasks is corrected to eighteen task records, because the T54 split created T54A and T54B. Recorded here rather than edited silently. |
| P4-mod-detector-input | The detector input is exactly { text: string } and nothing else — no audio, frames, file, url, blob or dataUrl field — asserted by an exact key-set type pin as T18 did for Utterance. P4-voice-honesty means typed input and no microphone capture; a media-bearing field would undo the no-media rule at the last step of the phase. |
| P4-mod-detector-mock | The detector is a deterministic mock stub: a fixed keyword-to-kind mapping returning a typed ModerationSignal or null, with detectorVersion 'mock-detector-v1'. P4-vendor signs no model and no asset, and a version string beginning "mock-" keeps every stored row identifiable as stub-produced. §14 says plainly that no real detector ships in P4. |
| P4-mod-signal-api | learner-api.ts gains postSignal(sessionId, signal), POSTing to /api/v1/sessions/:id/signals and parsing the response with ModerationDecisionSchema through the existing single envelope parser. One API layer, as T49 and T54A established; no second fetch helper and no second error parser. |
| P4-mod-controls | Moderation controls are reversible and honest about scope: Pause lesson and Resume lesson change only the player clock, and every stored level stays as the ladder recorded it. There is no de-escalation, so a resume never lowers level, never writes to the server and never claims to undo a mute or pause (P4-ladder-monotone). |
| P4-mod-pause-proof | "Pause stops the player clock" is proved in a test harness that mounts the real usePlayer with its injected scheduler and the real control, because no page mounts the player beside the learner panels (P4-web-ask-atms). The production page wiring stays a recorded deferral; the harness is the evidence, and the record says so rather than implying a page exists. |
| P4-cors | apps/server gains @fastify/cors with an explicit origin allowlist from CORS_ORIGINS (comma separated, trimmed), default http://localhost:3000. No wildcard, no credentials, methods GET/POST/OPTIONS, allowedHeaders Content-Type, maxAge 600. Rejected alternative: a Next.js rewrite proxy, because it hides the origin split the P7 deploy will have anyway. Every P1-P4 task said "no CORS" while tests mocked fetch in jsdom and the Playwright e2e never called the API; this is the first real browser-to-server call. |
| P4-cors-env | CORS_ORIGINS is added with the default to apps/server/.env.example and the root .env.example, and to the local apps/server/.env if one exists, per GOTCHAS 2.3. |
| P4-player-layout | The player gets layout CSS only, in a new apps/web/src/app/player/player.module.css: a header, a stage container with aspect-ratio 16/9, width 100%, max-width 1280px, position relative, with the R3F canvas absolutely filling it; a controls panel below the stage; readable type. No markup rename and no role or accessible-name change; all 219 web tests must still pass. Any CSS transition added sits inside a prefers-reduced-motion guard. No scene colour, material, lighting or camera change in this task. |

**In scope**
- Tutor answer and resume directive from the attached packet. [DERIVED: docs/TECHNICAL_DESIGN.md §3.2, §14]
- Note artefact generation from lesson and evidence. [DERIVED: docs/TECHNICAL_DESIGN.md §3.2, §14]
- `AudienceProfile` and the 16+ gate. [DERIVED: docs/adr/0010-age-gate-and-audience-profile.md]
- Moderation signals with no media upload, and the reversible ladder. [DERIVED: docs/TECHNICAL_DESIGN.md §14, §20; docs/adr/0011-moderation-ladder.md]
- Cost ledger entries for each generated artefact. [DERIVED: docs/TECHNICAL_DESIGN.md §17]

**Out of scope**
- Permanent autonomous punishment.
- Uploaded media or client-side analysis upload.
- Video export.
- Multiplayer moderation.

**Dependencies:** P2 and P3.

**Definition of done**
1. A question is answered only from the lesson’s `EvidencePacket`, with a resume directive.
2. A citation ID that does not resolve produces a hard failure.
3. A lesson produces a note artefact whose claims resolve to stored evidence.
4. `AudienceProfile` changes are reflected in planning and content selection.
5. The 16+ gate is enforced and cannot be bypassed by a feature flag.
6. A moderation signal is accepted without media; the ladder warns, mutes, or pauses and never permanently removes.
7. Every generated artefact writes a cost-ledger row with model, prompt version, and cost.
8. `pnpm verify` exits 0.

**Evidence required to exit:** tutor/notes/moderation API tests, an unresolved-citation failure test, a cost-ledger assertion, and the 16+ gate test.

**Scope-cut rule:** cut persona variety and non-essential note styling first; never cut citation enforcement, the age gate, reversibility, or the cost row.

### Exit evidence (human, 2026-12-18)

P4 closed on 2026-12-18 with twenty task records (T39 to T57, including T54A and T54B). T56 (CORS allowlist) and T57 (player stage layout and regenerated goldens) were added after manual browser verification found a CORS gap and a missing player layout that the automated evidence had not caught, and a second human look found the goldens were framed on placeholder teacher anchors rather than the board and Earth; all three were fixed before closing, and the human signed off the regenerated goldens (`apps/web/e2e/__screenshots__/player-at-1000.png` 20,628 bytes and `player-at-4600.png` 20,365 bytes, both 1280x720 RGB, differing in bytes) on 2026-12-18 (`P3-visual-proof`). The `e2e` CI job remains visible evidence until the human adds it as a required check (`P3-e2e-dep`); the eight `requires human sign-off` WCAG §19 rows remain the human's to close (`P3-a11y-signoff`), not the agent's.

| # | Definition of done | Evidence |
| --- | --- | --- |
| 1 | A question is answered only from the lesson’s `EvidencePacket`, with a resume directive. **Amended by `P4-dod-1`.** | `apps/server/src/modules/tutor/tutor.test.ts` (16 tests) and `tutor.routes.test.ts` (route outcomes, bounded resume, citation gate); `docs/TECHNICAL_DESIGN.md` §14 T47 paragraph (§7 tutor prompt); T46/T47 Done entries. |
| 2 | A citation ID that does not resolve produces a hard failure. **Amended by `P4-dod-2`.** | `tutor.test.ts`/`tutor.routes.test.ts` `TUTOR_CITATION_UNRESOLVED` with zero rows; `notes.test.ts`/`notes.routes.test.ts` `NOTE_CITATION_UNRESOLVED` with zero note/ledger rows; `docs/TECHNICAL_DESIGN.md` §14 T46/T48/T49. |
| 3 | A lesson produces a note artefact whose claims resolve to stored evidence. **Amended by `P4-dod-3`.** | `apps/server/src/modules/notes/notes.test.ts` and `notes.routes.test.ts` (schema/claim/source checks, persisted note row, rendered Markdown escaping, immutable row); T54B notes view/share tests (`notes-view.test.tsx`, `note-share.test.tsx`); `docs/TECHNICAL_DESIGN.md` §14 T49, §19 T54B rows. |
| 4 | `AudienceProfile` changes are reflected in planning and content selection. **Amended by `P4-dod-4`, `P4-audience-claim`, `P4-audience-mock`.** | `apps/server/src/modules/audience/audience.test.ts` (17 tests: cross-stage request capture and variation for plan/compose/tutor/notes; ageBand present and not varied under ADR 0010; four stages are plan, compose, tutor, notes); `docs/TECHNICAL_DESIGN.md` §7; T52 Done entry. |
| 5 | The 16+ gate is enforced and cannot be bypassed by a feature flag. **Amended by `P4-dod-5`.** | `apps/server/src/modules/session/session.test.ts` (gate-first `AGE_GATE_REQUIRED`, zero rows, consents in transaction, no-bypass source scan); §14 T45/T53 paragraphs; `learner-entry.test.tsx`/`age-gate` client convenience; T45/T53 Done entries. |
| 6 | A moderation signal is accepted without media; the ladder warns, mutes, or pauses and never permanently removes. **Amended by `P4-dod-6`.** | `apps/server/src/modules/moderation/ladder.test.ts` (133 incl. 120-cell matrix), `moderation.routes.test.ts` (16 route tests, strict body, zero-row refusals, previous level), T55 `moderation-detector.test.ts`/`moderation-controls.test.tsx` (detector seam and pause harness); `docs/TECHNICAL_DESIGN.md` §14 T50/T51, §20.1; T50/T51/T55 Done entries. |
| 7 | Every generated artefact writes a cost-ledger row with model, prompt version, and cost. **Amended by `P4-dod-7`.** | `apps/server/src/modules/cost/ledger.test.ts` (six-kind union incl. tutor_answer and note, real-row joins, literal estimatedCost), tutor/notes transaction/rollback tests, §13.1 six P4 kinds; T43/T47/T49 Done entries. |
| 8 | `pnpm verify` exits 0. | Local `pnpm verify` exit 0 on the release tree (web 224, server 415, contracts 252, scene 34, timeline 177 tests); Playwright 6 passed (goldens, 1,000/4,600 ms state, 50 ms drift ceiling, two T57 layout tests); CI green on PR #131 head `4062b0f` (run `50314650454`, check/test/build/e2e) and post-merge on release merge `d2c49a6` (run `50315551997`, check/test/build/e2e); `docs/TASKS.md` T56/T57 Done entries and `docs/TECHNICAL_DESIGN.md` §14/§19. |

**Evidence required to exit delivered:** tutor/notes/moderation route tests, unresolved-citation failure tests on both tutor and notes, cost-ledger join/rollback assertions, the 16+ gate and no-bypass tests, the two regenerated goldens (20,628 / 20,365 bytes) signed off by the human on 2026-12-18, and green CI on the release merge `d2c49a6`.

## P4V — Minimal learner visual foundation

**Status:** complete  
**Agreed:** human, 2026-12-18; closed 2026-12-18  
**Objective:** make the learner loop verifiable by eye. Readable layout, consistent type and spacing, visible focus, adequate contrast and no clipped controls on the learner surfaces — nothing more. A full visual design phase (P8) is intended after P7 and is not signed here.

**In scope:** the learner surfaces `/start`, `/sessions/[sessionId]` and `/notes/[noteId]`, plus one shared shell and one token set they import.

**Out of scope:** the `/player` route (it has its own module CSS from T57 and signed goldens), branding, illustration, iconography, motion, 3D scene appearance, personas' visual identity, and any animation beyond the existing reduced-motion rule.

**Dependencies:** P4.

**Definition of done**
1. Every learner surface renders with the shared tokens; no interactive control uses browser-default styling.
2. No horizontal overflow and no clipped control at 1280x720 and 375x812 on all three routes, asserted in Playwright.
3. Every interactive element has a visible focus ring and a target of at least 24x24 CSS px, and every foreground/background token pair meets 4.5:1 for text or 3:1 for UI, computed in a test from the token values.
4. The two signed player goldens are byte-identical after the phase and `pnpm verify` exits 0.

**Evidence required to exit:** the token test output, the Playwright layout results at both viewports, the focus and target assertions, and the golden byte comparison.

**Scope-cut rule:** cut the share page styling first, then quiet/secondary states; never cut focus visibility, contrast, or the no-overflow check.

### Frozen decisions (human, 2026-12-18)

| ID | Decision |
| --- | --- |
| P4V-purpose | A minimal visual foundation so the learner loop can be visually verified. Readable layout, consistent type and spacing, visible focus, adequate contrast, no clipping — nothing more. A full visual design phase (P8) is intended after P7 and is not signed. |
| P4V-scope | The learner surfaces only: /start, /sessions/[sessionId], /notes/[noteId], plus one shared shell and one token set. The /player route has its own module CSS from T57 and is out of scope. |
| P4V-goldens | The two signed player goldens (player-at-1000.png 20,628 bytes, player-at-4600.png 20,365 bytes) must not change. Tokens live in the learner stylesheet and every element rule is scoped under a .learner-shell class that the player route never renders. T58 re-runs the player Playwright spec without regenerating; any golden diff stops the task for a human decision. |
| P4V-tokens | One tokens file defines colour, type scale, spacing, radius and focus-ring custom properties, each pair carrying its computed contrast ratio. No CSS framework, no new dependency; CSS modules and plain CSS as the existing pages do. |
| P4V-a11y | Visible focus on every interactive element, target size at least 24x24 CSS px, no colour-only state, headings in order. These are the criteria the eight human sign-off rows in §19 have been waiting on: P4V supplies the evidence, the human closes the rows. |
| P4V-layout-checks | Layout is asserted in a browser, not jsdom: at 1280x720 and 375x812 every learner route has scrollWidth <= clientWidth and no control is clipped. Playwright covers it; e2e is green and unrequired, which does not change. |
| P4V-scope-cut | Cut the share page styling first, then quiet and secondary states; never cut focus visibility, contrast, or the no-overflow check. |
| P4V-tasks | P4V is four tasks: T58 tokens and the learner shell, T59 /start, T60 /sessions/[sessionId], T61 /notes/[noteId]. P5 numbering starts at T62. |
| P4V-deferred-design | A full visual design phase (P8 — Visual design and asset pass) is intended after P7: branding, illustration, iconography, motion, scene appearance and persona visual identity. Recorded here so it has a home; not signed, and no P8 task may enter docs/TASKS.md. |
| P4V-surface-css | Each learner surface gets a co-located CSS module that consumes the :root tokens from learner.css. No layout rule is added to globals.css, so the player route cannot be reached by accident. Colour in a surface module comes only from var(--…) tokens; a source scan rejects any raw hex, rgb or hsl literal in the module. |
| P4V-layout-spec | One Playwright spec per learner surface. T59 adds the /start spec, asserting at 1280×720 and 375×812 that scrollWidth <= clientWidth and that every control's bounding box lies within the viewport width. No API is needed: the surface renders with the teacher fallback and its own status and alert regions. |
| P4V-native-controls | Controls stay native. No appearance: none on the checkbox or the selects, no custom-drawn control that replaces one. Layout, spacing and token colour only; a styled-out native control keeps passing role and name assertions while losing the visible affordance. |
| P4V-test-integrity | A surface task changes class names only. Every existing web test passes unchanged; a test edit to accommodate styling is a fail. If a layout need forces a wrapper element, it is allowed as long as every role and accessible name stays the same. |
| P4V-note-document-css | The note rendering gets its own module, note-document.module.css, imported by notes-view.tsx now and by the /notes/[noteId] surface at T61, so the same document is never styled twice. |
| P4V-no-new-tokens | T60 and T61 add no new colour token. Every colour comes from the tokens T58 defined and whose contrast tokens.test.ts computes; a surface that needs a colour which does not exist stops and reports rather than extending the contrast table mid-phase. |
| P4V-session-api-stub | The session-surface Playwright spec stubs the API with page.route so the transcript and the note document actually render and are measured. Measuring only error states would assert no-overflow on empty regions, which is the vacuous-pass trap. |
| P4V-judge-reliability | The judge always emits a written verdict, even when its budget is exhausted: `VERDICT: NO VERDICT — budget exhausted after deciding C1–Cn`. Its delegation is one compact block (diff range, at most ten claims, required output format) and never the task narrative. One retry on silence; a second silence is recorded as an execution without verdict and the reviewer plus CI carry the decision. The judge is a pro model, so silent invocations are a cost bug. |
| P4V-share-css | The /notes/[noteId] share surface gets its own note-share.module.css for the page shell only (layout, loading text, error alert) and reuses note-document.module.css for the note document. Restating a document rule in the share module would fork the one module that exists to be shared. |

### Exit evidence (human, 2026-12-18)

P4V closed on 2026-12-18 with four task records (T58, T59, T60 and T61), all complete and merged: T58 tokens and the learner shell (`4107f63`, PR #134), T59 `/start` (`000b396`, PR #136), T60 `/sessions/[sessionId]` (`d1c622a`, PR #138), and T61 `/notes/[noteId]` (`077bb4f`, PR #141).

| # | Definition of done | Evidence |
| --- | --- | --- |
| 1 | Every learner surface renders with the shared tokens; no interactive control uses browser-default styling. | `apps/web/src/features/learner/learner.css` `:root` token set with `.learner-shell` scoping: `tokens.test.ts` computes every pair from parsed hex (text 15.64:1/17.22:1, muted 6.78:1/7.47:1, accent 6.65:1/7.32:1, border 4.49:1/4.94:1, focus 9.01:1/9.92:1) and its scoping scan rejects a bare `button { … }` with positive control. The four surface modules consume only those tokens and carry no raw colour or bare element selector: `learner-entry.module.css` (T59), `session.module.css` and `note-document.module.css` (T60), `note-share.module.css` (T61). T58–T61 Done entries. |
| 2 | No horizontal overflow and no clipped control at 1280x720 and 375x812 on all three routes, asserted in Playwright. | Playwright 47 passed: 6 player + 14 start layout + 3 start scans + 10 session layout + 4 session scans + 6 note layout + 4 note scans. `scrollWidth === clientWidth === 1280` at 1280x720 and `375` at 375x812 on `/start`, `/sessions/[sessionId]` and `/notes/[noteId]`; every control and rendered link inside the viewport; zero-width-element count `0` at both viewports in T59, T60 and T61; `/notes/[noteId]` also proves a stubbed 404 alert with zero overflow. |
| 3 | Every interactive element has a visible focus ring and a target of at least 24x24 CSS px, and every foreground/background token pair meets 4.5:1 for text or 3:1 for UI, computed in a test from the token values. | Token ratios computed in `tokens.test.ts` (above): text/muted/accent >= 4.5, border/focus >= 3.0. Focus-visible rules use `var(--learner-focus-ring)` and are asserted in Playwright on `/start` controls and the submit button; T59 labels are 24px high, the checkbox 24x24 and controls 44px; T60 controls are 44px with 24px labels; checklist minimums asserted in the `/start` and session layout specs. |
| 4 | The two signed player goldens are byte-identical after the phase and `pnpm verify` exits 0. | `player-at-1000.png` 20,628 bytes (sha256 `1cadc04efe54f2b51b33c4bd2789d7df4832cb5822b560404d3dfec2ee384a8b`) and `player-at-4600.png` 20,365 bytes (sha256 `e333f3927ba171d4ffbbfb26f77926ea13553d1fb0cb53761c84f2e48c40daa9`) unchanged through T58–T61; Playwright passes without regeneration. `pnpm verify` exit 0 at the close commit: contracts 12 files / 252 tests, scene 4 / 34, timeline 14 / 177, web 21 / 236, server 30 / 415. |

**Deliberately not closed by P4V:** the eight `requires human sign-off` WCAG 2.2 AA rows in `docs/TECHNICAL_DESIGN.md` §19, plus the T59–T61 new-state contrast rows, remain the human's to close; the `e2e` job is green but is still not a required status check in GitHub settings; P8 (visual design and asset pass) remains recorded in the frozen decisions and unsigned.

## P5 — Evaluation and quality gates

**Status:** complete
**Agreed:** human, 2026-12-18; closed 2026-12-19
**Objective:** make quality measurable before release through the documented evaluation tiers and human calibration.

### Frozen decisions (human, 2026-12-18)

| ID | Decision |
| --- | --- |
| P5-scope | P5 ships the mechanical tiers only: Tier 0 contract, Tier 1 determinism, Tier 2 physics, Tier 3 citation-gate and ledger checks, plus a labelled-fixture instrument self-test that makes no quality claim. Semantic Tiers 4-7 are not in P5: with every model in the pipeline a mock returning kind-keyed fixtures, they would measure fixtures, not a model. |
| P5-real-model | No real provider is signed in P5 and no API key is required. Semantic Tiers 4-7 land only after a separately signed real-provider ADR naming a provider, a pinned model ID, a per-lesson spend ceiling and the key handling. That ADR is a prerequisite, not a P5 task, and no phase number is assigned to the deferred tiers. |
| P5-harness | The harness lives at top-level evals/: Python 3.12 pinned in .python-version, uv with a committed uv.lock, pytest as the runner, httpx as the only HTTP client. No framework, no new CI service. |
| P5-mechanism | The harness is black-box: it calls the server over HTTP against a running instance (SCE_EVAL_BASE_URL, default http://127.0.0.1:8081). It never imports TypeScript packages and never shells out to pnpm. Pure-package unit tests stay vitest's job. |
| P5-ci | A new evals job in .github/workflows/ci.yml runs on pull_request and push to main with a 10-minute budget and the Postgres service available. It starts visible and unrequired, like e2e; the human may promote both to required checks after the first green runs. |
| P5-ground-truth | Ground truth lives in evals/fixtures/ as JSON with explicit expected values. Structural expectations (contract error codes, anchors, physics, citation ids) are derived from the code and owned by the tests; pedagogical labels are owned by the named human calibration owner and no agent writes them. At least ten labelled examples per rubric dimension are required before any tier may be called an evaluation. |
| P5-db | The harness uses a dedicated database sce_eval on the existing Postgres service. It creates and resets its own schema by migration and seeds deterministic fixtures. It never touches sce_dev or sce_test, asserted by a URL guard. |
| P5-toolchain-hygiene | The second toolchain is guarded: .prettierignore excludes evals/, .gitignore ignores .venv/, __pycache__/ and .pytest_cache/, CI runs uv sync --frozen, and AGENTS.md section 1.9's command table gains the eval command in the task that adds the CLI. |
| P5-dod-amend | DoD items 2 to 5 are amended to the tiers that actually ship: Tiers 0-3 and the instrument self-test run in P5; nightly Tier 3-4, weekly red team, release regression and real judge-versus-human agreement are deferred with the semantic tiers. Item 5's release gate stays a P7 obligation, stated as such rather than as a P5 deliverable. |
| P5-tasks | P5 is six tasks: T62 to T67. |
| P5-evals-cli | The harness CLI is `uv run python -m sce_evals.cli` with --tier taking a comma-separated list of registry names and --base-url defaulting to SCE_EVAL_BASE_URL then http://127.0.0.1:8081. T63 registers one name, health, so the CLI is exercisable before any tier exists; T65 registers 0, 1 and 2 and T66 registers 3. An empty registry that exited 0 would be a silent pass. |
| P5-evals-exit-codes | Exit 0 when every requested check passed; 1 when at least one check failed; 2 when the request itself is invalid (unknown tier name or bad arguments); 3 when the server cannot be reached. Four asserted codes, so CI can tell a misconfigured harness from a broken app from nothing listening. |
| P5-evals-env | The harness has its own evals/.env.example carrying SCE_EVAL_BASE_URL=http://127.0.0.1:8081. It is not added to the root or apps/server env files, because neither process reads it; the harness reads the environment variable and never the committed file. |
| P5-evals-http | One httpx client with explicit connect and read timeouts (10 s and 30 s) and no retries. A harness that retries hides the flakiness it exists to detect. Transport failures surface as a typed error the CLI maps to exit 3. |
| P5-evals-unreachable-test | The unreachable-server path is proved with httpx.MockTransport raising ConnectError, not a real closed socket: deterministic in CI, no port assumptions, and no skipped test. |
| P5-evals-python-pin | evals/.python-version pins 3.12 by minor version, not patch, so a patch release does not churn the pin. pyproject requires-python >=3.12 with httpx as the only runtime dependency and pytest as the only dev dependency. |
| P5-evals-all-alias | --tier accepts the reserved alias all, which expands to every registered tier in registry order. An all with an empty registry is exit 2 (misconfiguration), never exit 0. This replaces the plan's literal --tier 0,1,2 at T64: tiers 0-2 are T65's, so running that list today would exit 2. With the alias, the CI command never changes as T65, T66 and T67 register tiers. |
| P5-evals-ci-shape | The evals job is named evals, runs on pull_request and push to main, has timeout-minutes: 10 and no path filters, installs uv with the official setup-uv action pinned at a major tag verified via gh api before pinning, runs uv sync --frozen, starts the built server, waits for /health/live, then runs uv run python -m sce_evals.cli --tier all from evals/. |
| P5-evals-ci-no-db | Superseded by P5-evals-ci-db (T65). The T64 omission was deliberate rather than forgotten; the Postgres service, the dedicated sce_eval database, its migration, DATABASE_URL and the SCE_EVAL_DATABASE_URL guard arrived with T65. |
| P5-evals-required-pending | The evals job starts visible and unrequired, exactly as e2e did. Only the human changes branch protection; the agent may not add it to required checks, and the record names evals as the check to add once its first green run exists. |
| P5-evals-failure-proof | The proof that a failing harness fails the job is the CLI run against a local stub server whose /health/live fails, asserting a non-zero exit, plus a contract test asserting the workflow contains the command, the timeout and the triggers. No CI config is edited to fake a failure. |
| P5-evals-ci-db | Supersedes P5-evals-ci-no-db. The evals job gains the Postgres service, the dedicated sce_eval database, the migration applied against it, and DATABASE_URL pointing the server at sce_eval. Tier 1 determinism and Tier 2 physics need a built lesson, which needs a session, which needs a database; the health-only job T64 shipped could not run them. Tier 3's own SQL work stays T66's. |
| P5-evals-http-only | The harness remains HTTP-only: no psycopg and no new Python dependency beyond httpx and pytest. The database belongs to the server, not to the Python. |
| P5-evals-stateful-guard | Tiers that create sessions require SCE_EVAL_DATABASE_URL to end in /sce_eval; absent or different, the CLI exits 2 with a named message and makes zero HTTP calls. This is a tripwire against running stateful tiers against a dev server on sce_dev, not a proof — §16.3 says so. The variable is documented in evals/.env.example. |
| P5-tier0-scope | Tier 0 covers route-level contract responses only: the named envelope codes AGE_GATE_REQUIRED, VALIDATION_FAILED, SESSION_NOT_FOUND, LESSON_NOT_READY, NOTE_NOT_FOUND, plus success shapes. Unknown-primitive, missing-anchor and parameter-bounds checks remain vitest's, because the mock fixtures never emit an invalid primitive and so those are unreachable over HTTP. |
| P5-tier1-canonical | Determinism is compared after canonicalisation: every UUID-shaped string is replaced by a positional placeholder in encounter order and every ISO timestamp is replaced by a placeholder, then the two payloads are compared byte-for-byte; the seven-state SSE sequence is compared exactly. Ids and timestamps legitimately differ between runs; everything else must not. |
| P5-tier2-physics | The physics tier re-derives shadowLengthM = 1 / tan(radians(clamp(elevation, 1, 90))) at the documented 1 m reference height as an independent oracle rather than calling the app's helper, and asserts monotonic decrease with elevation and exactly 0 at 90. |
| P5-evals-ci-pytest | The evals job gains a uv run pytest step: the harness's own tests have never run in CI, because the job only ran the CLI. |
| P5-agent-emit-discipline | Every agent emits a written message at the end of every turn; the coder and reviewer emit a partial result when their budget runs out. Coder steps 55, reviewer steps 20, judge steps 12. The architect delegates every agent in one compact block and retries ONCE on a blank return; a second blank is recorded as an execution without result and the remaining evidence is the other agents plus CI. A blank return is never read as approval. |
| P5-tier3-db | Tier 3 needs SQL, so evals gains psycopg[binary] as a dependency (uv.lock committed). This is the first exception to the httpx-plus-pytest rule and is recorded, not silent. The connection is built only from SCE_EVAL_DATABASE_URL and re-asserts the /sce_eval suffix before connecting; sce_dev and sce_test are never reachable from the harness. |
| P5-tier3-seeding | State is created over HTTP (session with ageGateAccepted true, then POST /build, then GET /lesson). SQL is used only for assertions and for one fixture mutation that removes a cited claim from the stored packet payload so the citation gate can be exercised black-box. The mock never emits an unresolved claim id, so a tampered packet is the only honest way to reach the refusal. |
| P5-tier3-offline | Every tier-3 unit test runs offline with a fake db object and httpx.MockTransport, because the evals job runs uv run pytest before it starts the server. The live path is exercised by uv run python -m sce_evals.cli --tier all after the server starts. |
| P5-t67-labels | The labelled fixtures are drafted by the coder and approved by the human on the pull request before merge, which is the T44 precedent for a human-owned artefact. P5-ground-truth says no agent writes the pedagogical labels; drafting is not writing, and the report prints every label verbatim for the approval. |
| P5-t67-rubric | The self-test covers two rubric dimensions, grounding and level_appropriateness, with at least ten labelled examples each. Each example carries a short text, a binary human label, the stub's expected label and a one-line rationale. |
| P5-t67-agreement | Agreement is reported as raw agreement proportion and Cohen's kappa, both with the formula written out in the module docstring and in §16.1. When the chance-agreement term is 1 (every label in a dimension identical) kappa is reported as None with an explicit message, never 0.0 and never NaN. |
| P5-t67-stub | The stub instrument is a documented deterministic keyword rule per dimension, with no model, no network, no clock and no randomness. A stub that always agreed would make agreement 1.0 and the negative control meaningless. |
| P5-t67-no-quality | The check prints the literal sentence "No real model was called; this is a labelled-fixture instrument self-test and makes no quality claim." and a test asserts it. Tiers 4 to 7 remain deferred to a separately signed real-provider ADR. |

**In scope**
- Tier 0 contract, Tier 1 determinism, and Tier 2 physics on every commit. [DERIVED: docs/TECHNICAL_DESIGN.md §16]
- Tier 3 grounding nightly and Tier 4 judge nightly. [DERIVED: docs/TECHNICAL_DESIGN.md §16]
- Tier 5 red team weekly and at release; Tier 6 regression at release; Tier 7 human calibration at release. [DERIVED: docs/TECHNICAL_DESIGN.md §16]
- Judge-vs-human agreement reporting. [DERIVED: docs/TECHNICAL_DESIGN.md §16.1]
- Python evaluation harness per ADR 0009.

**Out of scope**
- Treating a judge-only score as release evidence.
- A live production monitoring service beyond what the release phase adds.

**Dependencies:** P2, P3, and P4.

**Definition of done**
1. Tier 0–2 tests run in CI on every commit.
2. Tier 3 citation-gate and ledger checks, plus the labelled-fixture instrument self-test, run in P5; the instrument self-test makes no quality claim.
3. Nightly Tier 3–4, weekly Tier 5 red team, release Tier 6 regression and real Tier 7 judge-versus-human agreement are deferred with the semantic Tiers 4–7 to a separately signed real-provider ADR.
4. The real-provider ADR names a provider, a pinned model ID, a per-lesson spend ceiling and key handling; it is a prerequisite, not a P5 task, and no phase number is assigned to the deferred tiers.
5. A failing tier blocking the release it gates remains a P7 obligation, stated as such rather than as a P5 deliverable.
6. The Python harness entry point, version, dependencies, and CI invocation are documented in ADR 0009.
7. `docs/TECHNICAL_DESIGN.md` §16 reflects the implemented tiers.

**Evidence required to exit:** CI/nightly run URLs, the harness command and output, the agreement report, and the red-team result.

**Scope-cut rule:** cut nightly breadth and persona variants first; keep contract, determinism, physics, grounding, and the human calibration check.

### Exit evidence (human, 2026-12-19)

1. **DoD item 1 — Tiers 0–2 run on every commit.** The `evals` job is a required status check (branch protection contexts: `check`, `test`, `build`, `e2e`, `evals`); `TIER_REGISTRY` in `evals/sce_evals/checks.py` holds `health`, `0`, `1`, `2`, `3` and `instrument`; the `evals` job in `.github/workflows/ci.yml` runs on `pull_request` and `push` to `main` with the Postgres 16 `sce_eval` service, `pnpm db:migrate`, `uv run pytest`, and `uv run python -m sce_evals.cli --tier all`. `cd evals && uv run pytest -q` passes 129 tests offline with nothing listening on 8081 (0.69 s at the close run; 1.46 s recorded at T67). The CI `evals` wall time across T65–T67 was 1 m 5 s–1 m 13 s against the 10-minute budget (T65 PR run `50403376434` 1 m 10 s; T66 PR run `50463616587` 1 m 5 s; T67 PR run `50471582932` 1 m 11 s; T67 post-merge run `50476579881` 1 m 13 s).
2. **DoD item 2 — Tier 3 citation-gate and ledger checks plus the instrument self-test.** Tier 3's positive tutor and note paths each write one cost-ledger row with `estimated_cost` `'0.000000'` and a real `artefact_id` join to `tutor_answers` or `notes`; the two tampered-packet refusals `TUTOR_CITATION_UNRESOLVED` and `NOTE_CITATION_UNRESOLVED` return 422 with zero new artefact and ledger rows, while the untampered control still answers. The instrument self-test's hand-computed agreement example (`a=[T,T,F,F]`, `b=[T,F,F,F]`) gives `p_o = 0.75`, `p_e = 0.5`, `kappa = 0.5`; the reported figures are grounding raw `0.7000` kappa `0.3478`, `level_appropriateness` raw `0.6000` kappa `0.2000`, overall raw `0.6500` kappa `0.2708` over n=20; the degenerate `p_e == 1` case reports kappa `None` with an explicit message, never 0.0 or NaN; the human label approval line is dated 2026-12-19, naming TJ as calibration owner.
3. **DoD item 3 — semantic Tiers 4–7 deferred, not deleted.** In `docs/TECHNICAL_DESIGN.md` §16 the Tiers 4–7 rows remain with `deferred — semantic tier; requires a separately signed real-provider ADR` in their Runs cell, and the `P5-real-model` frozen decision row names the prerequisite.
4. **DoD item 4 — the real-provider ADR is a prerequisite, not a P5 task.** `P5-real-model` records the real-provider ADR (provider, pinned model ID, per-lesson spend ceiling, key handling) as a prerequisite and assigns no phase number to the deferred tiers; nightly Tier 3–4, weekly Tier 5 red team, release Tier 6 regression and real Tier 7 agreement are deferred to it.
5. **DoD item 5 — the release gate is a P7 obligation.** `P5-dod-amend` amends item 5: a failing tier blocking the release it gates remains a P7 obligation, stated as such rather than as a P5 deliverable.
6. **DoD item 6 — ADR 0009 rewritten at T62 with zero `[OPEN]` markers.** ADR 0009 records the `evals/` tooling, Python 3.12 pinned in `.python-version`, `uv` with committed `uv.lock`, `httpx` and `pytest`, the HTTP-only black-box harness, the `evals` CI job, `sce_eval` isolation and ground-truth ownership.
7. **DoD item 7 — §16 reflects the implemented tiers.** `docs/TECHNICAL_DESIGN.md` §16.1 records the instrument, its two rubric dimensions (`grounding`, `level_appropriateness`), the raw-agreement and Cohen's kappa formulas, the ten-per-dimension floor, owner TJ and the no-quality-claim sentence; §16.3 records the shipped suites (`evals/tests/test_tiers012.py`, `evals/tests/test_tier3.py`, `evals/tests/test_judge_instrument.py`), commands and measures, and the `evals` CI invocation.

**What P5 deliberately does not claim:**
- No tier measures lesson or answer quality.
- The only model in the pipeline is a mock returning kind-keyed fixtures.
- Semantic Tiers 4–7 require a signed real-provider ADR with a pinned model ID, a spend ceiling and key handling.

A green `evals` job is a structural result, not a quality score.

**Open human items carried forward:**
1. The eight `requires human sign-off` WCAG 2.2 AA rows in `docs/TECHNICAL_DESIGN.md` §19 (1.4.1, 1.4.3, 1.4.11, 2.4.6, 2.4.7, 2.5.8, 3.2.2, 3.3.1) plus the T59–T61 new-state contrast rows remain the human's to close.
2. P8 (visual design and asset pass) remains recorded in the frozen decisions and unsigned.
3. The real-provider ADR is unsigned; semantic Tiers 4–7 remain deferred.
4. The P6 cost ceiling is frozen at $0.75 in P6's frozen decisions but not yet enforced, so the cost ledger records cost and enforces no limit.

## P6 — Hardening: security, privacy, cost, accessibility, performance

**Status:** complete
**Agreed:** human, 2026-12-19; closed 2026-12-20
**Objective:** close the non-functional gaps that would make a public lesson unsafe, inaccessible, too slow, or too expensive.

### Frozen decisions (human, 2026-12-19)

| ID | Decision |
| --- | --- |
| P6-no-auth | P6 is a no-authentication hardening phase. Accounts and cross-session ownership stay out of V1 (no OAuth, no accounts), so P6 adds no auth and claims none: no authentication, no accounts, no cross-session ownership; UUIDs are bearer capabilities; rate limits are availability and cost protection, not authorization. A future auth decision belongs to P7 or a separately signed phase and would touch every route and UI. |
| P6-boundary | P6 is controls, measurements and records, not new product capability: no accounts, no learner-facing redesign, no provider, no uploads. The edge behaviours P6 does change are named explicitly rather than smuggled under records: 413 over-size, 429 over-rate, request timeout, cost-ceiling refusal, expired-session 404 and purge deletion. |
| P6-limits | Fastify gets explicit limits with production defaults in code: body limit 64 KiB, request and handler timeout 15 s, connection timeout 10 s, and the SSE build-events route exempt from the request timeout but bounded by its own 5-minute stream deadline. Rate limits are per-route and per-IP in memory: 60 GET/min and 10 POST/min, returning 429 with Retry-After and the standard API envelope. @fastify/rate-limit is signed as the implementation, the same first-party family as @fastify/cors; it is configured per route. The limit configuration is injected into buildApp so tests pass generous limits rather than switching the check off, and at least one test exercises the production defaults. trustProxy stays off until P7 configures the edge, and P7 must add edge enforcement too: both layers, with the in-app values as the contract. In-memory-per-process is a recorded limitation for any future multi-instance deployment. |
| P6-log | One logger uses the request id as correlation id and records method, route, status and duration only. Learner text, topic text, generated content and any key never appear in a log, proved by a session-scoped sentinel test through the real logger. The source and client-bundle scan for *_API_KEY and NEXT_PUBLIC_*_API_KEY is a live control that proves absence today; with no provider adapter it can prove no more than absence, and the record says so. |
| P6-ssrf | The outbound fetch allowlist (scheme and host allowlist, private, loopback and link-local IPv4 and IPv6 blocked, redirect hops re-validated, enforced timeout) ships as a tested guard inside the platform module, and the platform boundary test that forbids raw fetch( outside it is a live control today. Amended at T78 (`P6V-wiring`, `P6V-pins-updated`): the allowlist validator has a production caller — the DeepSeek adapter calls outbound only through `guardedFetch` with `api.deepseek.com` allowlisted and https-only — so DoD item 2 is now a live boundary control plus a production-exercised guard. |
| P6-cost | The per-session ceiling is $0.75 across all artefact kinds (OPEN-13 resolved), enforced by one shared guard called before every provider call at builder stage boundaries and in the tutor and notes routes: it sums cost_entries.estimated_cost for the session and refuses at or above the ceiling. A refusal is the typed code COST_CEILING_REACHED with no contract change (the error-code schema is pattern-only), stops further provider calls, records a failed build event carrying that code, and writes no answer, note or ledger row for the refused call. No silent degradation to a cheaper model, because none exists. With every mock at 0.000000 the ceiling cannot be exercised by real spend: the proof is seeded non-zero ledger rows plus a priced fake adapter, and the record states that this proves the mechanism, not real-provider billing. sessions.budget_tokens stays a written-not-read placeholder, recorded as unused rather than left unexplained. |
| P6-repair | The repair retry bound is at most one repair and then a typed failure, shipped as a small bounded wrapper in platform/llm with a scripted fake provider proving no third call. Amended at T78 (`P6V-wiring`, `P6V-pins-updated`): the DeepSeek adapter is the production caller through `completeWithRepair`, so the bound is now a production control rather than a contract-level bound. |
| OPEN-5 | Resolved: 30-day retention from session creation for the session and every session-owned row. expires_at is set at creation from the injected clock (created_at + 30 days); a query-time filter makes expired sessions and their lessons, notes, questions and builds return their typed 404 immediately; a deterministic purge command deletes expired sessions and cascades to every session-owned table. Scheduling the purge is P7's; P6 owns the query-bottom and a tested deletion path. Deletion is irreversible and V1 has no user-facing withdrawal or export flow, recorded plainly. |
| OPEN-11 | Resolved: the reference device for the 30 fps floor is an Apple MacBook Air M1 (8 GB RAM) running Chromium stable at a 1280x720 viewport, profiled manually at release. If that machine is unavailable, the closest matching 2020-or-later laptop with integrated graphics is used and its exact model recorded with the profile. P6 ships the protocol and makes no fps claim: headless SwiftShader cannot stand in, fps is never a CI gate, and the measurement is a P7 release obligation. |
| OPEN-12 | Resolved: time-to-playable is p95 <= 60 s and p50 <= 30 s from POST /api/v1/sessions/:id/build to the first playable lesson frame, measured per release with the mock providers first, where it is expected to be near-instant. |
| P6-perf | P6 measures what it can today: the existing 50 ms drift ceiling, real built asset sizes against the documented transfer, avatar and texture budgets (reported honestly as no custom assets yet rather than passed on placeholders), and time-to-playable. The 30 fps floor is a human manual profile on the signed reference device, never a CI gate, and section 18's asset-budget script is created and made to report zero custom assets rather than claim a pass. |
| P6-a11y | The requires-human-sign-off rows in section 19 stay the human's, closed against a recorded sign-off sheet carrying a date; no agent ticks them. P6 adds automated browser evidence for real Tab traversal and activation, no keyboard trap, focus order, 200 percent zoom and reflow, text spacing, absence of reduced-motion-gated motion, visible narration and transcript, and 44 px targets. Captions are recorded as not-yet-applicable because no audio ships, and reduced motion as no motion to disable, rather than marked passed. |
| P6-purge-command | The purge is a repository command, pnpm db:purge-expired, added to the root scripts and to AGENTS.md section 1.9's command table by a human-authorised shell edit with the before and after disclosed. |
| P6-dod-amend | DoD items 2, 4 and 5 are amended to what P6 can prove. Item 2 becomes the live platform boundary control plus the tested unwired allowlist guard, deferred to the first real adapter. Item 4 becomes the asset-budget report, the time-to-playable measurement and the named reference-device profile, with no automated fps claim. Item 5 becomes automated browser evidence plus a human-owned sign-off register, with captions and reduced motion recorded as not-yet-applicable. Item 1 is recorded as a live absence-proving scan. Items 3, 6 and 7 are met as written. |
| P6-tasks | P6 is nine tasks: T68 to T76. |
| P6-limit-codes | Three new error codes, no contract change: PAYLOAD_TOO_LARGE (413), RATE_LIMITED (429), REQUEST_TIMEOUT (408). Fastify's own FST_ERR_* bodies are never surfaced: a shared setErrorHandler maps them to the existing envelope { error: { code, message, requestId, retryable } } and tests parse every one with ApiErrorSchema. |
| P6-limit-config | One limits module exports PRODUCTION_LIMITS — bodyLimitBytes 65536, requestTimeoutMs 15000, handlerTimeoutMs 15000, connectionTimeoutMs 10000, sseMaxMs 300000, rateLimit GET 60 per minute and POST 10 per minute per route per IP — and buildApp takes a limits argument defaulting to PRODUCTION_LIMITS. Tests pass generous values from ONE shared helper; no test switches the check off and no env var disables it. |
| P6-limit-timeout-test | Timeout behaviour is proved with small injected values (tens or hundreds of milliseconds) plus one assertion that reads the resolved production defaults. No test waits 15 seconds. |
| P6-limit-sse | Two separate knobs. An injected handler timeout must not cut a live SSE stream; an injected sseMaxMs closes an over-long stream at its deadline with the documented terminal signal. Both halves are tested; the 5-minute default is asserted, not waited out. |
| P6-limit-ratelimit | @fastify/rate-limit is configured per route, in memory, per IP, using the numbers above; its 429 body is reshaped to our envelope with Retry-After. trustProxy stays unset until P7 and is asserted unset. |
| P6-limit-evals-conflict | The evals job runs the P5 harness against a server on production defaults and the tier suite creates sessions. If the PR's evals job trips a 429, that is a conflict between P6-limits and the P5 suite: stop and report it for a human decision rather than raising the signed limit. |
| P6-log-mechanism | Fastify keeps logger: false and a hand-rolled apps/server/src/logging.ts writes the lines. Fastify's or pino's default request serializer logs headers, so a future provider key in a header would be logged; a closed field list makes that impossible rather than unlikely. No pino, no new dependency. |
| P6-log-fields | A request line has exactly these keys: level, msg, time, requestId, method, route, status, durationMs. Nothing else is accepted by the logger's type. `route` is request.routeOptions.url — the pattern, never request.url, because a query string can carry anything. |
| P6-log-correlation | requestId is request.id, the same value the API error envelope already carries as error.requestId. A test asserts the log line's requestId equals the envelope's for the same failing request, so the correlation is proved rather than assumed. |
| P6-log-config | The logger factory takes sink and now as constructor parameters, defaulting to process.stdout.write and () => new Date(). There is no LOG_LEVEL or other env var: a control is injected config, not an env switch, following P6-limits. |
| P6-log-console | No console.* call remains in apps/server/src non-test code; the two startup messages in index.ts go through the logger. A source scan enforces it with a positive control. |
| P6-log-web-scan | The client-side absence scan lives in apps/web as its own test: the only environment read in apps/web/src is NEXT_PUBLIC_API_BASE_URL, and no *_API_KEY or NEXT_PUBLIC_*_API_KEY literal exists. A source allowlist scan needs no build output, so it runs in the test job where .next does not exist. |
| P6-ssrf-scheme | Outbound URLs are https only. http, file, ftp, data, javascript and every other scheme are refused with the scheme named. A local http adapter needs its own signed change rather than being silently allowed. |
| P6-ssrf-allowlist | The host allowlist is an explicit parameter and denies by default: an empty allowlist refuses every host. No vendor host is baked into the module. |
| P6-ssrf-addresses | A host that is an IP literal is range-checked directly. Every resolved address is checked: IPv4 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/4, 240.0.0.0/4; IPv6 ::/128, ::1/128, fc00::/7, fe80::/10, 2001:db8::/32; and an IPv4-mapped IPv6 address (::ffff:0:0/96) is unwrapped and checked as the IPv4 address it carries. |
| P6-ssrf-redirects | Redirects are never followed automatically. Each hop is re-validated against the same scheme, allowlist and address rules, at most 3 hops, and a failing hop refuses the whole call naming the hop index. |
| P6-ssrf-timeout | The guard applies one outbound timeout, 10 000 ms by default, via an AbortSignal passed to the injected fetch. A timeout is a typed refusal, not a rejected library error. |
| P6-ssrf-fetch-injection | The fetch implementation is injected, so every test runs with a fake and no network. The rest of the server is still forbidden a raw fetch by the platform boundary test. |
| P6-ssrf-unwired-pin | A test asserts that nothing outside apps/server/src/platform imports the outbound guard today. The pin fails the moment a real adapter wires it, which is the signal to update the P6-ssrf record and DoD item 2's deferral rather than delete the test. Amended at T78 (`P6V-pins-updated`): the adapter wired it; the pin now asserts `deepseek.ts` imports `guardedFetch` with `api.deepseek.com` allowlisted and still fails a planted import outside platform/. |
| P6-cost-arithmetic | The ceiling is a string constant, PER_SESSION_COST_CEILING_USD = '0.75', and the spent total is summed and compared in SQL over cost_entries.estimated_cost as numeric. No JavaScript floating-point arithmetic is performed on money: the schema comment on estimated_cost already says a budget stop must not drift. A source scan asserts no module carries its own 0.75 literal — the constant is imported from budget.ts. |
| P6-cost-boundary | At or above the ceiling refuses; 0.750000 refuses and 0.749999 allows, both asserted with seeded rows. |
| P6-cost-status | The tutor and notes routes refuse with HTTP 402 and code COST_CEILING_REACHED, retryable false, parsed by ApiErrorSchema. No contract change: the error-code schema is pattern-only. The build path has no HTTP refusal; it fails inside the build with the same code in the failed build event. |
| P6-cost-enforcement | One shared function, checkSessionBudget(db, sessionId), is called before every provider call: at the start of each provider-calling builder stage (research, plan, compose per brief, direct per scene) and in the tutor and notes services before runTutor and runNotes. On refusal the build stops, the last build event is failed carrying COST_CEILING_REACHED, ready_at stays null, no later stage runs, and no artefact or ledger row is written for the refused call; the routes write zero tutor_answers, notes and cost_entries rows and never call the provider. |
| P6-cost-proof | Every mock writes ZERO_COST '0.000000', so the ceiling cannot be exercised by real spend. The proof is seeded non-zero cost_entries rows inserted by SQL plus a unit test of checkSessionBudget against a priced fake ledger. The record states plainly that this proves the enforcement mechanism and not real-provider billing. sessions.budget_tokens remains a written-not-read placeholder, named as such in section 17. |
| P6-repair-contract | One wrapper, completeWithRepair(provider, request, schema), calls the provider once; on PROVIDER_SCHEMA_MISMATCH only it makes exactly one repair call — same kind, same schema, promptVersion suffixed ':repair', user carrying a bounded failure summary — and never a third. A second schema failure returns a typed refusal REPAIR_EXHAUSTED naming attempts 2 and the underlying provider code. PROVIDER_ABORTED and PROVIDER_NO_FIXTURE are rethrown unchanged and never repaired: an abort is the caller's signal, not a model mistake. |
| P6-repair-accounting | The ok arm carries attempts and units (the provider call count, 1 or 2) so a caller can bill both calls; the wrapper writes no ledger row itself — the ledger stays the builder's and the routes'. The promptVersion suffix is what makes a repair distinguishable in provenance. |
| P6-repair-fences | Fence stripping of model output (GOTCHAS 5.5) is the adapter's job, not the wrapper's. The real adapter strips once and hands the failure to the wrapper for its one repair; the wrapper bounds attempts only. |
| P6-repair-unwired-pin | A test asserts nothing outside apps/server/src/platform imports repair.ts today. Like the SSRF pin, it fails the moment a real adapter wires the bound, which is the signal that a contract-level bound has become a production control. Amended at T78 (`P6V-pins-updated`): the pin now asserts `deepseek.ts` imports `completeWithRepair` while nothing outside platform/ imports `repair.ts`. |
| P6-retention-absent | Expiry is indistinguishable from absence. Every session-scoped route returns the same code it already returns for an unknown id — SESSION_NOT_FOUND — and GET /api/v1/notes/:id returns NOTE_NOT_FOUND for a note whose session has expired. No new error code and no contract change. |
| P6-retention-clock | The filter compares expires_at against the database clock (now()), not an injected JavaScript clock. Tests make a session expired by creating it with an injected creation clock set 31 days in the past. expires_at null means no expiry, which is how legacy rows behave; no backfill migration is added. |
| P6-retention-helper | One shared module, apps/server/src/db/retention.ts, owns RETENTION_DAYS = 30, the expiry predicate used by every read path, and expiresAtFor(now) = created_at + 30 days written at creation from the injected clock. No route hand-writes its own expires_at comparison. |
| P6-purge-safety | pnpm db:purge-expired refuses to run when DATABASE_URL is unset rather than defaulting to sce_dev, prints the target database name and the per-table row counts, deletes only sessions where expires_at is not null and expires_at <= now() and relies on the existing cascade, is idempotent, and supports --dry-run which prints the counts and deletes nothing. It never deletes a null-expiry session, a teachers row or app_meta. Scheduling the purge is P7's. |
| P6-perf-script | The asset-budget script is scripts/measure-assets.mjs. It exports pure measurement functions (parsePngDimensions, measureBuiltAssets, budgetStatus) and runs as a CLI when invoked directly. It measures the real built web assets under apps/web/.next/static and apps/web/public, reports counts and sizes, and with zero custom assets exits 0 printing the literal phrase "budgets not exercised: zero custom assets" with no pass or fail verdict. A missing build output directory is exit 2 naming the directory, because measuring nothing must not look like a clean measurement. |
| P6-perf-budgets | Budgets are the section 18 numbers: 10 MB total transfer, 5 MB per avatar asset, 2048 px maximum texture dimension. Exceeding any of them with a custom asset fails, naming the file and the budget. PNG dimensions are read from the IHDR header with no dependency; a texture in a format whose dimensions cannot be parsed fails closed naming the file rather than being assumed within budget. |
| P6-perf-ttp | Time-to-playable is measured from the POST /api/v1/sessions/:id/build request to the lesson becoming readable (GET /api/v1/sessions/:id/lesson 200), with mock providers, n=5 sequential builds in one test, reporting p50 and p95 elapsed and asserting the signed OPEN-12 targets of p95 <= 60 s and p50 <= 30 s. It runs against a listening app built with GENEROUS_TEST_LIMITS so the rate limiter does not distort the measurement. |
| P6-perf-first-frame | The browser-side "first playable lesson frame" part of the signed target is not measurable without the reference device. P6 measures to lesson-ready over HTTP and records plainly that first-frame time is a P7 manual release measurement on the Apple MacBook Air M1 reference device, with no automated fps claim anywhere. |
| P6-perf-protocol | section 18 records the reference-device manual profile protocol: the device profile plus the fallback laptop, Chromium stable at 1280x720 against the built production app, the steps, and the fields the result sheet must carry. P6 ships the protocol and the sheet; the measurement itself is a P7 release obligation. No quality preset is published and none is substituted. |
| P6-perf-no-root-script | No root package alias is added for the asset script. The command is node scripts/measure-assets.mjs, recorded in section 18 and SETUP_AND_VERIFY. AGENTS.md section 1.9 is not edited, so T75 needs no human-authorised shell edit. |
| P6-a11y-zoom | Headless Chromium has no zoom API, so 200% zoom is tested as a 640×360 CSS-px viewport, half of the 1280×720 baseline, and WCAG 1.4.10 reflow as 320×640 CSS px. The /player route is excluded from the 320 px reflow assertion because a 3D camera frame requires two-dimensional layout, which 1.4.10 exempts; the exclusion is recorded in the test comment and in §19, not left silent. |
| P6-a11y-targets | The AA gate is 24×24 CSS px per 2.5.8, the same number P4V-a11y set. 44×44 is 2.5.5 at AAA and is measured and reported as a count, never asserted as the gate. Both figures are printed so neither is confused with the other. |
| P6-a11y-nodep | No automated accessibility dependency is added: no axe-core, no jsx-a11y. Every check is a Playwright assertion against computed layout, focus and styles. Contrast ratios are measured from computed colours and reported as evidence only; the requires-human-sign-off rows stay unticked. |
| P6-a11y-motion-captions | Captions are recorded as not-yet-applicable because no audio element ships. Reduced motion has no motion to disable: a test asserts the page runs no animations under prefers-reduced-motion: reduce (document.getAnimations() has length 0 and no element carries a non-zero transition or animation duration) rather than marking either item passed. |
| P6-a11y-register | The human sign-off register is a table at the end of §19, one row per requires-human-sign-off item with the surface it concerns, the automated evidence that now exists, and a blank signature and date column. It is the sheet the human closes; no agent writes in the signature column and no existing status value changes. |
| P6-a11y-reflow-finding | If a learner page overflows at 320 CSS px, that is a genuine AA 1.4.10 defect. Fix it tokens-only in CSS with no change to the player route or the goldens, or record it as an open defect for the human. It is never resolved by dropping or weakening the 320 px assertion. |

**In scope**
- Secret handling, SSRF allowlist, log-content rules, and the no-auth boundary claim recorded in P6-no-auth. [DERIVED: docs/TECHNICAL_DESIGN.md §20; AGENTS.md §1.13]
- Per-session cost ceiling, repair retry bound, and cost ledger. [DERIVED: docs/TECHNICAL_DESIGN.md §17]
- Performance budgets and reference-device measurement. [DERIVED: docs/TECHNICAL_DESIGN.md §18]
- Accessibility contract and WCAG 2.2 AA review. [DERIVED: docs/TECHNICAL_DESIGN.md §19; AGENTS.md §1.12]
- Retention and deletion proof for stored data. [DERIVED: docs/TECHNICAL_DESIGN.md §13.1]

**Out of scope**
- New product capabilities.
- Kubernetes, multi-region, and self-hosted models. [DERIVED: docs/TECHNICAL_DESIGN.md §21]
- Uploads and PDF ingestion, which remain V2.

**Dependencies:** P3, P4, and P5.

**Definition of done**
1. No provider key exists in a client bundle or log; the source and client-bundle scan for `*_API_KEY` and `NEXT_PUBLIC_*_API_KEY` is a live absence-proving control, and with no provider adapter it proves no more than absence.
2. The platform boundary test forbids raw `fetch(` outside the platform module, and the tested unwired outbound fetch allowlist guard blocks private, loopback and link-local IPv4 and IPv6 ranges and re-validates redirect hops; the validator is deferred to the first real provider adapter.
3. A per-session cost ceiling stops a run at the documented hard limit.
4. The asset-budget report measures real built asset sizes and reports zero custom assets rather than a pass, time-to-playable meets the published targets, and the named reference-device profile is recorded; fps is never an automated or CI claim and no quality preset is substituted.
5. Automated browser evidence covers the keyboard path, focus order, 200% zoom and reflow, text spacing, absence of reduced-motion-gated motion, visible narration and transcript, and 44 px targets, with a human-owned sign-off register the human closes; captions and reduced motion are recorded as not-yet-applicable rather than passed.
6. Retention is explicit per table and a deletion test proves it.
7. `pnpm verify` exits 0.

**Evidence required to exit:** security test output, cost-stop test, performance trace, accessibility review, retention test, and `pnpm verify`.

**Scope-cut rule:** cut optional quality presets and non-critical telemetry first; never cut secret handling, cost stops, captions, or deletion proof.

### Exit evidence (human, 2026-12-20)

1. **DoD item 1 — no provider key in client bundle or log (`P6-dod-amend` item 1: amended to a live absence-proving control).** The original wording asked for a scan of the client bundle and logs; with no provider adapter the scan proves absence only, and the record says so. The server secret scan in `apps/server/src/logging.test.ts` and the web env scan in `apps/web/src/env-scan.test.ts` (3 tests: the only environment read in `apps/web/src` is `NEXT_PUBLIC_API_BASE_URL`, and no `*_API_KEY` or `NEXT_PUBLIC_*_API_KEY` literal exists) are live controls, each with positive controls that catch planted keys (`OPENAI_API_KEY`, `sk-live-…`, `NEXT_PUBLIC_LLM_API_KEY`) and a planted `console.log`. T70's closed-field request log sentinel cases show zero learner text (topic, audience, question), zero headers (`Authorization`/`Cookie` and no header key), zero query strings, and exactly the eight keys `level, msg, time, requestId, method, route, status, durationMs`, with `route` the pattern (`/api/v1/sessions/:id`), never `request.url`.
2. **DoD item 2 — outbound fetch ranges and redirects (`P6-dod-amend` item 2: amended to a live boundary control plus a tested but unwired guard).** The live control is the platform boundary test (`apps/server/src/platform/boundary.test.ts`) forbidding raw `fetch(` outside the platform module, with a positive control catching a planted probe. The tested, unwired allowlist and guarded fetch (`allowlist.ts`, `guarded-fetch.ts`, 74 tests (47 allowlist + 27 guarded-fetch)) block private, loopback and link-local IPv4 and IPv6 in both notations: ten IPv4 ranges and five IPv6 ranges, with an IPv4-mapped IPv6 address (`::ffff:127.0.0.1`, `::ffff:7f00:1`) unwrapped and checked as the IPv4 address it carries. Redirects are never followed automatically: each hop is re-validated against the scheme, allowlist and address rules, at most 3 hops (a four-302 chain refuses `TOO_MANY_REDIRECTS` at hop index 3 / hop count 4), `redirect: 'manual'`, and one 10 000 ms timeout. The validator has no production caller until the first real provider adapter (recorded deferral); the unwired pin test (`P6-ssrf-unwired-pin`) asserts nothing outside `apps/server/src/platform` imports `guarded-fetch.ts`.
3. **DoD item 3 — per-session cost ceiling, met as written.** The ceiling is `$0.75` across all artefact kinds, summed and compared in SQL over `cost_entries.estimated_cost` as `numeric` (no JavaScript floating-point arithmetic on money). Refusal is `COST_CEILING_REACHED`: HTTP 402 on the tutor and notes routes and a failed build event carrying the code on the build path; zero rows are written for the refused call. Seeded rows prove `0.750000` refuses and `0.749999` allows (plus `0.25 × 3` refuses), and a priced fake ledger proves the mechanism. With every mock at `0.000000` this proves the mechanism, not real-provider billing.
4. **DoD item 4 — reference device, asset budgets and quality preset (`P6-dod-amend` item 4: amended to the asset-budget report, time-to-playable and the named reference-device profile, with no automated fps claim).** `node scripts/measure-assets.mjs` exits 0 reporting `budgets not exercised: zero custom assets`, 1,809,892 bytes of build output and zero custom art (no avatars, no textures); the 10 MB / 5 MB / 2048 px budgets are unexercised until art exists. Time-to-playable with mock providers (n=5 sequential builds) was p50 ~101 ms and p95 ~136 ms against the signed 30 s / 60 s targets. The reference device is an Apple MacBook Air M1 (8 GB RAM) running Chromium stable at 1280x720, recorded with the fallback laptop and the manual profile protocol in §18; the 30 fps floor is a manual P7 release obligation, no automated fps claim is made, and no quality preset is substituted.
5. **DoD item 5 — accessibility checklist (`P6-dod-amend` item 5: amended to automated browser evidence plus a human-owned sign-off register).** Playwright evidence in `apps/web/e2e/a11y.spec.ts` (13 tests) runs on all four routes at 1280x720, 375x812 and 640x360, and the three learner routes at 320x640: real Tab traversal with Shift+Tab and no trap, every control's computed focus outline `solid 2px`, the 24 px AA 2.5.8 gate with 44 px reported as a count, 200% zoom as a 640x360 viewport and 1.4.10 reflow at 320x640 with the `/player` exclusion recorded, the injected 1.4.12 text-spacing check, `document.getAnimations()` length 0 under reduced motion, zero audio elements, visible narration and transcript, and contrast evidence 6.65:1 to 17.93:1. The 19-row human sign-off register at the end of §19 carries blank signature and date columns. Captions and reduced motion are recorded not-yet-applicable, not passed.
6. **DoD item 6 — retention explicit per table and deletion test, met as written.** A 30-day retention window from the injected creation clock; expiry is indistinguishable from absence (`SESSION_NOT_FOUND` / `NOTE_NOT_FOUND`, zero rows written); one shared expiry predicate and `expiresAtFor(createdAt)` live in `apps/server/src/db/retention.ts`; `pnpm db:purge-expired` refuses without `DATABASE_URL`; its per-table counts cover the 12 session-owned tables and reach zero on the expired session while the three `teachers` rows, `app_meta` and a null-expiry session survive; a second run is idempotent and `--dry-run` deletes nothing.
7. **DoD item 7 — `pnpm verify` exits 0, met.** Local `pnpm verify` exited 0 and CI is green on every required check.

**What P6 deliberately did not close:**
- The 19 human sign-off rows in §19 remain the human's to close; no agent ticked them.
- The 30 fps manual profile on the Apple MacBook Air M1 reference device is a P7 release obligation; P6 makes no fps claim.
- The asset budget is unexercised until art exists (P8): zero custom assets, so no budget is claimed as passed.
- The real-provider ADR is unsigned, so the SSRF validator and the repair retry bound remain unwired guards (with their pin tests) and semantic Tiers 4–7 are deferred.
- The `e2e` and `evals` jobs are both required checks, and neither replaces human sign-off.

## P6V — real provider seam

**Status:** complete
**Agreed:** human, 2026-12-31; closed 2027-01-01
**Objective:** make the provider seam real — one adapter behind LlmProvider, wired through the two controls P6 left deliberately unwired, and a ledger that meters real money for the first time. P7 cannot honestly precede it: a public deploy on MockLlmProvider serves one fixture lesson to every topic. P8 stays after P7 and unsigned.

**In scope:** the LlmCallResult port change; a DeepSeek adapter in apps/server/src/platform/llm/; provider selection at the composition root via LLM_PROVIDER; real estimatedCost through provenance into cost_entries; a local smoke run with the real key; updates to the two unwired-pin records.

**Out of scope:** TTS wiring (own ADR: TtsProvider carries timings, no audio), STT, any contract relaxation, real keys in CI or the evaluation harness, semantic Tiers 4–7 (a later signed decision).

**Dependencies:** P6.

**Definition of done**
1. One local smoke build with `LLM_PROVIDER=deepseek` produces a validated LessonView through the real adapter; `LLM_PROVIDER` unset or `mock` is unchanged.
2. The adapter calls outbound only through `guardedFetch` with `api.deepseek.com` allowlisted and https-only, and repairs at most once through `completeWithRepair`; proved offline with an injected transport and no network.
3. `estimatedCost` is computed in integer arithmetic from the response usage at the pinned prices, reaches `cost_entries`, and the $0.75 ceiling meters it.
4. The key stays out of logs, the web bundle, CI and the repository, and both secret scans plus the closed-field log stay green.
5. Test suites and CI stay keyless on the mock.
6. The two pin records say the guards now have a production caller.
7. `pnpm verify` exits 0.

**Evidence required to exit:** smoke run output (states, lesson id, ledger row and cost), offline adapter tests, CI green on every required check.

**Scope-cut rule:** cut tutor/notes real traffic first (build path only), never cut guard wiring, cost arithmetic, or key-safety scans.

### Frozen decisions (human, 2026-12-31)

| ID | Decision |
| --- | --- |
| P6V-purpose | A small phase between P6 and P7 whose job is to make the provider seam real: one adapter behind LlmProvider, wired through the two controls P6 left unwired, and a ledger that meters real money. P7 cannot honestly precede it. P8 stays after P7 and unsigned. |
| P6V-provider | DeepSeek direct (api.deepseek.com, OpenAI-compatible chat completions), key in apps/server/.env only. The model id is exactly the string the provider's own model list returns, verified in this session; a floating alias is never used (GOTCHAS 6.1). Pinned for estimation: published peak cache-miss prices, input $0.30 per M tokens and output $1.20 per M tokens. Off-peak is half price, so the estimate is conservative by design. |
| P6V-tasks | P6V is eight tasks: T77 the usage-and-cost port change, T78 the DeepSeek adapter with provider selection and guard wiring, T79 the local smoke evidence with the real key, T79B the failure diagnosis, T79C the real-model JSON contract and the adapter timeout, T79D the director prompt ordering rules and the ledger provider label, T79E the prompt-rule audit and the composer anchor-name rule, and T79F the validation-feedback repair. P7's numbering therefore begins after P6V; the earlier note that P7 starts at T77 is superseded. |
| P6V-port-usage | LlmProvider.complete returns LlmCallResult<T> = { value: T; usage: LlmUsage } with LlmUsage { inputTokens, outputTokens, estimatedCost }, because the ledger never prices and the stages have nothing else to carry the cost. Provenance gains estimatedCost; the builder and both routes write it instead of ZERO_COST. Under the mock usage is { 0, 0, '0.000000' } and nothing changes. |
| P6V-select | LLM_PROVIDER selects at the composition root: unset or mock keeps MockLlmProvider(DEV_LLM_FIXTURES) unchanged; deepseek builds the real adapter. LLM_PROVIDER=deepseek with LLM_API_KEY or LLM_MODEL missing fails fast at startup, never a silent fallback to mock. CI, the evals job and every test suite never set LLM_PROVIDER and stay keyless. |
| P6V-wiring | The adapter calls outbound only through guardedFetch with api.deepseek.com allowlisted and https-only, and repairs at most once through completeWithRepair; the adapter strips a single markdown fence first (P6-repair-fences). Exhaustion throws a ProviderError with an existing closed code — no new ProviderErrorCode. Both unwired-pin tests are updated: the guards now have a production caller and the pins assert the adapter imports them. |
| P6V-cost | The adapter computes estimatedCost from the response usage in integer arithmetic at the pinned peak rates and returns it as a six-decimal numeric string. A response with no usage is not metered as zero; it is a refusal. The $0.75 ceiling then meters real spend for the first time. |
| P6V-key-safety | The key value is never printed, logged, committed, sent to the web bundle, or placed in CI. Commands that need it source apps/server/.env inside the command and print only the response. The T70 closed-field logger and both secret scans stay green and unchanged. |
| P6V-tts | TTS is not wired in P6V. The Cartesia key and model sit in apps/server/.env unverified and unused; a real TTS needs its own signed ADR because TtsProvider returns timings and no audio — a contract change. |
| P6V-adapter | adapter at apps/server/src/platform/llm/deepseek.ts implements LlmProvider, posts to https://api.deepseek.com/chat/completions with system/user as two messages and pinned model id from configuration; Authorization header carries key never logged; strips at most one markdown fence; outbound only through guardedFetch allowedHosts ['api.deepseek.com'] https-only. |
| P6V-usage | adapter computes estimatedCost from response usage in integer arithmetic at pinned peak rates input $0.30 / output $1.20 per million tokens, six-decimal string; completeWithRepair carries and sums usage of both attempts so repaired call bills two calls. |
| P6V-errors | ProviderErrorCode gains PROVIDER_UNAVAILABLE for non-2xx/transport failure, PROVIDER_ABORTED for aborted signal, keeps PROVIDER_SCHEMA_MISMATCH for content unparseable/schema failure so single repair covers it; union internal, no contract changes. |
| P6V-per-scene-cost | composer provenance total split per brief before builder writes ledger rows so each scene_spec row has own compose cost not stage total. |
| P6V-keyless-test | pipeline.e2e no-key assertion rewritten: with LLM_PROVIDER unset/mock composition root wires MockLlmProvider even when LLM_API_KEY present; no test failure message includes env value; full server suite passes locally with real key in apps/server/.env and LLM_PROVIDER unset. |
| P6V-pins-updated | both unwired pins rewritten to assert adapter is production caller: deepseek.ts imports guardedFetch and completeWithRepair; P6-ssrf and P6-repair rows amended to say guards wired. |
| P6V-json-output | The adapter sends response_format: { type: "json_object" } and appends a JSON-only instruction to the request text: a single JSON object, no prose, no markdown fences, and a JSON Schema rendered from the caller's zod schema via z.toJSONSchema. This satisfies the provider's documented requirement that JSON output needs both response_format and the word json plus a shape in the prompt. The six stage prompt builders are not modified: the instruction lives in the adapter because the adapter is the only place that holds the caller's schema. If z.toJSONSchema throws for a schema (refinements, transforms), the adapter falls back to a schema-less JSON-only instruction and the caller is not asked to change the schema. |
| P6V-adapter-timeout | The DeepSeek adapter passes an explicit timeout to guardedFetch for LLM calls, set from the measured duration of the T79 research attempts (JOB 0) with headroom, so a real thinking-mode call is not aborted by the guard's 10 000 ms default. The guard default stays unchanged for any other caller. This amends P6-ssrf-timeout for the LLM call site only. |
| P6V-failed-billing | Recorded as deferred, not fixed here: cost_entries.artefact_id is a non-null uuid that points at a persisted artefact, and a failed or repair-exhausted attempt has none, so failed attempts are currently unbilled. Fixing it needs a ledger shape decision — a new artefact kind or a nullable artefact_id — which is its own task after the smoke passes. |
| P6V-director-prompt | The director prompt states the ordering rules the cue sheet must obey, because they are cross-cue constraints a JSON Schema cannot express: every teacher.point on a target needs a teacher.lookAt on the same target at or before that instant; a point must not come after the word that names its target; no second scene.setParam on a parameter without an intervening scene.animateParam; no non-camera cue inside a holdSilence window other than the hold itself; and each cue's track must match its primitive's track. It also carries the scene's declared anchors and the manipulable bounds, so the model is choosing from what the scene actually offers. |
| P6V-ledger-provider | provider joins the shared Provenance shape alongside model, promptVersion and units, sourced at the same place model is; recordCost stops defaulting provider to 'mock'. A ledger row that says mock while model says deepseek-flash is a provenance record that lies about who produced the artefact. |
| P6V-failed-billing-confirmed | Failed and repair-exhausted attempts remain unbilled and the deferral stands: cost_entries.artefact_id is non-null and points at a persisted artefact, and a failed attempt has none. The real unbilled spend of the four smoke sessions is recorded in the report so the deferral carries a number rather than an omission. |
| P6V-smoke-budget | A fresh budget of at most three smoke builds, with at most one diagnostic provider call per failed cycle. Stop at exhaustion and report. If the all-sessions ledger total passes $1.00, stop before the next cycle: a per-session ceiling cannot cap a multi-session exercise. |
| P6V-prompt-or-validator | When a smoke cycle fails at a validation rule whose constraint is absent from the prompt of the stage that produced the cue sheet, the fix is to state the rule in that prompt. The validator, the contract and the schema are never weakened to let model output through. |
| P6V-anchor-names | A SceneSpec anchor name is a short identifier-like name: lowercase ASCII letters and digits in dot-separated segments, at most 32 characters, no spaces, no colons, no claim ids and no sentences — for example sun, earth.axis, board.surface. The composer prompt states this rule and gives examples, because the anchor names it emits are what every downstream cue must cite by exact equality. The validator and the schema are unchanged; a schema-level anchor-name pattern would be a contract change needing its own signed decision. |
| P6V-smoke-budget-2 | A further budget of at most three smoke builds, with at most one diagnostic provider call per failed cycle, and the same $1.00 all-sessions stop line (84 rows, $0.379877 at the start of this budget). Stop at exhaustion and report. If a cycle fails at a rule the T79E audit already confirmed stated in the producing stage's prompt, that is model non-compliance: record it and stop rather than adding another prompt line. |
| P6V-sse-deadline | The 5-minute SSE stream deadline stays as signed. A real build can exceed it — cycle 1 closed at 300,001 ms — and that is intended: a client reconnects with Last-Event-ID and replays from build_events. The smoke procedure reads the terminal state from build_events when the stream closes at the deadline. Not a defect, recorded so it is not mistaken for one. |
| P6V-validate-repair | On a validateScene refusal the builder makes at most ONE repaired director call for that scene. The repair prompt repeats the original scene request, carries the validator's problems verbatim (cueId, rule, message) and the refused cue sheet, and asks for a complete corrected cue sheet. The repaired sheet replaces the refused one for that scene only; other scenes keep their sheets. A second refusal ends the build with VALIDATION_FAILED exactly as before, carrying the new refusal's rule, cueId and message. No validator, ordering rule, schema, threshold or ceiling is changed, and a refused sheet is never persisted as accepted. This is the rung after "state the rule in the prompt": the validator's own message is the feedback, not a new prompt line. |
| P6V-validate-repair-accounting | Every provider call is billed exactly once. A repaired scene's cue_sheet ledger row reports units equal to the number of director calls that produced that sheet (two with one repair) and their summed estimated_cost; when a repair is also refused, the calls already made are still recorded rather than lost. No new artefact kind, no ledger shape change, and no second ledger row per scene just for the repair. |
| P6V-validate-repair-cap | One repair per scene, never per build and never two. A scripted fake that refuses twice must show exactly two director calls for the scene and no third, with the build ending VALIDATION_FAILED. |
| P6V-smoke-budget-3 | A further budget of at most three smoke builds, with at most one diagnostic provider call per failed cycle, and the same $1.00 all-sessions stop line (98 rows, $0.452286 at the start of this budget). If a cycle fails at a rule the T79E audit confirmed stated in the prompt AND its one repair is also refused, prompt-and-repair remediation is exhausted: record it and stop. |
| P6V-anchor-naming-collision | Recorded observation, no change made here: the naming-word rule takes an anchor's last dotted segment, so a compound anchor such as beam.direct matches the ordinary word "direct" anywhere in the narration. Whether that is a legitimate naming or a false positive is a signed-validator question to review once the smoke passes. The rule is not loosened now. |

### Exit evidence (human, 2027-01-01)

1. **DoD item 1 — one local smoke build with `LLM_PROVIDER=deepseek` produces a validated LessonView through the real adapter; `LLM_PROVIDER` unset or `mock` is unchanged.** The passing run (budget-3 cycle 1, main `d80eb48`, built server started from `apps/server` on `sce_dev`) is session `58dc368c-671f-4d30-8bb4-70c3b30e3cb5`: create `201`, build `202`, build events `queued -> researching -> planning -> composing -> directing -> validating -> ready`, terminal payload `{"seq":7,"state":"ready","payload":{"message":"Lesson ready"},"createdAt":"2027-01-01T09:45:25.440Z"}`, elapsed 250,568 ms from the build POST to the ready event (SSE stream 250,609 ms). `GET /api/v1/sessions/:id/lesson` returned `200` and parsed with `LessonViewSchema`: lesson id `411bbe89-2a60-4369-b03d-13eb225e5a3b`, 7 scenes, `duration_ms` 97,750. The mock path is unchanged by `selectLlmProvider` (T78, `P6V-select`): `LLM_PROVIDER` unset or `mock` returns `MockLlmProvider(DEV_LLM_FIXTURES)` and `pipeline.e2e`'s rewritten no-key assertion proves it even with `LLM_API_KEY` present (`P6V-keyless-test`). The 2026-12-31 research failure and the later prompt-fix history are recorded in [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md) §17 and [SETUP_AND_VERIFY.md](SETUP_AND_VERIFY.md) §17.1, and the full failed-cycle records (T79 first run failed research; fresh budget 1 cycles 1–3 failed validation; budget-2 cycle 1 failed `POINT_AFTER_WORD` model non-compliance) are in [TASKS.md](TASKS.md).
2. **DoD item 2 — the adapter calls outbound only through `guardedFetch` with `api.deepseek.com` allowlisted and https-only, and repairs at most once through `completeWithRepair`; proved offline.** T78 shipped the adapter with an injected transport and no network: offline tests in `apps/server/src/platform/llm/deepseek.test.ts` prove the request shape, the bearer header set with the key absent from the request body, the appended instruction and the error messages, the single fence strip, and the `PROVIDER_UNAVAILABLE` / `PROVIDER_ABORTED` / `PROVIDER_SCHEMA_MISMATCH` mapping. That the key never reaches a log is T70's closed-field logger's proof (`logging.test.ts`). Both rewritten pins (`P6V-pins-updated`) assert `deepseek.ts` imports `guardedFetch` with `api.deepseek.com` allowlisted and `completeWithRepair`, while nothing outside `apps/server/src/platform` imports `guarded-fetch.ts` or `repair.ts`, and still fail a planted import outside `platform/`. The adapter's own `completeWithRepair` path — at most one repair then a typed failure, no third call — is proved offline by T78's `repair.test.ts` with a scripted fake; it is a separate control from the later validation-feedback repair. That validation-feedback repair (T79F, PR #198, merge ce76c45) did not fire on the passing run — all seven `cue_sheet` rows carry `units` 1 — and is proved by its own offline tests: one repaired director call per refused scene, never a second (`P6V-validate-repair-cap`), and the ledger `units` 2 plus summed cost (`P6V-validate-repair-accounting`).
3. **DoD item 3 — `estimatedCost` is computed in integer arithmetic from the response usage at the pinned prices, reaches `cost_entries`, and the $0.75 ceiling meters it.** The passing run wrote 16 non-zero `cost_entries` rows, all `provider` `deepseek`, model `deepseek-flash`, `prompt_version` `build-v1`, `units` 1, session total `0.091805`: `evidence_packet` `0.005276`, `lesson` `0.005442`, seven `scene_spec` `0.001351` / `0.003409` / `0.001072` / `0.001317` / `0.001216` / `0.000750` / `0.001145`, and seven `cue_sheet` `0.006322` / `0.009944` / `0.007268` / `0.009236` / `0.011425` / `0.009137` / `0.017495`. The all-sessions ledger after the run was 114 rows, `0.544091`, below the `$1.00` stop line (`P6V-smoke-budget-3`). The ceiling guard itself is still proved by seeded non-zero rows and a priced fake ledger (`P6-cost-proof`): this session's total is below the ceiling, so the real run shows the ledger metering real spend rather than triggering a refusal.
4. **DoD item 4 — the key stays out of logs, the web bundle, CI and the repository, and both secret scans plus the closed-field log stay green.** T70's closed-field logger and both secret scans (`apps/server/src/logging.test.ts`, `apps/web/src/env-scan.test.ts`) stayed green through T77–T79F, and their secret assertions are unchanged; one fixture field (`provider: 'mock'`) was added to `logging.test.ts` at T79D (commit `888e4cb`) for the `BuildDeps` provider shape. The key scan of the passing run's server log `/tmp/sce-smoke-b3c1-server.log` returned 0 hits for the key prefix, 0 for the full LLM key, 0 for the TTS key and 0 for `sk-`; no secret was printed, and the key was read only inside the smoke commands that needed it (`P6V-key-safety`).
5. **DoD item 5 — test suites and CI stay keyless on the mock.** CI, the `evals` job and every test suite run with `LLM_PROVIDER` unset on `MockLlmProvider`; the full server suite is 672 tests and passes locally with the real key sitting in `apps/server/.env` and `LLM_PROVIDER` unset (`P6V-keyless-test`). CI required checks (`check`, `test`, `build`, `e2e`, `evals`) are green on main `d80eb48`, the merge of T79F's closure.
6. **DoD item 6 — the two pin records say the guards now have a production caller.** The `P6-ssrf` and `P6-repair` rows in the P6 record were amended at T78 (`P6V-wiring`, `P6V-pins-updated`): the DeepSeek adapter is the production caller of `guardedFetch` and `completeWithRepair`, and both pins assert that while continuing to fail a planted import outside `apps/server/src/platform`.
7. **DoD item 7 — `pnpm verify` exits 0 and CI is green on every required check.** `pnpm verify` exited 0 on the P6V work landing on main `d80eb48`, and CI is green on every required check for those merged commits.

**What P6V deliberately does not close:**
- TTS is mocked: `MockTtsProvider` is the only `TtsProvider`, the Cartesia key and model sit in `apps/server/.env` unverified and unused, and a real TTS needs its own signed ADR because `TtsProvider` returns timings and no audio — a contract change (`P6V-tts`).
- Semantic Tiers 4–7 remain deferred to a separately signed real-provider ADR.
- Failed and repair-exhausted attempts are still unbilled: `cost_entries.artefact_id` is non-null and points at a persisted artefact, so a failed attempt has none (`P6V-failed-billing`, `P6V-failed-billing-confirmed`). T79F's caveat stands in two cases: an adapter repair-exhaustion error carries no usage and remains unbilled; and a post-call director refusal that measured usage is billed on the scene's `cue_sheet` row only on the repair path, where that row already exists — an initial director call that refuses post-call with a measured `DirectorRefusal.estimatedCost` returns before any `cue_sheet` row exists, so its usage is dropped and remains unbilled.
- The anchor naming-collision observation (`P6V-anchor-naming-collision`) is not loosened: a compound anchor such as `beam.direct` matching the ordinary word "direct" is a signed-validator question, to be reviewed now that the smoke has passed.
- The 30 fps manual profile on the Apple MacBook Air M1 reference device remains a P7 release obligation, and P8 is unsigned.

## P6W — learner flow in the browser

**Status:** agreed
**Agreed:** human, 2027-01-01
**Objective:** make the learner loop work in the browser for a stored lesson — create a session, trigger the build and watch its progress, play the validated lesson scene by scene in a silent 3D/DOM player with visible narration, ask grounded questions at the paused instant, and generate and read notes — while keeping the reference /player route and the two signed goldens byte-identical. Visuals and branding remain P8.

**In scope:** a stored-lesson read client and a pure lesson playlist; the build trigger with SSE progress on /sessions/[sessionId]; a deterministic placeholder layout for a stored SceneSpec; a stored-lesson player with scene sequencing; the session page integration with a live atMs, resume identity and moderation wiring; learner-flow browser evidence.
**Out of scope:** visual design, branding, assets, avatars and textures (P8); deployment, domains and edge/CORS production config (P7); authentication, accounts and ownership; a TTS vendor or any audio playback; a real moderation detector; changes to the research/plan/compose/direct prompts; native apps.
**Dependencies:** P3, P4, P6V.
**Definition of done**
1. From /sessions/[sessionId] a learner can trigger a build and watch its states, with replay after a reload and a typed failure payload, without curl.
2. A stored lesson plays scene by scene in the browser: playing, pause and resume, restart, a finished state, visible narration, and one control per declared manipulable (or none when a scene declares none).
3. The ask panel reads the paused lesson instant from the player, and a resume link carries session identity and lands the player at that global instant.
4. The moderation Pause lesson and Resume lesson controls act on the real player clock.
5. Both signed player goldens stay byte-identical and the reference /player route is unchanged.
6. pnpm verify and every required check exit 0.
**Exit evidence:** the learner-flow Playwright run, the playlist and layout unit proofs, the golden byte comparison, and the required checks on the merge commit.
**Scope-cut rule:** cut the moderation clock wiring and the resume-link query first, then per-manipulable controls; never cut the build trigger, scene sequencing, the atMs wiring, the goldens check, or the failure-state handling.

### Frozen decisions (human, 2027-01-01)

| ID | Decision |
| --- | --- |
| P6W-purpose | Make the learner loop work in the browser for a stored lesson while keeping the reference /player route and the two signed goldens byte-identical. Visuals and branding remain P8. |
| P6W-geometry | Option (b), a deterministic placeholder layout. buildStoredSceneLayout(spec) is a pure function from a SceneSpec to anchor and object positions: names matching the signed ten reuse the signed positions, every other declared anchor and object gets a stable slot ordered by id and kind. The reference /player path keeps ANCHOR_POSITIONS_M untouched, so the goldens stay byte-identical. No contract or schema change; P8 owns appearance. Options (a) signed-ten-only and (c) geometry in the contract were rejected at sign-off. |
| P6W-atms | Lesson time is sequenced. The global lesson instant is the sum of the scene durations, superseding P4-tutor-duration's maximum over scenes. The server's tutor bound and the client's playlist agree on that sum. This amends a frozen P4 decision and is recorded in ADR 0022; T81 implements it. Without it a paused instant in a later scene exceeds the old bound and is refused TUTOR_RESUME_OUT_OF_RANGE. |
| P6W-playlist | buildLessonPlaylist(lesson) and locateLessonInstant(playlist, atMs) are pure modules in packages/timeline. Each scene's utterances map to UtteranceMeasurement records (text dropped, keyed by utteranceId), each cue sheet resolves, and scenes carry startMs, endMs and durationMs with cumulative offsets. A resolve failure is a named error naming the scene, never a skipped scene. |
| P6W-build-panel | A BuildPanel on /sessions/[sessionId] posts the build, opens a native EventSource stream, shows the eight states in an accessible status region, closes the stream on ready or failed, replays from build_events after reload and reconnects with Last-Event-ID. The server's CORS allowedHeaders gain Last-Event-ID with no wildcard and no credentials. A 5-minute stream deadline close is a reconnect, not a failure. sessions.state stays queued and is never used for progress. |
| P6W-resume-identity | The resume link becomes /sessions/<sessionId>?atMs=<ms>, and a page load with that query resumes the player at that global instant. /player stays the reference fixture route and is not asked to choose a lesson. This closes P4-web-ask-atms. |
| P6W-moderation-clock | The moderation Pause lesson and Resume lesson controls act on the real player clock once the player is mounted on the session page, closing the P4-mod-pause-proof production deferral. |
| P6W-voice | P6W plays a silent lesson. TTS stays MockTtsProvider, no audio element exists, narration is visible text, and captions remain not-yet-applicable. A real TTS vendor is a separately signed ADR because TtsProvider carries timings and no audio. |
| P6W-goldens | player-at-1000.png (20,628 bytes) and player-at-4600.png (20,365 bytes) must remain byte-identical. Any pixel difference stops the task and requests a fresh human sign-off; goldens are never regenerated to make a test pass. |
| P6W-tasks | P6W is seven tasks: T80 the stored-lesson read and pure playlist, T81 the sequenced tutor bound, T82 the build panel and CORS header, T83 the stored-scene layout, T84 the stored-lesson player, T85 the session page integration, T86 the learner-flow evidence. P7 numbering therefore starts at T87. |
| P6W-tutor-bound-reuse | The server's lesson bound is computed by calling buildLessonPlaylist from @sce/timeline and reading its durationMs, so the server bound and the client playlist agree on one sum by construction rather than by two implementations of the same arithmetic. The tutor's resume bound (TUTOR_RESUME_OUT_OF_RANGE, 422) and the question atMs bound (VALIDATION_FAILED, 400) both read that one number. |
| P6W-build-panel-mount | BuildPanel probes getLesson on mount: 200 shows the ready state, 404 LESSON_NOT_READY shows the not-built state with the Build lesson button. The EventSource is opened only by a POST 202 or a 409 attach, never on mount, so a session that was never built does not hold an open stream (the server stream polls build_events and would otherwise hang until its 5-minute deadline). sessions.state is never read for progress; it stays queued. |
| P6W-build-events-testing | The panel takes the EventSource factory as a parameter defaulting to globalThis.EventSource, so jsdom tests drive frames with a fake and no test touches the network. The pure parser takes raw frame text and returns validated BuildEventView values keyed by id. |
| P6W-build-stream-lifecycle | The caller closes the EventSource on ready and on failed, and on unmount. A close with no terminal event (the 5-minute stream deadline) is a reconnect, not a failure: the browser reconnects with Last-Event-ID and the server replays from build_events. Never show an indefinite loading state. |
| P6W-build-cors | The server's CORS allowedHeaders become ['Content-Type', 'Last-Event-ID'], with no wildcard and credentials still false, proved by a preflight test naming last-event-id. |
| P6W-stored-layout-map | buildStoredSceneLayout(sceneSpec) is a pure function in apps/web/src/features/player/stored-layout.ts beside the reference anchor map. It returns a complete anchor position map that always contains all ten signed anchors at their reference positions, whether or not the stored SceneSpec declares them, because the camera poses and the teacher aim read them. A declared anchor whose name is one of the ten reuses that exact position. The map is a lookup table, not a draw list: signed anchors the spec does not declare are not drawn as scene art. |
| P6W-stored-layout-slots | Declared anchors that are not among the signed ten get deterministic slots: ordered by sorted name, fixed spacing, placed clear of the signed positions, finite, distinct from one another and from the ten. Object ids get the same treatment ordered by kind then id. The result is identical across repeated calls and across differently ordered declarations of the same names. |
| P6W-stored-layout-renderer | scene.tsx and teacher.tsx read anchor positions from a supplied map instead of importing the reference constants; the /player reference surface passes the existing reference map, so the rendered pixels are unchanged. Camera poses and framing are not changed to suit stored scenes. |
| P6W-stored-layout-guard | Any existing source scan that asserts a component does not read ANCHOR_POSITIONS_M is updated to the parameterised shape rather than deleted; the guard must still fail if a component goes back to reading the reference constant directly. |
| P6W-player-input | The stored-lesson player takes the LessonView and derives its playlist with buildLessonPlaylist. It does not accept a pre-built playlist, because a playlist and a lesson passed separately can disagree and nothing would catch it. |
| P6W-player-narration | The visible narration line comes from the lesson scene's utterances[].text, because UtteranceMeasurement deliberately drops text; the playlist is timing data only. Every utterance of the active scene is shown in order. No audio element, no speech synthesis: P6W plays a silent lesson (P6W-voice). |
| P6W-player-testability | The player takes an injectable scene boundary prop defaulting to the stored 3D scene, so jsdom tests mount the player with a placeholder and no WebGL mock is introduced (T32 precedent). |
| P6W-player-reuse | No second renderer and no second control surface. The stored scene is rendered by the existing scene.tsx from a description built from the SceneSpec plus the T83 layout; the essential controls are the existing DomFallback presentational component driven by the stored player's own callbacks. Extending a prop is preferred to forking either component. |
| P6W-player-boundary | Scene switching is discrete and exact: scene n owns localMs < durationMs and the switch happens at localMs === durationMs. Switching happens only on a discrete event — the clock reaching the boundary, an explicit restart, or a supplied global atMs — never from per-frame React state. |
| P6W-session-states | The session page stays a thin server component; a client wrapper owns four states: loading, error (typed code in role="alert" with a working retry), not-built (404 LESSON_NOT_READY shows BuildPanel only, because asking or generating notes without a lesson can only fail), and ready (stored player plus AskPanel, NotesView and ModerationControls). |
| P6W-build-to-ready | BuildPanel gains an optional onReady callback invoked once when the stream reports ready; the wrapper then re-fetches getLesson and moves to the ready state. BuildPanel is hidden once the lesson is ready and no rebuild control is added to the UI; the wrapper owns the probe so two components do not probe getLesson independently. |
| P6W-player-control | StoredLessonPlayer exposes an imperative control ref: getGlobalAtMs(), pause() and resume(). The global instant is the active scene's playlist offset plus its local time. AskPanel reads it at submit time only — never per-frame React state — and the moderation Pause lesson and Resume lesson callbacks call the same control, closing the P4-mod-pause-proof production deferral. |
| P6W-ask-live-atms | AskPanel gains an optional readAtMs: () => number used at submit time; the existing numeric atMs prop stays for the ?atMs= seed and for existing tests. This closes P4-web-ask-atms. |
| P6W-resume-href | The transcript resume link becomes /sessions/<sessionId>?atMs=<ms>, and a page load with that query passes atMs to the player, which resumes at that global instant. /player?at= stays the reference route and is not touched. |
| P6W-e2e-ready-stub | The a11y and session-layout specs stub GET /lesson to 200 with a fixture lesson so the ready state's controls are the asserted surface; the not-built state gets its own case. No existing assertion is deleted; tab order and control lists are updated for the player and for the hidden Build lesson button. |

## P7 — Deploy and first public release

**Status:** not-started  
**Agreed:** pending-human  
**Objective:** put the hardened product on the first public release shape and prove a fresh deployment.

**In scope**
- Deployment evolution from local to the first public release. [DERIVED: docs/TECHNICAL_DESIGN.md §21]
- CI gate, managed PostgreSQL, object storage only if required by the chosen release shape, and monitoring. [DERIVED: docs/TECHNICAL_DESIGN.md §21]
- Release notes, version bump, and the human release gate. [DERIVED: AGENTS.md §1.16]
- A fresh-clone deployment check.

**Out of scope**
- Kubernetes, multi-region, and self-hosted models. [DERIVED: docs/TECHNICAL_DESIGN.md §21]
- Any feature not already accepted in P1–P6, P6V and P6W.
- P6W's learner-flow work is signed separately and is not re-opened by P7; a change to it is its own signed decision.

**Dependencies:** P5, P6, P6V, and P6W.

**Definition of done**
1. A clean clone deploys with the documented environment variables and a managed PostgreSQL instance.
2. CI is green on the release commit and the release branch is protected.
3. `/health/live` and `/health/ready` behave correctly in the deployed environment.
4. A real lesson completes end to end with grounded citations and notes.
5. Monitoring and a rollback path are documented and exercised once.
6. Release notes state the version, scope, and known limitations.
7. The human release gate is recorded, the release version is decided, and the setup tag remains on the setup-complete commit.

**Evidence required to exit:** deployment URL, CI run, health output, end-to-end lesson record, rollback note, release notes, and the tag object.

**Scope-cut rule:** cut monitoring breadth and non-essential deployment automation first; never cut health checks, rollback, the end-to-end lesson, or the human release gate.

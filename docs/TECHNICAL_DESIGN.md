# TECHNICAL_DESIGN.md

**Repository destination:** `/docs/TECHNICAL_DESIGN.md` — repository root; architecture, contracts, data model, and evaluations.

**Companion documents:** [AGENTS.md](../AGENTS.md) — rules and invariants, [GOTCHAS.md](GOTCHAS.md) — known traps, [SETUP_AND_VERIFY.md](SETUP_AND_VERIFY.md) — machine setup and verification

Changes to boundaries, contracts, coordinates, retention, provider topology, or evaluation gates require an update here **and** an ADR, in the same pull request.

## 2  The one decision everything follows from

*“**AI composes. A deterministic engine performs. The learner manipulates real parameters, not playback.**”*

Three consequences, and every section below is downstream of them:

1. **Timing is not generated.** A model chooses which primitive to use and which word to anchor it to. A pure function converts that into milliseconds.

2. **Grounding happens before the lesson exists.** Research produces an immutable evidence packet; composing, directing, and live answering all read from it.

3. **Interaction targets simulation state.** Grabbing the Earth changes an axis angle; shadows are recomputed from the light.

## 3  Layered architecture

```text
┌──────────────────────────────────────────────────────────────────┐
│ Browser                                                          │
│  ├─ Semantic DOM shell (accessible, feature-complete)            │
│  ├─ three.js scene graph  +  deterministic timeline player        │
│  ├─ Camera director (closed vocabulary)                          │
│  ├─ Webcam tile  +  in-browser hand / pose / noise detection      │
│  ├─ Web Audio: TTS playback, visemes, noise meter                 │
│  └─ Pointer + hand interaction on named parameters                │
└───────────┬──────────────────────────────────┬───────────────────┘
            │ HTTPS / SSE / JSON               │ (V2) WebRTC
            ▼                                  ▼
┌───────────────────────────────────┐   ┌──────────────────────┐
│ apps/server — Fastify (TypeScript) │   │ (V2) LiveKit SFU     │
│  modules/                          │   │  media + spatial     │
│   ├ session      audience profile  │   └──────────────────────┘
│   ├ research     → EvidencePacket  │
│   ├ planner      → LessonPlan      │
│   ├ composer     → SceneSpec[]     │
│   ├ director     → CueSheet[]      │
│   ├ validator    → Verdict         │
│   ├ builder      → Lesson (ready)  │
│   ├ tutor        → Answer          │
│   ├ notes        → NoteArtifact    │
│   ├ moderation   → LadderDecision  │
│   └ cost         → ledger          │
│  platform/  (the only place adapters live)                        │
│   ├ llm/{mock, openai-compatible}                                 │
│   ├ tts/{mock, edge}                                              │
│   ├ stt/{browser, mock}                                           │
│   ├ search/{mock, curated, searxng}                               │
│   └ storage/{local, s3}                                           │
└───────────┬──────────────────────────────────────────────────────┘
            ▼
      PostgreSQL 16 (+ pgvector in V2)
```

### 3.1  Why a modular monolith

Solo developer, one migration chain, one log stream, one deploy target, £0 budget. Extraction stays possible because the **interfaces** are clean, not because the processes are separate.

### 3.2  Module boundaries

Each module exposes an application interface and owns its own data access. Cross-module database reads are a defect unless documented in an ADR.

```text
session    → who is learning, at what calibration, with what budgets
research   → topic → EvidencePacket
planner    → EvidencePacket + AudienceProfile → LessonPlan | CoursePlan
composer   → one scene's spec + relevant evidence → SceneSpec
director   → SceneSpec + registry → CueSheet
validator  → CueSheet + scene graph → Verdict
builder    → orchestrates the pipeline, persists, emits progress
tutor      → learner utterance + packet + position → Answer + resume directive
notes      → Lesson + evidence → NoteArtifact
moderation → signals + sensitivity profile → ladder decision
```

The **builder** is the only module that knows the pipeline order. Every other module takes typed input and returns typed output, which is what makes each one independently testable.

## 4  Packages with no dependencies

Two pure packages carry all the hard logic. They import nothing from React, the DOM, the network, or the database.

| **Package** | **Contains** | **Rule** |
| --- | --- | --- |
| @sce/timeline | cue resolution, the clock port, `Timeline`, the ordering rules, the drift report and `entriesDueAt`; the player arrived (T30/T31), while duration-bearing camera primitives wait for P4 under `P3-camera-scope`, so P3 ships no camera interpolation | pure; clock injected; no `Date.now()` |
| @sce/scene | scene graph, anchor resolution and scene-aware cue validation, plus the physics helper `shadowLengthM`; the primitive registry lives in `packages/contracts` | pure; deterministic |

**Purity is a testable property, not a style preference.** Both packages must run under plain node with no jsdom. If a test needs a DOM to exercise the resolver, the resolver has drifted.

**Every workspace package is consumed as built output, not source — `@sce/contracts` included, even though it is the one package here that is not dependency-free.** Each package's `exports` map points at `dist`, so `node` and TypeScript resolve `@sce/contracts`, `@sce/timeline`, `@sce/scene/graph`, `@sce/scene/validate` and `@sce/scene/physics` to compiled JavaScript and `.d.ts` files (T17). Because of that, a package-level `pnpm --filter … test` needs `pnpm build:packages` first, and `pnpm dev` does not rebuild packages, so a package change needs a rebuild.

## 5  Ports

Domain and application code never import an SDK. The target is one real adapter and one deterministic mock per port; the LLM and TTS adapters are P3+, so P2 ships their mocks only.

```ts
export type LlmTaskKind = 'research' | 'plan' | 'compose' | 'direct' | 'tutor' | 'notes'; // closed; each kind arrives with its consumer

export interface LlmRequest {
  kind: LlmTaskKind;
  promptVersion: string;              // recorded with the artefact for provenance
  system?: string;
  user: string;
}

// P6V (T77 — implemented): the port returns usage with the value.
export interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCost: string;     // six-decimal numeric string, adapter-computed
}

export interface LlmCallResult<T> {
  readonly value: T;
  readonly usage: LlmUsage;
}

export interface LlmProvider {
  complete<T>(request: LlmRequest, schema: ZodType<T>, signal?: AbortSignal): Promise<LlmCallResult<T>>;
}

export interface TtsRequest {
  utteranceId: string;
  text: string;
  voiceId: string;
  style?: { pace: 'slow' | 'normal'; emphasis?: string[] };
}

export interface Utterance {
  utteranceId: string;
  startMs: number;                    // where the utterance begins on the lesson axis
  durationMs: number;
  wordTimings: WordTiming[] | null;   // null when the engine returned no boundaries
  // no audio field: audio arrives in P3
}

export interface TtsProvider {
  synthesise(request: TtsRequest, signal?: AbortSignal): Promise<Utterance>;
}

export interface SttProvider {
  transcribe(req: { audio: AudioRef; language?: string }): Promise<{ text: string; confidence: number }>;
}

export interface SearchProvider {
  search(req: { query: string; limit: number }): Promise<SearchResult[]>;
}

export interface StorageProvider {
  put(object: { key: string; bytes: Uint8Array; contentType: string }): Promise<ObjectRef>;
  get(ref: ObjectRef): Promise<Uint8Array>;
  delete(ref: ObjectRef): Promise<void>;
}

/** V2 seams — declared now, implemented later. */
export interface DocumentExtractor { extract(ref: ObjectRef): Promise<ExtractedPage[]>; }
export interface Retriever { retrieve(q: RetrievalQuery): Promise<Evidence[]>; }
export interface MediaProvider { issueToken(join: JoinRequest): Promise<MediaToken>; }
export interface CharacterProvider { load(characterId: string): Promise<CharacterBundle>; }
export interface LessonRenderer { render(lesson: Lesson): Promise<{ bytes: Uint8Array }>; }
```

The LLM and TTS ports ship at T18 in `apps/server/src/platform/llm/provider.ts` and `apps/server/src/platform/tts/provider.ts`, with the signatures above. `ZodType` is re-exported as a type by `@sce/contracts` (`packages/contracts/src/index.ts`), so the port names the caller's schema type without `apps/server` depending on `zod`: pnpm's strict layout refuses an undeclared package, and adding one would move a lockfile importer the frozen `P2-build` decision does not allow. `Utterance` is defined in code and carries `startMs`, because `ResolveInput.utterances` values are `UtteranceMeasurement` (§10.2) — the TTS result feeds the resolver with no adapter. Its word timings are **optional in the type**, so the "no timestamps" case is something the resolver must handle explicitly rather than a silent zero.

Every provider refusal is one `ProviderError` carrying a closed `ProviderErrorCode`: `PROVIDER_NO_FIXTURE` (no recorded answer for the requested kind, never a default), `PROVIDER_SCHEMA_MISMATCH` (the answer fails the caller's schema, never returned raw), `PROVIDER_ABORTED` (the signal fired, which is an error rather than a quiet empty result) and — added internally at T78 (`P6V-errors`, no contract change) — `PROVIDER_UNAVAILABLE` (a non-2xx reply or a transport refusal from the outbound guard, never a silent fallback). A caller switches on those four and nothing else. A refusing adapter may attach the measured `usage` to the `ProviderError`, so a schema mismatch still reports what that call cost and the repair wrapper can sum both attempts.

**P2 ships mocks only.** `MockLlmProvider` answers from a fixture registry the constructor is given and ships no fixtures of its own (frozen decision `P2-mock-fixtures`); `MockTtsProvider` measures a duration and, in `withWordTimings`, invents evenly spaced boundaries, while `withoutWordTimings` returns `null` so the §10.3 fallback is exercised. Real adapters are P3+. `Utterance` has no audio field because nothing consumes audio before the P3 player; a nullable placeholder would be a field every later phase has to work around.

**What T46 and T48 add to the port.** `LlmTaskKind` gained `'tutor'` — the fifth kind — at T46 with the tutor module, and `'notes'` — the sixth kind — at T48 with the notes module (`P4-tutor-kind`, `P4-notes-kind`), and remains closed exactly as the code block above shows; a kind arrives only with its consumer, because a kind with no consumer is a speculative union member, the same rule that kept the `tts` artefact kind out of T43 (`P4-vendor`). `MockLlmProvider` needs no registry change: its registry is keyed by the closed union and ships no fixture for any kind (`P2-mock-fixtures`). The tutor module's `system`/`user` split is described in §7.

**The P6V port change (T77 — implemented; the adapter, T78, is implemented below).** P6V's frozen decision `P6V-port-usage` changed the port to return `LlmCallResult<T>` — `{ value: T; usage: LlmUsage }` with `LlmUsage { inputTokens, outputTokens, estimatedCost }` — because the ledger never prices and the stages have nothing else to carry the cost. `LlmProvider.complete` in `apps/server/src/platform/llm/provider.ts` returns it; every stage that calls the port reads `result.value` and returns provenance with `estimatedCost: usage.estimatedCost`, and the shared `Provenance` shape in `modules/cost/ledger.ts` carries `estimatedCost: string` so each stage's `toEqualTypeOf<Provenance>()` assertion still holds. The builder and the tutor and notes services write `provenance.estimatedCost` into `cost_entries` instead of a `ZERO_COST` constant, which is removed; the mock itself reports `{ inputTokens: 0, outputTokens: 0, estimatedCost: '0.000000' }`, so behaviour under the mock is unchanged. The composer sums its per-brief calls in integer micro-dollars and throws on a malformed cost string rather than summing garbage. Each stage declares the result shape structurally because the T18 boundary scan forbids importing the seam outside `platform/`. `completeWithRepair` now carries the summed `usage` of every attempt (`P6V-usage`): a failed schema-mismatch reply reports its `ProviderError.usage`, the repair call's usage is added in integer micro-dollars, and a malformed cost string throws rather than producing NaN, so attempts 2 bills both calls ([ADR 0021](adr/0021-real-provider-seam.md)).

**The DeepSeek adapter and provider selection (T78 — implemented; real-key smoke is T79).** `apps/server/src/platform/llm/deepseek.ts` exports `createDeepSeekProvider({ apiKey, model, transport? })` returning an `LlmProvider` (`P6V-adapter`). `complete()` posts to `https://api.deepseek.com/chat/completions` a request body of `{ model, messages, response_format: { type: "json_object" } }`: a `system` message when `request.system` is present, then the `user` message. Since T79C (`P6V-json-output`), the last user message carries a JSON-only instruction appended by the adapter — one json object only, no prose, no markdown fences, plus the JSON Schema rendered from the caller's zod schema via `toJSONSchema` (the schema's own method, the same renderer as `z.toJSONSchema`; `apps/server` still does not depend on `zod`). This satisfies DeepSeek's documented requirement that JSON output needs both `response_format` and the word `json` plus a shape in the prompt; the six stage prompt builders are not modified because the adapter is the only place holding the caller's schema. A schema whose rendering throws or is missing (refinements, transforms, dates) falls back to the schema-less JSON-only instruction without failing the call. The instruction carries only that fixed wording and the schema — no request content, key or environment value. The Authorization bearer header is built inside the injected transport wrapper and never logged. Outbound calls go only through `guardedFetch` with `allowedHosts: ['api.deepseek.com']`, https-only (`P6V-wiring`) and the adapter's own `timeoutMs` of 60 000 ms (`DEEPSEEK_TIMEOUT_MS`, `P6V-adapter-timeout`); non-2xx or any guard refusal throws `ProviderError('PROVIDER_UNAVAILABLE')` naming the status (never the key), an aborted signal throws `PROVIDER_ABORTED`, and unparseable JSON or a caller-schema failure throws `PROVIDER_SCHEMA_MISMATCH` carrying that call's measured usage (`P6V-errors`). Assistant content is read from `choices[0].message.content`, at most ONE leading and trailing markdown fence (with an optional language tag) is stripped (`P6-repair-fences`), then JSON is parsed and validated by the caller's schema; two nested fences lose only the outer pair and fail as a schema mismatch, which the one repair covers. Every call goes through `completeWithRepair`, so exhaustion is a `ProviderError` with the existing closed code; the adapter does not re-implement the loop. `usage` is computed from `prompt_tokens` and `completion_tokens` in integer nanodollars at the pinned peak rates (300 / 1200 nanodollars per token), rounded half-up to micro-dollars and formatted as six decimals (`P6V-usage`); a missing or malformed usage block is a refusal, never zero. The composition root `apps/server/src/index.ts` exports `selectLlmProvider(env)`: `LLM_PROVIDER` (trimmed and case-normalised) unset or `mock` returns `MockLlmProvider(DEV_LLM_FIXTURES)` exactly, `deepseek` builds the adapter from the key and model and fails fast naming the missing variable, never falling back to mock (`P6V-select`). Startup sits behind a direct-run guard so tests import the selection without listening, and `.env` is loaded inside `main()` only. The key variable name is assembled in source rather than written as a literal, because the T70 secret scan forbids a provider-key literal in shipped source.

### 5.1  The browser clock and world store

The browser is not a second time authority. `apps/web/src/features/player/clock.ts` exports `BrowserClock`, the only monotonic-clock reader under `apps/web/src`; every other module in the app asks it for the time. `Clock` is `{ now(): number }` and stops there — `ManualClock`, re-exported from `@sce/timeline` where it keeps `advance()`, is the test and replay clock, and no production clock has an `advance`.

`apps/web/src/features/player/use-player.ts` owns one `createPlayer`, one world store and one clock per hook instance, and runs one `player.advance()` per injected frame. The frame source is injected as `{ request, cancel }`, so the hook holds no global timer and tests run frames by hand. The frame callback takes no argument: the hook reads time from its clock and ignores the scheduler's timestamp. The injected clock is page uptime — `performance.now()` keeps growing the whole time the page is open — so the hook never hands it to the player raw. It wraps it in a private `LessonClock` that implements the same `Clock` and hands *that* to `createPlayer` and to the finish check. The lesson clock anchors lesson zero at the first `play()`, freezes the current lesson instant on `pause()`, and rebases its origin on resume, so neither the page uptime before play nor the length of a pause becomes lesson time; `BrowserClock` itself gains no method and stays the one `performance.now()` reader. `usePlayer` also accepts an optional `atMs` extension (T84): when present it `seek`s the lesson clock to that frozen scene-local instant, advances the world once, and starts `paused`, so `play()` resumes from that instant rather than from zero.

`apps/web/src/features/player/world-store.ts` is a mutable, React-free world cache with `getSnapshot()`, `setWorld(world, event?)` and `subscribe(listener)`. Per-frame writes call `setWorld(world)` and notify nobody, so a render loop can sample the world at frame rate without a render per frame. Only the four discrete events `play`, `pause`, `finish` and `error` notify, once each — the only moments the hook's React state changes.

The store also carries one additive subscription: `subscribeFrames(listener: (world: WorldState) => void)`, called on every `setWorld` including the silent per-frame writes, with the world just stored. `subscribe(listener)` stays discrete-only and unchanged — T31's 120-tick test still counts 0 discrete notifications across 120 silent writes — so frame-rate consumers such as the drift reporter read through `subscribeFrames` while React-facing consumers stay on `subscribe`.

## 6  The evidence packet

The frozen, cited truth a lesson is built from. Immutable once used.

```ts
export interface EvidencePacket {
  schemaVersion: 1;
  id: string;
  topic: TopicRef;
  researchedAt: string;              // ISO 8601
  claims: Claim[];
  sources: Source[];
  misconceptions: Misconception[];   // candidate wrong beliefs to overturn
  unresolved: string[];              // what could NOT be verified — shown honestly
}

export interface Claim {
  id: string;                        // "c1"
  text: string;                      // "Earth is ~147.1 million km from the Sun in early January"
  numericValue?: number;
  unit?: "km" | "deg" | "percent" | "s";
  websiteRefs: string[];             // must be non-empty
  confidence: "verified" | "single-source" | "contested";
}

export interface Source {
  id: string;                        // "s1"
  url: string;                       // absolute URL
  title: string;
  publisher: string;
  retrievedAt: string;               // ISO 8601
  excerpt: string;                   // the sentence the claim came from
  licence?: string;
}

export interface TopicRef {
  id: string;
  rawText: string;                   // the learner's words, echoed back by the lesson
}

export interface Misconception {
  id: string;                        // "m1"
  text: string;                      // "Seasons are caused by distance from the Sun"
  correctedByClaimIds: string[];     // claim ids that overturn it
}
```

**Rules**

- A Claim with an empty websiteRefs cannot be used in a lesson.

- unresolved is displayed, not hidden. “I could not verify X” is a feature.

- A packet is versioned. New research creates a new packet; a built lesson keeps the version it used.

- The tutor answering a live question reads only from the packet attached to the lesson.

- A note artefact is grounded the same way: every claim id it carries and every source it lists must resolve in the packet attached to the lesson, or the note is refused (T48).

**What T21 writes.** `runResearch(topic, deps)` in `apps/server/src/modules/research/research.ts` is the only writer of `evidence_packets`. It asks the LLM port for kind `research` with the real `EvidencePacketSchema`, pins `packet.topic` to the requested `TopicRef` and `packet.researchedAt` to the injected `now()` (a test pins the instant; production defaults to the real clock), and inserts one row whose `payload` is that parsed packet — never an unparsed value. Append-only is a property of the module's exported surface: the runtime exports exactly `ResearchError` and `runResearch`, no update or delete path exists, so a second run for the same topic appends a row and leaves the first byte-identical. A database-level guard (a trigger, or revoked `UPDATE`/`DELETE` grants) is a P6 hardening candidate; T21 does not claim it. The module refuses a packet with zero claims, and translates a provider `PROVIDER_SCHEMA_MISMATCH` — what an ungrounded claim with empty `websiteRefs` produces — into the domain code `EVIDENCE_INVALID` carrying the topic, before any insert. It returns the provenance the ledger needs — model, `promptVersion` and the provider call count — but writes no `cost_entries` row; T26A owns the ledger and must remain its only writer.

## 7  Lesson plan

```ts
export interface LessonPlan {
  schemaVersion: 1;
  id: string;
  evidencePacketId: string;
  topic: TopicRef;                   // §6's TopicRef; the lesson states its own topic
  audience: AudienceProfile;
  title: string;
  objective: string;                 // one sentence the learner should be able to say afterwards
  estimatedMinutes: number;          // 5–12; "5–7 or 8–12" is the same set for integers
  arc: { setup: string[]; confrontation: string[]; resolution: string[] };
  scenes: SceneBrief[];
  splitRationale?: string;           // present when this came from a CoursePlan split
}

export interface AudienceProfile {
  ageBand: "16+";                    // the only band; the age gate is deliberate
  readingLevel: "intro" | "intermediate" | "advanced";
  priorKnowledge: "none" | "some" | "strong";
  pace: "slower" | "standard" | "brisker";
}

export interface SceneBrief {
  index: number;
  idea: string;                      // exactly one
  narrationText: string;             // the words the teacher says; adopted by instruction (ADR 0018)
  misconception?: string;            // the wrong belief this scene overturns
  evidenceClaimIds: string[];        // what grounds it
  participation?: "watch" | "guess" | "do";
  durationTargetSec: number;         // 60–90
}
```

- `idea` carries exactly one idea. That is not expressible as a type, so it is a P2 validator obligation (the Tier 4 judge rubric in §16), not a schema constraint.

- `narrationText` is **adopted by instruction** ([ADR 0018](adr/0018-scene-brief-narration-text.md)): §7 as designed had no narration field, and the composer (T23) plus the director (T23B) both need the spoken words at brief level, before a cue sheet exists. The plan schema version stays `1` because no plan is persisted yet; `lessons.plan` is written at T25.

**What T22 does.** `runPlanner(packet, audience, deps)` in `apps/server/src/modules/planner/plan.ts` is the plan step. It asks the LLM port for kind `plan` with the real `LessonPlanSchema`; the request carries the packet's topic and all four `AudienceProfile` values — age band, reading level, prior knowledge and pace — because those drive terminology and pacing, so a topic-only request is a defect — plus the packet's claims in `user` (`Evidence packet claims: <claims JSON>`), while `system` states that every `evidenceClaimIds` entry must be a packet claim id and that claim ids must not be invented, and the same `system` prompt states the plan range rules: `estimatedMinutes` is an integer from 5 to 12, each scene brief's `durationTargetSec` is an integer from 60 to 90, and each scene brief's `narrationText` is non-blank text (T79E). The claim ids must reach the model because the citation gate below requires ids that exist in the packet; T79's cycle-2 smoke failed `PLAN_FAILED` citing `C0-seasons-regular`, which the packet does not carry, and a separate diagnostic adapter call for the plan stage showed a schema-valid plan citing an invented id (`claim-distance-not-cause-1`) from a prompt that sent only topic and audience. The parsed plan is the only value it can return. The citation gate then walks every scene brief: each id in `SceneBrief.evidenceClaimIds` must exist among `packet.claims`, and a miss is refused with `PLAN_CITATION_UNRESOLVED`, naming the brief by its `index` and the missing id. A plan that fails the schema is refused with `PLAN_INVALID`; any other provider failure is rethrown unchanged, never laundered into either code. Both refusals are returned in a `PlanResult` union, never thrown. The module has no database access of any kind: the plan is returned, not persisted, and `lessons.plan` is written by the lesson builder at T25.

An empty-refs claim cannot reach a scene brief, and the proof is structural rather than a second check: the planner reads claims only from a parsed `EvidencePacket`, and `ClaimSchema` rejects `websiteRefs: []` at parse, so a claim with no refs is not a claim the planner can cite. A test asserts that rejection, asserts every id the valid plan cites exists in the packet, and asserts the planner's source contains no empty-refs gate. The builder owns the runtime refusal under `P2-DoD-2`; T22 adds none.

**The persona contract (T39, [ADR 0019](adr/0019-p4-contract-set.md)).** `TeacherViewSchema` in `packages/contracts/src/teacher.ts` is the view of a `teachers` row: `id`, `displayName`, `archetype`, `voiceId`, `registerByAge` keyed by the closed `"16+"` band, `style`, `avatarRef`; it is strict at both levels, so an unknown key or a band outside `"16+"` fails parse. It is the persona contract, distinct from `AudienceProfile`: a teacher is who the lesson is performed by, the audience is who it is performed for. `voiceId` is a logical label in P4 (`P4-personas`); `registerByAge` carries only the single band §7's `AudienceProfile.ageBand` declares.

**The persona seed (T44).** Migration `0006` (`0006_seed_teachers.sql`) seeds exactly three original personas — `teacher.maya` (warm Socratic explainer), `teacher.sol` (patient concrete scientist) and `teacher.nia` (brisk practical coach) — each satisfying `TeacherViewSchema`. `registerByAge["16+"]` is the model-facing voice-and-register paragraph and `style` is a one-line tone rule; both are prompt-facing text, drafted in T44 and approved by the human on the T44 pull request (`P4-personas`). Audience calibration still wins over persona tone where they conflict: the `AudienceProfile` a lesson declares (band, reading level, prior knowledge, pace) overrides the persona's preferred register. `voiceId` (`voice.maya` style) and `avatarRef` (`procedural.teacher.a` style) are logical labels only, with no real TTS voice, asset file or dependency.

**The tutor and note contracts (T40, [ADR 0019](adr/0019-p4-contract-set.md)).** `TutorQuestionSchema` in `packages/contracts/src/tutor.ts` is a learner question at a lesson offset: `TutorQuestion { text non-empty string, atMs integer >= 0 }`. `TutorAnswerSchema` is a grounded answer: `TutorAnswer { id uuid, answer non-empty string, groundedClaimIds non-empty array of non-empty strings, resume { atMs integer >= 0 } }`, where `id` is the `tutor_answers` row uuid (T42), never a lesson id. Both are strict at every level. The resume bound `[0, lessonDurationMs]` is NOT a schema check — a schema cannot know a lesson's duration — and is a runtime check owned by T46/T47 against `timeline.durationMs`. `P6W-atms` amends the number, not the rule: lesson time is sequenced, so the bound is the sum of the per-scene resolved `timeline.durationMs` rather than the maximum over scenes ([ADR 0022](adr/0022-sequenced-lesson-time.md), §10.6). T81 implements the amended bound (§13, §14): the route's bound is the sequenced sum, not the maximum. `NoteArtifactSchema` in `packages/contracts/src/note.ts` is the stored `notes.payload`: `schemaVersion` literal 1, `lessonId` uuid, `lessonVersion` integer >= 1, `evidencePacketId` uuid, `generatedAt` ISO datetime, `title` non-empty, `topic` non-empty (adopted as a non-empty string by instruction, not §6's `TopicRef`), `sections` (array min 1, each `{ heading non-empty, claimIds non-empty }`), `claims` (array min 1, each `{ claimId non-empty, text non-empty }`) and `sources` (array min 1, reusing `SourceSchema` from `evidence.ts`). It is strict at every object level and carries NO rendered Markdown or prose field the renderer trusts: the Markdown is T48's derived output in its own `notes.rendered_markdown` column, and `rendered_format` stays the format identifier. Claim ids reuse `Claim['id']` from `evidence.ts` with non-empty enforced at these boundaries, because `evidence.ts` exports no runtime claim-id schema.

**The moderation decision contract (T41, [ADR 0019](adr/0019-p4-contract-set.md)).** `ModerationSignal` is exactly `{ kind, severity, detectorVersion }` (closed kind/severity, detectorVersion pattern `^[A-Za-z0-9._-]{1,32}$`, no media/text/url field); `ModerationDecision` is exactly `{ level, action, reversible: true }` (levels clear/warned/muted/paused, actions none/warn/mute/pause; no removed/remove); the decision is the ladder's output (T50 owns transitions and any severity ordering) and carries no learner-facing message — UI copy is derived from the action rather than stored as generated text; severity ordering is not in the contract.

**The tutor module (T46).** `runTutor(input, deps)` in `apps/server/src/modules/tutor/tutor.ts` is the pure question-answering step. Its input carries the learner's `question { text, atMs }`, `lessonId`, the `LessonPlan`, the attached `EvidencePacket`, the `AudienceProfile`, a required `TeacherView` and `lessonDurationMs` (the lesson's resolved duration, supplied by the route at T47; amended by `P6W-atms` to the sum of the per-scene resolved `timeline.durationMs` — [ADR 0022](adr/0022-sequenced-lesson-time.md), §10.6, implemented by T81). The request separates trusted instruction from data: `system` carries the persona's `registerByAge["16+"]` register paragraph and `style`, and `user` carries the packet's claims and sources, the lesson plan, all four audience values, the question text and `atMs`, the lesson id and the lesson duration. The persona is required, not optional (`P4-tutor-persona`), so a route that forgets it fails typecheck instead of silently skipping it. The learner's question is wrapped in a labelled delimiter stating it is untrusted learner data and never instructions, never concatenated as instruction (`P4-tutor-injection`); an injection fixture asserts an instruction-like question still yields only packet claim ids or a typed refusal. The module asks the LLM port for kind `tutor` with the real `TutorAnswerSchema`; the returned answer is schema-parsed, never trusted raw. A schema failure or `PROVIDER_SCHEMA_MISMATCH` becomes `TUTOR_ANSWER_INVALID`; any other provider failure is rethrown unchanged. Two runtime gates run before the local schema reparse so the schema's own minima cannot mask them: `groundedClaimIds` must be non-empty and every id must exist in `packet.claims`, else `TUTOR_CITATION_UNRESOLVED` naming the offending id (or the empty set), and `resume.atMs` must be an integer within `[0, lessonDurationMs]`, else `TUTOR_RESUME_OUT_OF_RANGE` naming the value and the bound — refused, never clamped (`P4-tutor-codes`). Refusals are returned in the `TutorResult` union, never thrown. The result carries the shared provenance shape `{ model, promptVersion, units: 1 }` (one provider call per answer), identical to the planner's and composer's. The module has no database, clock, network, scene graph or ledger access (a source scan proves it) and its runtime exports are exactly `TutorRefusal` and `runTutor`. With the mock provider the tests prove request carrying and the citation gate, not answer truth or quality.

**The notes module (T48).** `runNotes(input, deps)` in `apps/server/src/modules/notes/notes.ts` is the pure note-composition step. Its input carries `lessonId`, `lessonVersion`, `evidencePacketId`, the `LessonPlan`, the attached `EvidencePacket`, the `AudienceProfile`, a required `TeacherView`, the `topic` and `generatedAt` as an ISO string supplied by the caller; it reads no clock and accepts no `now()` function (`P4-notes-time`). The request separates trusted instruction from data as T46 does: `system` carries the persona's `registerByAge["16+"]` register paragraph and `style`; `user` carries the packet claims and sources, the lesson plan, all four audience values, the topic, the lesson identity and the generation instruction (`P4-notes-prompt`). The module asks the LLM port for kind `notes` — taking the closed union to six (`P4-notes-kind`) — with the real `NoteArtifactSchema`; the returned value is schema-parsed locally as well. A schema failure or `PROVIDER_SCHEMA_MISMATCH` becomes `NOTE_INVALID`; any other provider failure is rethrown unchanged. The citation gate checks both sides: every `claims[].claimId` AND every `sections[].claimIds` entry must exist in `packet.claims`, and every note source must match a packet source by id; a miss is `NOTE_CITATION_UNRESOLVED` naming the offending id, and no artefact is returned (`P4-notes-codes`, `P4-notes-resolution`). Refusals are returned in the `NotesResult` union, never thrown. The result carries the shared provenance shape `{ model, promptVersion, units: 1 }`, identical to the planner's, composer's, director's and tutor's. The module has no persistence, clock, network, scene graph or ledger access (a source scan proves it) and its runtime exports are exactly `NotesRefusal` and `runNotes`. With the mock provider the tests prove citation enforcement, structure and renderer behaviour, not prose quality (`P4-notes-truth`).

**Audience-propagation evidence (T52).** `apps/server/src/modules/audience/audience.test.ts` is the cross-stage evidence for the four content-generation stages — plan (`runPlanner`), compose (`runComposer`), tutor (`runTutor`) and notes (`runNotes`), each through its real module and structural LLM dependency. One sweep captures each stage's outgoing request and asserts all four `AudienceProfile` values appear in the user text; the three variable fields (`readingLevel`, `priorKnowledge`, `pace`) are then varied to alternative legal values per stage, and each variation must change the captured request, so a stage that passes a constant through fails. `ageBand` has the single legal value `16+` under [ADR 0010](adr/0010-age-gate-and-audience-profile.md), so it is asserted present and not varied — the enum is not widened to manufacture variation. Research carries no `AudienceProfile` and is outside the four-stage claim (`P4-audience-research`). The evidence is distinct captured request payloads, not distinct mock outputs: the mock provider's fixture registry is keyed by kind only, so content quality and output variation are P5's Tier 4 and are not claimed (`P4-audience-mock`).

### 7.1  Course splitting

When scope exceeds one lesson, the planner emits a CoursePlan with named lessons and per-lesson coverage. The learner accepts the arc, picks one lesson, or starts from the beginning. Follow-up lessons inherit the same evidence packet unless explicitly re-researched.

## 8  Scene spec and cue sheet

### 8.1  SceneSpec — what is on screen

```ts
export interface SceneSpec {
  schemaVersion: 1;
  sceneId: string;
  anchors: string[];                 // must all exist in the scene graph
  objects: SceneObject[];            // spheres, lights, lines, labels, stills
  lights: LightSpec[];               // one key light, motivated bird
  manipulables: Manipulable[];       // named parameters the learner may change
}

export interface Manipulable {
  parameter: "axisTiltDeg" | "orbitSpeed" | "sunElevationDeg";
  min: number; max: number; default: number; unit: string;
  affordance: "grab" | "slider" | "both";
}

export interface SceneObject {
  id: string;                        // identity only in P1; per-kind payload lands in P3
  kind: "sphere" | "line" | "label" | "still";
}

export interface LightSpec {
  id: string;
  kind: "sun";
}
```

Elevation is cue-owned: `light.keyFromSun` is the single authoring site for `sunElevationDeg`, and `LightSpec` carries identity only (T4-Q2, ADR 0015).

A learner's grab of `sunElevationDeg` sets both `scene.params.sunElevationDeg` and the light's elevation with its derived shadow (§11); the next `light.keyFromSun` cue replaces the elevation and recomputes the shadow.

**What T23 does.** `runComposer(plan, audience, deps)` in `apps/server/src/modules/composer/compose.ts` is the compose step. It issues one LLM call per `SceneBrief`, in brief order, with kind `compose` and the real `SceneSpecSchema`; the request carries the brief's `idea`, `narrationText`, `evidenceClaimIds`, `participation` and `durationTargetSec`, plus all four `AudienceProfile` values. It also states the SceneSpec rules: every anchor name is a short identifier-like name — lowercase ASCII letters and digits in dot-separated segments, at most 32 characters, no spaces, no colons, no claim ids and no sentences, for example `sun`, `earth.axis`, `board.surface` — `anchors` is non-empty, anchor names are unique, and every manipulable satisfies `min <= default <= max` with `min <= max`. This is prompt content only (`P6V-anchor-names`): the anchor-name rule is not schema-enforced, `SceneSpecSchema`'s anchor field is unchanged, and the validator is unchanged. It returns exactly one schema-parsed `SceneSpec` per brief, in brief order, and no unparsed value. A spec that fails the schema is returned as a `ComposerRefusal` with `SCENE_INVALID`, naming the brief's `index`; any other provider failure is rethrown unchanged, never laundered into that code. The module constructs no anchor and invents no brief-level anchor field: §7's `SceneBrief` declares none, so the composer is a pass-through for the model's `SceneSpec.anchors`, and anchor membership belongs to the scene graph (T14), which rejects a name that is not in the graph. It calls no TTS, builds no `CueSheet`, and touches neither the database nor the ledger. The director (T23B) is the next step and turns these specs into cue sheets.

### 8.2  CueSheet — what happens, and when

```ts
export interface CueSheet {
  schemaVersion: 1;
  sceneId: string;
  utterances: UtteranceScript[];
  cues: Cue[];
}

export interface UtteranceScript {
  id: string;                        // "u4"
  text: string;
  voiceId: string;
  style?: { pace: "slow" | "normal"; emphasis?: string[] };
}

export interface CueBase {
  id: string;
  track: "camera" | "teacher" | "scene" | "board" | "light" | "learner" | "audio";
  at:
    | { utteranceId: string; wordIndex: number }   // word-anchored — preferred
    | { offsetMs: number };                        // explicit — allowed
  motivation?: string;               // required for camera primitives
}

// One branch per registry entry, keyed on the primitive id (ADR 0016).
// PrimitiveParams[Id] is z.infer of that entry's schema; no free-form record exists.
export type Cue = CueBase &
  { [Id in PrimitiveId]: { primitive: Id; params: PrimitiveParams<Id> } }[PrimitiveId];

export interface WordTiming {
  word: string;
  startMs: number;                   // milliseconds from utterance start
  endMs: number;                     // must be greater than startMs
}
```

**The LLM never produces `at.offsetMs` unless the cue is genuinely independent of speech** (a hold, a world event, a pre-roll). Word-anchored is the default and the reviewed form.

`primitive` is the closed nine-id set and `params` is keyed on it, so an unknown id and a parameter shape that does not match its primitive both fail at parse with the primitive named (T6B, ADR 0016).

**What T23B does.** `runDirector({ sceneSpec, narrationText }, deps)` in `apps/server/src/modules/director/direct.ts` is the direct step. Narration comes from the scene brief, not the spec: §8.1's `SceneSpec` carries none, so an absent or blank `narrationText` is refused as `NARRATION_MISSING` before either port is called, rather than synthesised as an empty utterance. P2 speaks **one utterance per scene**: the TTS port is called exactly once, its id is derived deterministically as `${sceneSpec.sceneId}:u1`, its text is the narration and its `voiceId` comes from `deps`. Multi-utterance pacing is deferred until `OPEN-1`'s timings are real, because until then there is no measured boundary to pace a second utterance against. With word timings present, `atWord` cues are allowed and every one is checked against its own utterance's `wordTimings.length`: a `wordIndex` at or beyond that count, or an utterance id this call did not create, is refused as `CUE_WORD_OUT_OF_RANGE` naming the cue, the index and the count. The model's `sceneId` and utterance list are pinned to the directed scene and the one measured utterance, and the resulting sheet is parsed through `CueSheetSchema`; a sheet that fails the union — an unknown primitive, or params that do not match theirs — is refused as `CUE_SHEET_INVALID` naming the scene, and that union is the only params check. With `wordTimings: null` the director emits no `atWord` cue at all, so the sheet resolves on its offset cues and `approximateCueIds` is empty: the fallback is reachable only from a word-anchored cue, and none exists to reach it. The director resolves no anchor, reads no scene graph and checks no ordering — those are T24's — and it writes no database row and no ledger entry. The sheet and the TTS measurement are returned for T25 to persist.

### 8.3  A real fragment

```json
{
  "schemaVersion": 1,
  "sceneId": "hot-in-july/s4",
  "utterances": [
    { "id": "u4", "text": "Same sunlight, same amount. In July it lands steep and concentrated.", "voiceId": "teacher.maya" }
  ],
  "cues": [
    { "id": "c4.1", "track": "teacher", "primitive": "teacher.point",
      "params": { "hand": "right", "target": "earth.patch" },
      "at": { "utteranceId": "u4", "wordIndex": 2 } },
    { "id": "c4.2", "track": "camera", "primitive": "camera.lockOff",
      "params": { "framing": "wideSideProfile" },
      "at": { "utteranceId": "u4", "wordIndex": 0 },
      "motivation": "hold the frame so the two patches can be compared" }
  ]
}
```

## 9  Primitive registry

The closed set the AI may compose from. Each entry has a parameter schema, a validator, an executor, and a golden test. An unknown primitive is rejected — never approximated. In P1 the registry covers the nine core ids in the frozen decisions: their schemas and validators ship first, their executors and golden tests land with the player in P3, and the deferred ids are absent from `PrimitiveId` rather than present and unvalidated. As of T29 all nine core ids have a pure executor in `packages/timeline/src/executors/` and a golden in `executors.test.ts`; the deferred ids (`pushIn`, `orbitArc`, `diveThrough`, `pullOut`, `gesture`, `turnToLearner` and the rest of the table below) stay absent from `PrimitiveId` — a primitive is never present without its executor — and adding one means shipping its schema, validator, executor and rejection case together.

| **Track** | **Primitive** | **Parameters** | **Validation** |
| --- | --- | --- | --- |
| camera | lockOff | framing | framing in enum; sunSide is derived from the key light (Q5), not authored |
| camera | pushIn | from, to, durationMs | durationMs > 0; ≤ 4000 |
| camera | orbitArc | degrees, durationMs, target | degrees ≠ 0; target is an anchor |
| camera | diveThrough | fromAnchor, toAnchor, swapObjectId | feature-flagged; reference implementation only |
| camera | pullOut | to, durationMs | durationMs > 0 |
| camera | cut | framing | instantaneous; no duration; `to` deferred to P3 (Q7) |
| teacher | lookAt | target | anchor exists; must precede point for the same target |
| teacher | point | hand, target | anchor exists |
| teacher | gesture | kind, intensity | kind in enum |
| teacher | turnToLearner | — | — |
| teacher | handOffObject | objectId | object is manipulable |
| scene | spawn | objectId, at | objectId in scene |
| scene | drawRing | aroundAnchor, radiusM | radiusM > 0 |
| scene | drawLine | from, to, style | both anchors exist |
| scene | setParam | parameter, value | parameter declared; value inside the declared range |
| scene | animateParam | parameter, from, to, durationMs | both in range |
| scene | freeze | target | — |
| scene | label | text, atAnchor, style | text ≤ 40 chars |
| light | keyFromSun | sunElevationDeg | 1–90 (Q11) |
| board | showStill | imageId, region? | image exists |
| board | highlightRegion | x, y, w, h | inside bounds |
| learner | enableGrab | objectId, parameter | object in scene; parameter declared manipulable |
| learner | promptGesture | kind | — |
| learner | holdSilence | ms | 500–4000 |

**Growth rule:** a new primitive ships with schema, validator, executor, and a test that proves the validator rejects a bad parameter. Never add a primitive without its rejection case.

Scene-aware checks are not schema work: a schema cannot see a scene. `validateCues(cueSheet, graph, sceneSpec)` (T15, `packages/scene/src/validate.ts`) returns the package's `SceneResult<{ cueSheet }>` and ships the checks the table above cannot state — `teacher.lookAt` and `teacher.point` must name an anchor in `graph.anchors` (`ANCHOR_NOT_IN_GRAPH`); `scene.setParam`, `scene.animateParam` and `learner.enableGrab` must name a parameter some `Manipulable` declares (`PARAMETER_NOT_DECLARED`); `learner.enableGrab` must name an object in `sceneSpec.objects` (`OBJECT_NOT_IN_SCENE`); and a `setParam` `value`, or an `animateParam` `from` or `to`, must lie in that entry's `[min, max]` inclusive, reported as one `PARAMETER_OUT_OF_RANGE` per offending endpoint, `from` before `to`, carrying the value and the declared bounds. Bounds come only from the `Manipulable` entry: the validator holds no numeric limit, which is what a spec with a non-default range proves. An id outside the registry is refused as `UNKNOWN_PRIMITIVE` before its `params` are read — the parse boundary normally makes that unreachable, so the test reaches it through a disclosed cast that the comment explains. The range check operates on values `z.number()` has already proved finite; re-testing `NaN` and `Infinity` at this layer is rejected under `AGENTS.md` §1.10.2, because the library refuses them and T7 proved it. Problems are ordered by the offending cue's position in `cueSheet.cues`, then by the fixed in-cue rule order (a grab's object before its parameter, a `from` before a `to`), because a `CueSheet` carries `at` and not `atMs` (§8.2) and validation runs before resolution, so no instant exists to sort by; ordering a resolved timeline by `atMs` is §10.2's. `TRACK_MISMATCH` and §10.4's five ordering rules remain T12's `checkOrdering` and are not re-implemented here, and neither is an anchor check for a primitive that has no schema.

**What the director may emit (T23B).** `runDirector` in `apps/server/src/modules/director/direct.ts` emits only ids the `CueSheetSchema` union accepts: an unknown primitive, or a params shape the registry entry for it does not own, fails the parse and never reaches a sheet. It does not consult the scene graph, so it checks no anchor name, no declared parameter, no declared range and no ordering rule; those are the rows above and T24's `validateCues` and `checkOrdering`. The one authoring check the director makes is its own: a cue anchored to a word its single synthesised utterance never spoke is refused as `CUE_WORD_OUT_OF_RANGE`.

**Validation-feedback repair (T79F).** On a `validateScene` refusal the builder makes at most ONE repaired `runDirector` call for that scene, never for the build and never two (`P6V-validate-repair`, `P6V-validate-repair-cap`). `DirectorInput.repair` carries the refused `CueSheet` and every validator problem as `{ cueId, rule, message }` — `rule` is the problem’s ordering rule or its code, `message` its detail — and the request appends all three verbatim plus a complete-corrected-cue-sheet instruction after the unchanged scene request; with no repair context the request is byte-identical to the pre-T79F text. The shared budget guard runs before that repair call, so it is never made at or above the ceiling. The repaired sheet replaces the refused one for that scene only, re-validates against the same graph and spec, and is persisted for the scene only once the second verdict passes; every other scene keeps its sheet. A second refusal ends the build with `VALIDATION_FAILED` carrying that refusal’s `rule`, `cueId` and `message` exactly as before. `DirectorRefusal` carries an optional `estimatedCost` when a post-call director refusal knows the cost — a schema re-parse failure after the answer was measured, or a bad word index — and the builder bills it on the scene’s existing `cue_sheet` row. A thrown adapter error is read best-effort only when it structurally carries a usage block; a production repair-exhaustion error (`platform/llm/repair.ts`) carries no usage, so that spend remains unbilled under `P6V-failed-billing`. No validator, ordering rule, schema, ceiling, contract or prompt rule is changed: the validator’s own message is the feedback. A refused sheet is never served as accepted — `ready_at` stays null until every scene validates, and an exhausted repair leaves the unready scene row still holding the sheet directing wrote. Accounting is in §15.

The validator composes the three passes (T24). `validateScene({ cueSheet, utterances, graph, sceneSpec, sceneId })` in `apps/server/src/modules/validator/validate.ts` calls `resolve({ cueSheet, utterances })`, then `checkOrdering({ cueSheet, utterances }, timeline)` on the timeline that produced, then `validateCues(cueSheet, graph, sceneSpec)`. It is fail-fast and returns a discriminated verdict: `{ ok: true, timeline }` only after all three pass, or `{ ok: false, refusal }` whose `ValidatorRefusal` carries the stage that refused (`"resolve" | "ordering" | "scene"`) and that stage’s problems alone. Every problem is stamped with the scene’s `sceneId`; the resolver and ordering problems keep their `code`, `cueId`, `detail` and optional `rule`, and the cue-level scene problems — which carry no detail of their own — keep their `code` and `cueId` and gain a detail naming the cue and the offending anchor, parameter, object or primitive. No new problem code and no new result type are introduced; it never throws and never returns `undefined`. One scene per call: the module loops over no scenes, knows no lesson, constructs no graph and touches no database, ledger, route or `platform/` adapter — it takes the `SceneGraph` as an input, and T25 owns iteration and persistence.

## 10  Timeline resolution

### 10.1  The signature

```ts
export interface Clock { now(): number; }

export interface Timeline {
  entries: TimelineEntry[];
  durationMs: number;
  approximateCueIds: string[];
}

export interface ResolveInput {
  cueSheet: CueSheet;
  utterances: Record<string, UtteranceMeasurement>;
}

export function resolve(input: ResolveInput): ResolveResult;
```

Pure. No clock, no I/O, no randomness.

### 10.2  Algorithm

The speech arrives as one table keyed by utterance id, each entry that utterance's own measurement — the `resolve` input. There is no second, parallel map of word timings: two records describing one utterance only ever diverge.

```ts
interface UtteranceMeasurement {
  startMs: number; // where this utterance begins, on the lesson's single axis
  durationMs: number; // measured length; 0 when nothing was measured
  wordTimings: WordTiming[] | null; // utterance-relative (§8.2); null or [] means not measured
}

interface ResolveInput {
  cueSheet: CueSheet;
  utterances: Record<string, UtteranceMeasurement>;
}
```

```text
for each cue:
  if word-anchored:
     measurement = utterances[utteranceId]
     if measurement is absent      → TIMINGS_MISSING
     if wordTimings is non-empty   → atMs = measurement.startMs + wordTimings[wordIndex].startMs
                                     approximate: false
     if wordTimings is null or []  → atMs = the fallback formula (§10.3), approximate: true
  else → atMs = offsetMs
sort entries by atMs
reject or flag entries violating the ordering rules (§10.4)
durationMs = max(entry.atMs + entry.durationMs, last utterance end)
```

`WordTiming.startMs` is utterance-relative, so the exact path is `utterance.startMs + word.startMs`. T10's numbers (300, 1,400, 3,000) are unchanged because those utterances start at 0; the addition is proved by a test whose utterance starts at 10,000.

`TimelineEntry` and `Timeline` are adopted by instruction at T9 and completed at T10, not derived from this section. `Timeline` is `{ entries, durationMs, approximateCueIds }`: entries ordered by ascending `atMs`; `durationMs`, the lesson's length; and `approximateCueIds`, the cue ids whose `atMs` came from the fallback, in sorted-entry order, `[]` when every cue landed on a measured word. That list is what T13's drift report reads, so an approximate cue is reported as a known debt apart from an unmarked late cue, which is a bug. `TimelineEntry` is `{ cueId, atMs, primitive: PrimitiveId, track: "camera" | "teacher" | "scene" | "light" | "learner", durationMs, approximate }`. `durationMs` is an integer ≥ 0 read from the one parameter that carries a length — `scene.animateParam` → `params.durationMs`, `learner.holdSilence` → `params.ms` — and `0` for every instantaneous primitive. Entries come from the T9 sorter, one sorter only: stable, ascending `atMs`, no track tie-break. Tie-break precedence between different tracks at the same `atMs` is not part of the sorter; T12's ordering rules reject illegal sequences, and no track order is invented here. `timeline.durationMs` is the later of the latest `atMs + durationMs` and the end of the last utterance — `startMs + the last word's endMs` when that utterance has word timings, `startMs + durationMs` when only a duration was measured, `0` when neither — so a declared pause is part of the lesson's length rather than something the speech has to imply, and a lesson built entirely from the fallback is as long as the speech it was built from.

Adopted at T10: the resolver returns a discriminated `ResolveResult` rather than a bare `Timeline` — `{ ok: true; timeline: Timeline }` or `{ ok: false; problems: ReadonlyArray<{ cueId: string; code: ProblemCode; detail: string }> }`. It never throws on authored data and never returns `undefined`; a sheet that cannot be played is a typed rejection carrying every problem found. Generalized at T13: both shapes are the one `Result<T>` in `packages/timeline/src/result.ts` — `{ ok: true } & T`, or the problem arm — with `ResolveResult = Result<{ timeline: Timeline }>` (structurally what it always was, so no caller changes) and a later pass that returns something other than a timeline declaring its own payload in its own module (`DriftResult` in §10.3); `checkOrdering` keeps `ResolveResult`, because it returns the timeline it was given (§10.4). `ProblemCode` is closed at ten — the resolver's four below, the ordering rules' five (§10.4) and the drift report's one — and lives in `packages/timeline`, because these name timeline behaviour and not a stored shape: `WORD_INDEX_OUT_OF_RANGE` (`wordIndex` below `0`, at/beyond the timing array's length, or on the fallback path beyond the script text's word count), `TIMINGS_MISSING` (the addressed utterance is absent, or has neither word timings nor a measured duration, or has no words to count), `TIMINGS_OUT_OF_ORDER` (a `startMs` that is not strictly greater than its predecessor's), `TIMINGS_OVERLAP` (a word's `endMs` beyond the next word's `startMs`), `DRIFT_INTENDED_UNPAIRED` (the drift report has an intended id with no timeline entry, or an entry with no intended value; §10.3). Only the timing arrays a cue actually references are validated, so an unused bad array is not that sheet's problem.

The spectre of an unmarked approximate cue is closed at the type level (T11): two constructors, not one constructor with a flag. `exactEntry` returns `TimelineEntry & { approximate: false }` and `approximateEntry` returns `TimelineEntry & { approximate: true }`, so the fallback path cannot produce an entry that a consumer would read as measured, and no boolean argument chooses the path. A test proves the typing with `expectTypeOf`, not only the runtime value.

`TimelineEntry.track` is the primitive's registry track, not the cue's declared `track`: the cue sheet also admits `board` and `audio`, which the entry does not, and the registry lookup is total over the closed nine. Track agreement is T12's `checkOrdering` rule (`TRACK_MISMATCH`, §10.4); it needs only the registry, not a scene graph.

### 10.3  Drift: measurement, and the fallback formula

T13 measures how far each resolved cue sits from the instant it was meant to have. **It measures and nothing more:** no comparison against a budget, no verdict, no failure path. The drift ceiling is OPEN-2, unanswered and deferred to P3 (`docs/SPEC.md` §8), so nothing here can compare against a number nobody has chosen; when OPEN-2 is answered, the ceiling is applied to these numbers, not baked into them.

`docs/SPEC.md` FR-19's build-failing gate is the P3 obligation, not this report's: OPEN-2 supplies the budget, and the gate is applied to these figures then, so a non-zero `worstCaseDriftMs` is a measurement until it is answered.

Every resolved cue is compared against its intended position:

```text
drift(cue)                  = |atMs − intendedMs|
worstCaseDrift(exact)       = max over the exact cues        (0 when there are none)
worstCaseDrift(approximate) = max over the approximate cues  (0 when there are none)
```

`computeDrift(timeline, intendedMsByCueId)` returns the shared `Result` of §10.2 — `{ ok: true, report }` or `{ ok: false, problems }`, never a throw and never `undefined`. The report is `{ exact, approximate, cues }`: each summary is `{ worstCaseDriftMs, cueCount }`, each cue is `{ cueId, atMs, intendedMs, driftMs, approximate }`, and `cues` follows the resolved timeline's entry order — `computeDrift` never sorts, because §10.2 holds the one sorter. Exact and approximate are split by membership in `Timeline.approximateCueIds` (§10.2), read as one `Set`; the split is not re-derived from a flag, and the two summaries are never collapsed into one number. **Drift is a first-class metric, not a warning.** Cues resolved via the fallback path are marked approximate and reported separately — an approximate cue is a known debt, an unmarked late cue is a bug — and a merged worst case would publish the debt at the size of the defect. An empty group is still reported, as `{ worstCaseDriftMs: 0, cueCount: 0 }`, so "no approximate cue" cannot be mistaken for "not measured". The report needs both sides of every cue: a timeline entry with no intended time, or an intended id with no timeline entry, is refused with `ok: false`, code `DRIFT_INTENDED_UNPAIRED` and the offending `cueId` (§10.2), because a report over a silently chosen subset looks complete and is not.

The fallback formula is **adopted by instruction** at T11, because this design states no formula of its own:

```text
atMs = utterance.startMs + round((wordIndex / wordCount) * utterance.durationMs)
```

`wordCount` is the number of words in that utterance's `text`, split on whitespace — with `wordTimings: null` there is no other word count to use, and refusing to count the script would leave a measured utterance unplayable. `null` and an empty array both mean "no word timings"; a present, non-empty array is never routed to this formula, so `TIMINGS_OUT_OF_ORDER` and `TIMINGS_OVERLAP` still apply to it unchanged — a defect in measured timings is a reason to refuse, not a reason to fall back. `TIMINGS_MISSING` is returned only when the utterance has no word timings *and* no measured `durationMs`, or when its text has no words to count, and the cue id is named; `WORD_INDEX_OUT_OF_RANGE` covers an index past the script text's words on this path, as it does on the exact path. No path places a cue at `0` as a default: a zero-time entry looks like a measurement, which is the failure this rule exists to prevent. The entry the formula produces is constructed by `approximateEntry`, typed `approximate: true`, and listed in `Timeline.approximateCueIds` (§10.2) — the list this metric reads to report an approximate cue as a known debt rather than as drift.

### 10.4  Ordering rules, enforced by the resolver

§1.7.2's deixis order is the origin of the first two rules: `teacher.lookAt(t)` → `teacher.point(t)` → the narration word that names `t`. They are enforced by `checkOrdering` (T12), a second pure pass over the timeline `resolve` has already built:

```ts
export function checkOrdering(input: ResolveInput, timeline: Timeline): ResolveResult;
```

It consumes that timeline and returns the shared `ResolveResult` from `packages/timeline/src/result.ts` — `{ ok: true; timeline }` carrying the same object, or `{ ok: false; problems }`. It never calls `resolve`, never re-sorts the entries (§10.2 has the one sorter), never throws and never returns `undefined`. `ProblemCode` widens by the five ordering codes below, and `ResolutionProblem` gains one optional field, `rule`: the stable human-readable name of the rule that fired. `code` is the identifier tests assert on; `detail` names the cue and the numbers. Problems produced by `resolve` (§10.2) carry no `rule`.

| Code | `rule` | Rejected when |
| --- | --- | --- |
| `TRACK_MISMATCH` | cue track matches its primitive track | the cue's declared `track` differs from `primitiveRegistry[cue.primitive].track` |
| `POINT_WITHOUT_LOOKAT` | look at the target before pointing at it | a `teacher.point` on `t` at `T` has no `teacher.lookAt` on exactly the same `t` with `atMs <= T` |
| `POINT_AFTER_WORD` | point on or before the word that names the target | the point cue's own utterance says a word naming `t`, and that word starts strictly before `T` |
| `SETPARAM_OVERLAP` | an animateParam bridges two setParams on one parameter | two `scene.setParam` cues on one parameter have no `scene.animateParam` on it in `(earlier.atMs, later.atMs]` |
| `NON_CAMERA_IN_SILENCE` | only camera cues run during a silence | any non-camera entry other than the hold itself has `atMs` in `[T, T + ms)` of a `learner.holdSilence` |

Every problem names the offending cue — for `NON_CAMERA_IN_SILENCE` that is the cue inside the silence, not the hold — and the list is sorted ascending by the offending entry's `atMs`, then by `cueId`, so one sheet always reports one list in one order. No track precedence is applied: an illegal sequence is rejected, not reordered.

`TRACK_MISMATCH` is T12's alone. The cue sheet admits `board` and `audio`, which no primitive is on, and a cue whose label disagrees with its primitive would be routed to the wrong player group.

`POINT_WITHOUT_LOOKAT` requires exact target equality; a simultaneous `lookAt` on a different anchor never satisfies it. A `lookAt` at exactly `T` does.

`POINT_AFTER_WORD` reads the point cue's own utterance only, so another utterance's word cannot make this point late. The **naming form is adopted by instruction** at T12, because this design states none: take the anchor's last dotted segment, lowercase it, strip every non-letter character (`sun.Earth` → `earth`, `Earth,` → `earth`), and compare it to each word of that utterance normalised the same way. The naming word at exactly `T` passes — the comparison is strict. When the utterance has no word timings (absent, `null`, or an empty array), or no word names the anchor, the rule passes vacuously: with no measured word there is nothing to be late against, and guessing a word position is the fallback's job (§10.3), not this rule's.

`NON_CAMERA_IN_SILENCE` treats the silence as a closed-open window `[T, T + ms)`. **Both boundaries are adopted by instruction** at T12: a cue at exactly `T` is inside and is rejected; a cue at exactly `T + ms` is outside and passes. A `camera` cue inside passes, and the hold cue itself is excluded by id — it is a `learner` cue sitting at its own start.

Out of scope here, owned elsewhere: `scene.setParam` values are not checked against a scene's declared `Manipulable` range, anchor existence is not checked, and primitive membership of a scene is not checked — all three need a scene graph and are T15's. `camera.cut` invalidating an in-flight interpolation is player behaviour, P3 runtime, and not a property of the resolved timeline.

### 10.5  The player

```ts
export function createPlayer(options: PlayerOptions): Player;

interface PlayerOptions {
  readonly timeline: Timeline;
  readonly clock: Clock; // injected; advance() reads now() exactly once per tick
  readonly graph: SceneGraph; // built from the input; anchors is a ReadonlyMap
  readonly initialWorld: WorldState;
}

interface Player {
  advance(): void; // one tick at clock.now()
  world(): WorldState; // the current world
  firedCueIds(): readonly string[]; // due cue ids, in firing order
}
```

P1 asserts no player behaviour. Under frozen decision S1 (`docs/ROADMAP.md`), P1 asserts what is **due** at an instant, never world state, so the selector P1 owns — and T16 asserts against the reference cue sheet — is `entriesDueAt` in `packages/timeline/src/select.ts`:

```ts
export function entriesDueAt(timeline: Timeline, atMs: number): ReadonlyArray<TimelineEntry>;
```

It returns the entries whose `atMs` is at or before the instant, in timeline order, and that is the whole definition: a filter over `timeline.entries`, holding no comparator and calling no sorter, because the timeline arrives ordered by the one sorter (§10.2) and a second sort here would be a second place for the order to disagree. The boundary is inclusive, matching the player's own `atMs <= clock.now()` above. Pure like the resolver: the instant is an argument, never a clock read.

What `entriesDueAt` does not answer is which entries are *currently running*: that needs `durationMs` and the world state the executor owns, so the active-entry selector belongs to P3, with the player.

Tests use a ManualClock and step frame by frame, asserting state at arbitrary instants — the example below is **P3's**, because S1 defers world state:

```ts
clock.advance(12_400);
expect(world.teacher.pointTarget).toBe('earth.patch');
```

`ManualClock.advance(deltaMs)` advances by the delta and returns the new time in milliseconds. The example starts at zero, so advancing by 12,400 lands on the 12,400 ms instant.

The T16 reference cue sheet is the fixture `validateScene` (T24, §9) is first exercised on: its ok arm returns the resolved timeline unchanged, including `approximateCueIds`, and each of the three stages has a broken copy of that same sheet proving its own refusal and the fail-fast rule.

**World state (T28).** The executor transforms one immutable value, `WorldState`, declared in `packages/timeline/src/world.ts`:

```ts
interface WorldState {
  readonly atMs: number;
  readonly camera: {
    readonly framing: CameraFraming | null;
    readonly targetAnchor: string | null;
  };
  readonly teacher: {
    readonly lookTarget: string | null;
    readonly pointTarget: string | null;
    readonly hand: 'left' | 'right' | null;
  };
  readonly scene: {
    readonly params: Readonly<Partial<Record<AxisParameter, number>>>;
  };
  readonly light: {
    readonly sunElevationDeg: number | null;
    readonly shadowLengthM: number | null;
  };
  readonly learner: {
    readonly grab: { readonly objectId: string; readonly parameter: AxisParameter } | null;
    readonly silenceUntilMs: number;
  };
}
```

It is plain, serializable data — no `Vec3`, no position, no Three.js object, no React type — so the world survives `structuredClone` and a node test with no renderer. Every field is `readonly`; an executor returns a new world and never edits its argument, so a deeply frozen input is safe. `createInitialWorld(sceneSpec)` seeds `scene.params` from each `Manipulable.parameter` → that entry's own `default` and leaves every other track empty (`camera`, `teacher` and `learner` all start null, or `silenceUntilMs: 0`). `light.sunElevationDeg` starts at the spec's `sunElevationDeg` manipulable default — with its derived shadow — when one is declared, otherwise both light fields are `null`: elevation is cue-owned (§9, §12.1), so `null` means "no light cue has run". `shadowLengthM` is derived from the elevation via `shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, elevation)` and is `null` iff the elevation is `null`; the clamp is in §12.1.

**Executor contract (T28).** `packages/timeline/src/executor.ts` declares:

```ts
type Executor = (entry: TimelineEntry, world: WorldState, ctx: ExecutorContext) => WorldState;
interface ExecutorContext {
  readonly sceneGraph: SceneGraph;
  readonly nowMs: number;
}
type ExecutorTable = Record<PrimitiveId, Executor>;
```

`nowMs` is the caller's frame instant, and an executor returns a world carrying `atMs: ctx.nowMs` — T30 owns the tick, so the executor reads no clock. `ExecutorTable` is total by type: every `PrimitiveId` has an executor. T28 declared the contract over an empty private table, so `executorFor(primitive)` refused all nine ids with `{ ok: false, code: 'EXECUTOR_MISSING', primitive }` — never `undefined`, never a throw, never a silent skip. T29 supplies the real table, so `executorFor(primitive, table = executorTable)` finds all nine and the refusal is unreachable at runtime; the branch stays as the defensive path and is reached only through a disclosed empty-table cast in the test.

**The nine executors (T29).** `packages/timeline/src/executors/index.ts` exports the total `executorTable: ExecutorTable`, one function per id imported from `camera.ts`, `teacher.ts`, `scene.ts`, `light.ts` and `learner.ts`; the package index re-exports `executorTable` explicitly. Because the table is a `Record<PrimitiveId, Executor>`, deleting an entry is a compile error. Each executor is a pure function that copies the input world, moves `atMs` to `ctx.nowMs`, and replaces only the fields its primitive owns; no executor reads a clock, holds state, or depends on how often it was called. `TimelineEntry` is the T6B-style discriminated union — `primitive` literal ↔ `params: PrimitiveParams<Id>` — and `resolve` copies the cue's `params` into the entry, so an executor narrows `entry.params` with a literal guard on `entry.primitive` instead of casting. The guard is unreachable through the table; it is a programmer-error guard, not a refusal of authored data (the parse boundary already did that).

Behaviour per track: `camera.lockOff` and `camera.cut` both set `camera.framing` and leave `targetAnchor` alone (null in P3; Q7 defers every camera target) — cut-versus-interpolate is the player's policy, T30/T33, so the executor has one behaviour and no duration. `teacher.lookAt` sets `lookTarget`; `teacher.point` sets `pointTarget` and `hand` together, never one without the other. `scene.setParam` writes `scene.params[parameter]`; `scene.animateParam` interpolates `from` → `to` linearly over `durationMs` from `ctx.nowMs - entry.atMs`, exactly `from` at the entry instant and exactly `to` at its end, clamped outside the window and never extrapolated. `light.keyFromSun` replaces `light.sunElevationDeg` — including T28's initial `null` — with the cue's number and sets `light.shadowLengthM` from the same helper, spreading the existing `light` sub-object. `learner.holdSilence` sets `silenceUntilMs = entry.atMs + params.ms` and nothing else: holding the timeline is T30's job, and §10.4's "only the camera acts inside a silence" stays `checkOrdering`'s. `learner.enableGrab` sets `grab = { objectId, parameter }`. No executor renders, touches the database, looks an anchor up in the scene graph, orders cues or enforces silence; `executors.test.ts` scans all six sources for those imports and `purity.test.ts` covers `src/executors/**` for clocks, fetch and fs.

**The player tick (T30).** `packages/timeline/src/player.ts` exports `createPlayer(options)`, returning `advance()`, `world()` and `firedCueIds()`, plus the typed `PlayerError`. `advance()` reads `clock.now()` exactly once and computes no time itself; `player.ts` holds no clock or timestamp, so `purity.test.ts` covers it like the rest of `src`. Each tick applies two sets, each in `timeline.entries` order. A **due** entry (`atMs <= now`, not yet fired) is applied once and its `cueId` enters `firedCueIds`; a zero-duration entry is due once and never running. A **running** entry (`atMs <= now < atMs + durationMs`, `durationMs > 0`) is **re-applied on every tick in its interval**, so `scene.animateParam` is sampled frame by frame rather than jumped to its end — the T30 regression is `from 0, to 90, durationMs 1000` yielding `0, 22.5, 45, 90` at `atMs`, `+250`, `+500`, `+1000` ms, with the midpoint asserted to be neither endpoint. A due entry that is also running may be applied twice on its due tick; that is safe because **every core executor is an absolute setter** — it writes `scene.params[parameter]`, `camera.framing`, a teacher target, `silenceUntilMs` or `grab` from the entry, never `+=` — so applying one entry twice at one instant yields a deep-equal world, asserted once per executor. A future **additive** executor (one that accumulates, e.g. a nudged velocity) would make reapplication observable: it needs its own ADR and a different player contract, and must not be added quietly. At `atMs + durationMs` the entry is applied one final time (the executor clamps to `to`) and marked closed, so it is never applied again even when a single later tick jumps past the end; the world after that closing tick is unchanged by further ticks.

**Playback refusal (T30).** The player looks each entry's executor up with `executorFor(entry.primitive)`, whose default is the real `executorTable`. T29's table is total, so only a disclosed cast of an unknown primitive id reaches the refusal; when it does, the player throws `PlayerError { cueId, primitive }` and stops the tick **atomically** — the tick's candidate world and fired set are discarded, no entry before or after the offending one is committed, and every subsequent `advance()` rethrows the same refusal rather than continuing. A latched refusal rethrows before the clock read, so a stuck player does no productive tick and reads the clock zero times; the exactly-once rule applies to productive ticks. The player never skips an entry and never falls back.

Owned elsewhere, not in the player: **silence is T12's.** The player does not read `learner.silenceUntilMs` and holds no silence rule; `NON_CAMERA_IN_SILENCE` (§10.4) already rejects a non-camera cue inside a declared window at validation, and a second player-side check would be a second rule that can disagree. **Camera transition policy is T33's:** the player applies camera entries like any other; whether a `camera.cut` invalidates an in-flight interpolation is decided there, not here.

### 10.6  Sequenced lesson time (P6W, ADR 0022)

Lesson time is **sequenced**: a stored lesson's **global lesson instant** is the sum, in stored scene order, of each scene's resolved `timeline.durationMs`. Every scene is resolved on its own axis by the one resolver above — each scene starts at `0` — and the lesson lays the scenes end to end at cumulative offsets, so scene *n* starts at the sum of the scenes before it. This supersedes `P4-tutor-duration`'s maximum over scenes ([ROADMAP.md](ROADMAP.md) P4 frozen decisions, amended in place at P6W; `P6W-atms`), because a player that plays a lesson scene by scene has one lesson clock, and a pause in a later scene is a global instant larger than any per-scene duration; under the old bound the question route refused it `TUTOR_RESUME_OUT_OF_RANGE`. [ADR 0022](adr/0022-sequenced-lesson-time.md) records the decision and why scene-local time with a scene identity in the tutor contract was rejected.

Nothing above changes for a single scene: the resolver, `Timeline.durationMs`, the ordering rules and the player all keep their §10.1–§10.5 contracts, and no contract shape changes (`TutorQuestion`, `TutorAnswer` and `CueSheet` are untouched). **T80 ships the pure playlist** in `packages/timeline/src/lesson-playlist.ts`, exported from the package index: `buildLessonPlaylist(lesson)` and `locateLessonInstant(playlist, atMs)` (`P6W-playlist`). It imports only `@sce/contracts` and package-own modules, holds no clock, network, DOM or randomness, and is covered by the existing purity scan.

```ts
interface LessonPlaylistScene {
  readonly index: number; // position in the ordered playlist, 0..n-1
  readonly sceneId: string; // the authored scene id: scene.sceneSpec.sceneId, not the row uuid
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly timeline: Timeline; // that scene's own resolution, on its own 0-based axis
  readonly cueSheet: CueSheet;
  readonly sceneSpec: SceneSpec;
  readonly utterances: Record<string, UtteranceMeasurement>; // keyed by utteranceId, text dropped
}

interface LessonPlaylist {
  readonly scenes: readonly LessonPlaylistScene[];
  readonly durationMs: number;
}

interface LessonInstantLocation {
  readonly sceneIndex: number;
  readonly localMs: number;
}

function buildLessonPlaylist(lesson: LessonView): LessonPlaylist;
function locateLessonInstant(playlist: LessonPlaylist, atMs: number): LessonInstantLocation;
```

`buildLessonPlaylist` orders the lesson's scenes by their stored `index` — not by array position, so a shuffled array still yields one order — and maps each scene's `utterances` array to the resolver's one `Record<string, UtteranceMeasurement>` table, each entry `{ startMs, durationMs, wordTimings }` with the script text dropped (`index` on the playlist entry is the ordered position, not the stored value). Each `cueSheet` goes through the one `resolve`; the scene's `timeline.durationMs` is its `durationMs`, and the scenes are laid end to end at cumulative offsets: scene *n* has `startMs` equal to the previous scene's `endMs`, `endMs = startMs + durationMs`, and the playlist's `durationMs` is the sum of every scene's `timeline.durationMs` with the last `endMs` equal to it. A scene the resolver refuses is never skipped or defaulted: `buildLessonPlaylist` throws `LessonPlaylistError` carrying `lessonId`, the authored `sceneId`, `codes` and the resolver's `problems`, and its message names the lesson, the scene and every problem code.

`locateLessonInstant` maps a global lesson instant to `{ sceneIndex, localMs }` with defined boundaries: `0` is scene 0 at `localMs 0`; each scene owns the half-open interval `[startMs, endMs)`, so an exact internal boundary belongs to the **next** scene at `localMs 0`; `atMs === playlist.durationMs` is the single closed point and belongs to the last scene with `localMs` equal to that scene's `durationMs`; a zero-duration scene owns no instant. A negative, beyond-total, non-finite or non-integer instant — or any instant on an empty playlist — throws the named `LessonInstantError` carrying `atMs`, `minMs`, `maxMs` and the refusal reason, naming the instant and the bound `[0, durationMs]`. There is no silent clamp.

**T81** makes the server's tutor bound the same sequenced sum so the server and the client playlist agree on one number (`P6W-atms`): `tutor.service.ts` reads `buildLessonPlaylist(lesson).durationMs`, and the same number bounds both the question `atMs` and the answer resume; an unresolvable stored scene is refused `400 VALIDATION_FAILED` naming the lesson, scene and codes (§13, §14). `LessonPlan.durationTargetSec` stays a target and is never read for this bound.

## 11  Scene graph and anchors

```ts
export interface AnchorRef {
  name: string;                       // the anchor's contract name; no transform
}

export interface SceneGraph {
  anchors: ReadonlyMap<string, AnchorRef>;   // names indexed from the spec
}
```

`SceneGraph` ships the anchor index only (T14). `AnchorRef` carries the name and
no transform: transforms arrive in P3 with the glTF asset, which supersedes the
P1 note that put `Vec3` in T14 — no coordinate, `units.ts` or transform value
exists in `packages/scene`. No object or manipulable index is built either:
T15's validator reads `sceneSpec.objects` and `sceneSpec.manipulables` directly,
so a map over them would be a second copy of a lookup its one caller already
performs; P3's renderer may be the consumer that earns one. `buildSceneGraph`
indexes the names a spec declares and refuses a
repeated name with `DUPLICATE_ANCHOR`; `resolveAnchor` returns a typed refusal
naming the name asked for (`ANCHOR_NOT_FOUND`), never a default position, a zero
vector or `undefined`.

`validateCues` (T15, §9) returns the same `SceneResult<{ cueSheet: CueSheet }>`.
The scene package restates the result shape in `graph.ts` rather than depending
on `packages/timeline` or extracting a shared `Result` package: two consumers is
too early to justify the dependency (`AGENTS.md` §1.6), and the shape is this
package's to own — its refusal arm carries `SceneProblem`, which names scene and
cue vocabulary, not the timeline's. `packages/scene` exposes exactly three subpaths, `@sce/scene/graph`, `@sce/scene/validate` and `@sce/scene/physics`, and deliberately no `.` entry: a consumer names the module it wants, and `AGENTS.md` §1.3 forbids a barrel that re-exports everything.

**Anchor naming is a contract with the art pipeline.** Renaming one is a breaking change requiring an ADR.

| **Anchor** | **Meaning** |
| --- | --- |
| sun | key light position |
| earth | planet root |
| earth.axis | axis line endpoints |
| earth.patch | the lit surface patch under discussion |
| teacher.root | rig root |
| teacher.hand.left / .right | IK targets |
| teacher.eyes | for look-at solving |
| learner.camera | the viewer |
| board.surface | presentational plane |

**The reference scene (T32).** `apps/web/src/features/player/` turns the world into
presentational data and then into Three.js objects, in three steps that share no
state:

- `anchors.ts` declares the ten signed names above as `ANCHOR_NAMES` (a `readonly`
  const array whose element type is `AnchorName`) and `ANCHOR_POSITIONS_M`, a total
  `Record<AnchorName, Vec3M>` of placeholder positions in metres. A name outside
  the union does not compile, and no position is defaulted: the glTF asset replaces
  the values, not the contract.
- `scene-description.ts` maps every `CameraFraming` to a `CameraPose
  { positionM, target: AnchorName, fovDeg }` in a total
  `Record<CameraFraming, CameraPose>`, and `cameraPose(framing)` returns `null` when
  `WorldState.camera.framing` is `null`. No default framing is invented: a world
  with no camera cue leaves the camera where it is.
- `reference-scene.ts` builds `ReferenceSceneDescription` — `anchors`, `surfaces`
  (the board plane at `board.surface`, the Earth sphere at `earth`), one `light`,
  and the `camera` pose or `null` — as plain data with no Three.js value, so a node
  test asserts it without a renderer.

The light is derived, not authored. `sunLight(sunElevationDeg)` returns
`{ elevationDeg, positionM, intensity }`: `positionM` sits on a fixed rig azimuth
at a fixed rig distance with height `sin(elevation)`, intensity is
`max(0, sin(elevation))`, and a `null` elevation stays `null` with no position and
`0` intensity. A light at a made-up height would light a lesson that never asked
for one (§12.1). `scene.tsx` renders the description in `@react-three/fiber`: every
anchor is a named empty `<object3D>`, the two surfaces are its meshes, exactly one
`<directionalLight>` is mounted, and `useFrame` re-samples `store.getSnapshot()` to
write the light and the camera directly — refs only, no React state, so the first
light cue needs no remount (§5.1). The `sun` anchor stays the addressable
placeholder node; the light's own position is the derived one.

**The camera binding (T33).** `scene.tsx` re-derives `cameraPose(world.camera.framing)` on every frame from the world store and writes it into the renderer's camera, so the pose is a function of `WorldState` rather than a component prop or a constant. A framing change is applied in the frame that carries it: smooth camera motion requires a primitive that carries a duration, and P3 ships no such primitive (`P3-camera-scope`), so no interpolation, easing or transition state exists in P3.

**The manipulable control (T36).** `apps/web/src/features/player/manipulable.tsx` renders a labelled native `<input type="range">` whose `min`, `max` and `default` come from the `Manipulable` entry in the `SceneSpec`. On change it calls `applyManipulable(store.getSnapshot(), parameter, value)` from `@sce/timeline` and writes the result through the same `WorldStore` the scene reads (`AGENTS.md` §1.7.6). For `sunElevationDeg` that transition also sets the light elevation and the derived shadow through the one physics helper — no formula in the web layer. The scene renderer reads the world per frame; there is no per-frame React state.

**Teacher aim (T32B).** `aim.ts` turns `WorldState.teacher` into plain data with no
Three.js type in its signature:

```ts
type AimResult =
  | {
      ok: true;
      aim: {
        head: { yawDeg: number; pitchDeg: number } | null;
        arm: { direction: { x: number; y: number; z: number } } | null;
      };
    }
  | { ok: false; code: 'ANCHOR_NOT_FOUND' | 'ZERO_LENGTH_AIM'; anchor: string };
```

- `lookTarget: null` yields `head: null` and `pointTarget: null` yields `arm: null`.
  Each is asserted separately and neither is inferred from the other: a world that
  has not aimed must not render as though it had (`P3-aim-null`, the same rule as
  `sunLight(null)`).
- Head geometry is `teacher.eyes` → look target: yaw `atan2(dx, -dz)`, pitch
  `atan2(dy, sqrt(dx² + dz²))`, both converted to degrees (ADR 0007). Arm geometry
  is the selected hand anchor (`teacher.hand.left`/`.right` per
  `WorldState.teacher.hand`, default right) → point target, normalised to a unit
  direction.
- An anchor absent from the passed map is `ANCHOR_NOT_FOUND` carrying the name; a
  coincident eye/target or hand/target pair is `ZERO_LENGTH_AIM`. A refusal carries
  no `aim`/`head`/`arm` payload and never a zero vector (`P3-aim-missing-anchor`,
  GOTCHAS §5.4 applied to the teacher).
- `teacher.tsx` applies the result and nothing else: `teacherAimProps` is the plain
  props the component tree receives, and `useFrame` writes the head rotation from
  degrees→radians and one arm `lookAt` into refs, with no React state. It resolves
  no anchor and computes no geometry; a refusal leaves both nodes neutral. The
  scene supplies the anchor position map, and `teacher.tsx` reads `teacher.eyes`
  and both hand anchors from that same map, so the head group is placed at
  `teacher.eyes` and the hand node at the anchor `WorldState.teacher.hand`
  selects (right when `null`); a node left at the origin would aim from a point
  that is not on the rig. The head Euler is order `'YXZ'` with a negated yaw,
  because `atan2(dx, -dz)` is positive toward +X while a positive rotation about
  +Y turns -Z toward -X (ADR 0007): yaw before pitch, opposite sign, or the head
  turns away from its target.

**The stored-scene layout (T83).** `stored-layout.ts` exports the pure
`buildStoredSceneLayout(sceneSpec: SceneSpec): StoredSceneLayout` beside the
reference anchor map, as plain data with no renderer, DOM, clock or randomness:

```ts
interface StoredSceneLayout {
  readonly anchorPositionsM: Readonly<Record<string, Vec3M>>;
  readonly objectPositions: readonly {
    id: string;
    kind: 'sphere' | 'line' | 'label' | 'still';
    positionM: Vec3M;
  }[];
}
```

- **Signed-ten rule.** The returned `anchorPositionsM` always contains all ten
  signed anchors at exactly their `ANCHOR_POSITIONS_M` reference positions,
  whether or not the `SceneSpec` declares them, because the camera poses and the
  teacher aim read them. A declared anchor whose name is one of the ten reuses
  that exact position; a declared anchor outside the ten never replaces or
  shadows one.
- **Slot rule.** Declared anchors that are not among the ten get deterministic
  slots ordered by sorted name (code-unit order, no locale), fixed spacing, placed
  clear of the signed positions, finite and distinct from one another and from
  the ten. Declared objects get one placement each ordered by kind then id by the
  same rule. Reversing the spec's declaration order returns an identical layout.
- **Lookup table, not draw list.** Signed anchors the spec does not declare are
  in the map for camera and teacher aim, but they are not drawn as scene art; the
  reference draw path is unchanged. `requireAnchorPositionM` throws on an anchor
  absent from the map rather than inventing a position.
- **Parameterised renderer.** `scene.tsx` and `teacher.tsx` read every anchor
  position from a supplied `anchorPositionsM` map instead of importing
  `ANCHOR_POSITIONS_M`; `/player`'s reference surface passes the existing
  reference map, so its rendered pixels are unchanged. Camera poses and framing
  are not changed to suit stored scenes, and the source guard forbids any other
  non-reference player component from reading the reference constant directly.
- **P8 owns appearance.** The slots are placeholders, not art: no contract or
  schema change, and visual styling of stored scenes remains P8's.

**The stored-lesson player (T84).** `stored-lesson-player.tsx` exports
`StoredLessonPlayer({ lesson, atMs?, scene?, scheduler?, clock? })`: it takes the
stored `LessonView` and derives the sequenced playlist itself with
`buildLessonPlaylist(lesson)` — it never accepts a pre-built playlist, because a
playlist and a lesson passed separately can disagree and nothing would catch it
(`P6W-player-input`). Without `atMs` it starts at global 0; with `atMs` it calls
`locateLessonInstant` and starts paused at that scene and scene-local instant,
with the world advanced once to it and the active scene's indicator and narration
asserted. Each scene runs through its own resolved timeline, `WorldState` and
`WorldStore` from its `sceneSpec` and `cueSheet`. Scene switching is discrete and
exact (`P6W-player-boundary`): scene *n* owns `localMs < durationMs` and at
`localMs === durationMs` the next scene starts at localMs 0 in the same frame;
the scene indicator exposes `data-scene-index` and `data-local-ms-at-entry`, the
scene-local instant at which the scene was entered, updated on discrete entry
only and never per frame. Restart returns to scene 0 at `localMs` 0; the last
scene's end sets the finished state and announces `Lesson finished` once.

- **Narration source.** The visible narration is the active lesson scene's every
  `utterances[].text` in order (`P6W-player-narration`): `UtteranceMeasurement`
  deliberately drops text, so the playlist is timing data only. No audio element
  and no speech synthesis exist anywhere in the tree or sources; P6W plays a
  silent lesson (`P6W-voice`).
- **Injectable boundary and reuse (`P6W-player-testability`, `P6W-player-reuse`).**
  The `scene` prop takes a `StoredSceneBoundary` component defaulting to the
  stored 3D scene, which builds the T83 layout and a `SceneRenderDescription`
  from `stored-scene-description.ts` and renders it through the existing
  `scene.tsx`; `scene.tsx` accepts an optional `description` (its `Surface` also
  takes an optional `positionM` for stored object slots). Tests replace the
  boundary with a placeholder: no WebGL mock and no `scene.tsx` render in jsdom.
  The essential controls are the existing `DomFallback`, driven by the stored
  player's own play/pause/restart callbacks; `DomFallback` widens its single
  `manipulable` prop to an optional `manipulables` list so the active scene's one
  control per declared `Manipulable` (or none) reuses `ManipulableControl`.
- **Reuse of the playback hook.** `use-player.ts` gains one optional `atMs`
  (§5.1): a scene-local start instant that initialises the hook paused with the
  world advanced once. The stored player uses one `usePlayer` per active scene at
  the boundary, rather than a second playback loop; a scene switch unmounts the
  finished scene's hook and mounts the next scene's fresh timeline, world and
  store. The mounted `/player` reference surface passes neither `atMs` nor a
  description and its pixels are unchanged.

### 11.1  Deixis mechanics

- lookAt solves a look-at constraint on the head/spine chain.

- point solves IK for the chosen hand toward the anchor, holding for the cue’s duration.

- T32B's placeholder applies `aimFrom`'s unit direction with `lookAt`; the IK solve and hold arrive with the glTF rig.

- Both are **procedural constraints**, not baked clips. A baked point cannot target a runtime anchor.

## 12  Physics rules

### 12.1  One motivated light

The sun is a single directional light. Its elevation is cue-owned by `light.keyFromSun` (§8.1, ADR 0015). **Shadow length is derived:**

```text
shadowLength = objectHeight / tan(sunElevationDeg × π / 180)
```

Clamped to avoid division blow-up near the horizon, and the clamp is documented in the code with its reason.

`shadowLengthM(heightM, sunElevationDeg)` in `packages/scene/src/physics.ts` clamps the elevation to `[1, 90]` degrees: below 1 clamps to 1 (a 1 m upright at 1° casts ≈57.29 m), above 90 clamps to 90, and 90 yields **exactly** `0` rather than `1 / Math.tan(π/2)`. A `null` elevation yields a `null` shadow — no sun, no shadow — matching `sunLight(null)`. `REFERENCE_OBJECT_HEIGHT_M = 1` is a placeholder height in metres until the glTF asset supplies per-object heights; the ceiling is one reference upright, and the upgrade path is per-object height from that asset. The helper is pure, with no clock, I/O or randomness (`purity.test.ts`).

### 12.2  The consequence for content

If a lesson explains seasons, the shadow in shot 5 must be the shadow produced by the elevation the narration describes. **The render is the proof of the explanation.** A scene that fakes a shadow is a factual error with a nice picture.

### 12.3  Two instances, one light

July and January Earths share one light. If a scene needs two key lights to make its point, the point is wrong.

## 13  Data model

The full model is below. P2 creates eight of these tables — sessions, topics, evidence_packets, lessons, scenes, utterances, cost_entries and build_events — plus the pre-existing app_meta; the rest arrive with the phases that need them. P4's migration `0005` (T42) creates `notes`, `teachers`, `moderation_events`, `consents` and `tutor_answers`; `venues` and `eval_runs` are not yet created.

| **Table** | **Holds** | **Key columns** |
| --- | --- | --- |
| sessions | one learner’s visit | id, audience_profile jsonb, sensitivity jsonb, state, budget_tokens, created_at, expires_at, teacher_id |
| topics | what was asked | id, session_id, raw_text, normalised_intent, depth |
| evidence_packets | frozen research | id, topic_id, schema_version, researched_at, payload jsonb |
| lessons | built artefacts | id, session_id, evidence_packet_id, plan jsonb, status, duration_ms, ready_at, version, schema_version |
| scenes | per-scene records | id, lesson_id, index, idea, cue_sheet jsonb (null until directing), scene_spec jsonb, schema_version |
| utterances | narration + timings | id, scene_id, text, voice_id, utterance_key, start_ms, duration_ms, word_timings jsonb |
| build_events | in-order build progress, replayable | id, session_id, seq, state, payload jsonb, created_at |
| notes | end artefacts | id, lesson_id, payload jsonb, rendered_format, rendered_markdown, created_at |
| teachers | persona configs | id, display_name, archetype, voice_id, register_by_age jsonb, style, avatar_ref, created_at |
| tutor_answers | grounded answers | id, session_id, lesson_id, answer, resume_at_ms, grounded_claim_ids jsonb, created_at |
| venues | environments | id, asset_ref, lighting_rig jsonb, anchors jsonb |
| moderation_events | incidents | id, session_id, level, signal, action, reversible, created_at |
| cost_entries | spend | id, session_id, provider, model, prompt_version, artefact_kind, artefact_id, units, estimated_cost, created_at |
| eval_runs | quality history | id, suite, tier, model, started_at, score jsonb |
| consents | acknowledgements | id, subject_id, purpose, version, granted_at, withdrawn_at |

**The P2 tables (T19).** `build_events` is not in the original model: it is added by the `P2-tables` decision because SSE must replay a reconnect from stored rows, and an in-memory queue cannot. `cost_entries` gains `prompt_version`, `artefact_kind` and `artefact_id` by `P2-schema-gaps`, so §13.1's provenance requirement is checkable by a join rather than by reading a log. `utterances` carries no audio column in P2 and gains one with the P3 player.

- Every primary key is `uuid` with a database default (`gen_random_uuid()`), except `teachers.id`, which is `text` with no default (a logical id such as `teacher.maya`, T42), so a raw insert is valid without the application supplying an id.
- The foreign keys are `topics.session_id` → `sessions.id`; `evidence_packets.topic_id` → `topics.id`; `lessons.session_id` → `sessions.id` and `lessons.evidence_packet_id` → `evidence_packets.id`; `scenes.lesson_id` → `lessons.id`; `utterances.scene_id` → `scenes.id`; `cost_entries.session_id` and `build_events.session_id` → `sessions.id`. **Every one is `on delete cascade`,** so deleting a session removes its whole chain and leaves no orphan. `cost_entries.artefact_id` is deliberately not a foreign key: one ledger serves several artefact tables, so the pair is a provenance tag, not a referential claim.
- **Retention is resolved** (`OPEN-5`, §13.1): T74 writes `sessions.expires_at` as `created_at + 30 days` at session creation and the retention predicate reads it; no migration was needed. The constraint shape is T19's, `sessions.expires_at` stays nullable — null means no expiry for legacy rows, with no backfill — and every other session column is `not null`.
- Two unique constraints carry behaviour: `lessons_session_id_version_unique` on `(session_id, version)` enforces `P2-versioning` — a rebuild inserts `max(version) + 1` and a shipped row is never mutated — and `build_events_session_id_seq_unique` on `(session_id, seq)` makes the replay stream's order unique per session.
- **The utterance key is the join between a cue and its utterance.** Migration `0004` adds `utterances.utterance_key text not null`. A word-anchored cue carries `at.utteranceId`, which is the director's deterministic id (`${sceneId}:u1`); that string resolves to the `utterances` row whose `utterance_key` equals it — not to the row's uuid, which no cue ever names. The builder writes `utterance_key` from the director's utterance id, so every `atWord` cue in a stored cue sheet resolves to a stored `utterance_key` in the same scene. Without the column the join was open: the sheet named an id no row carried.
- `lessons` and `scenes` carry `schema_version` `int not null default 1`. `build_events.state` is restricted **in the database** by the check `build_events_state_check` to the eight §15 states — queued, researching, planning, composing, directing, validating, ready, failed — not merely by a TypeScript union, because a replayed stream must never read a state no player can render.

**What T20 writes.** `sessions` has no topic column, so `POST /api/v1/sessions` inserts the session and its topic in one `db.transaction`: if either insert fails, neither row is left behind. Four columns have no T20 input and carry documented placeholders — `topics.normalised_intent` repeats the raw topic until the research/normaliser task owns a normalised intent, `topics.depth` is `1`, `sessions.sensitivity` is `{ "flags": [] }`, and `sessions.budget_tokens` is the named constant `DEFAULT_SESSION_BUDGET_TOKENS = 60000`. The research/normaliser task, moderation and `OPEN-13`/P6 own the real values; T20 adds no migration to make room for them. `sessions.expires_at` was written as `null` by T20 as a placeholder because P2 recorded no deadline; T74 now writes `created_at + 30 days` there at creation and the retention predicate reads it (§13.1).

**What T21 writes.** `runResearch` inserts exactly one `evidence_packets` row per run: `topic_id` from the requested `TopicRef`, `schema_version` from the parsed packet, `researched_at` from the injected clock, and `payload` as the parsed packet with the topic and `researchedAt` pinned. Append-only holds because the module exposes no update or delete path — its runtime surface is exactly `ResearchError` and `runResearch` — so research on the same topic appends a version rather than rewriting one. A database-level guard is a P6 hardening candidate, not a T21 claim. `cost_entries` remains T26A's: T21 returns provenance (`model`, `promptVersion`, `units`) and writes no ledger row.

**What T22 writes.** Nothing. `runPlanner` returns the parsed `LessonPlan`; it has no database dependency, and its runtime exports are exactly `PlanRefusal` and `runPlanner`, so no insert, update or delete path exists to call. `lessons.plan` belongs to the lesson builder at T25A, which is the only writer of that column.

**What T25A writes.** `runBuild(sessionId, deps)` in `apps/server/src/modules/builder/builder.ts` drives `queued → researching → planning → composing → directing → validating → ready`, calling the real `runResearch`, `runPlanner`, `runComposer`, `runDirector` and `validateScene` modules and re-implementing none of their logic; T26A later threaded the provenance shape and `model` through their deps, and the builder consumes those results rather than restating them. Each stage's output is persisted before the next stage starts: the `evidence_packets` row (T21 returns its id, so `lessons.evidence_packet_id` is a real foreign key), the `lessons` row with the plan and `status = 'building'`, one `scenes` row per scene holding `scene_spec` with a null `cue_sheet`, then the director's `cue_sheet` and one `utterances` row per scene carrying the measured `start_ms` and `duration_ms`. Migration `0002` adds those two `utterances` columns as `not null` and `lessons.ready_at`, and drops `not null` from `scenes.cue_sheet` so composing's output can be stored before directing runs. That closes the T23B deferral recorded when the tables were created: the persisted `utterances` shape now matches the `Utterance` the TTS port returns, while `word_timings` stays nullable because null still means the engine returned no word boundaries. `lessons.ready_at` is written only after every scene validates, so a failed build leaves the row with `ready_at` null and `GET /api/v1/sessions/:id/lesson` cannot serve it. A failure stops the pipeline and appends one `failed` event carrying exactly one of `RESEARCH_FAILED`, `PLAN_FAILED`, `COMPOSE_FAILED`, `DIRECT_FAILED` or `VALIDATION_FAILED`; a validation refusal also names the scene row id, the cue and the rule in the event payload, and no provider code enters that vocabulary. Events get `seq = max(seq) + 1` inside the transaction that inserts them, with the session row locked `for update` first. `runBuild` itself writes no `cost_entries` row; T26A's ledger writes one per persisted artefact (below) and exposes no HTTP surface (T25B owns the routes).
A failed build keeps `status = 'building'` and `ready_at = null`: `ready_at` is the only readiness gate, and `GET /api/v1/sessions/:id/lesson` filters on it.

**What T25B adds.** Migration `0003` adds `build_events.created_at timestamptz not null default now()`, so the streamed `BuildEventView` carries a real row timestamp — `{ seq, state, payload, createdAt }`, ISO at the boundary. The builder's insert is unchanged; the database default fills the column. T25B writes no other column and no new table.

**What T26B adds.** Migration `0004` adds `utterances.utterance_key text not null`, and the builder writes the director's `result.utterance.utteranceId` into it, closing the gap where a stored cue sheet's `at.utteranceId` named no row (§13). T26B writes nothing else: `GET /api/v1/sessions/:id/lesson` is read-only, `getLessonView` performs one `select` per table (`lessons`, then `scenes`, then `utterances`) and assembles the `LessonView` without inserting, updating or deleting a row. A rebuild still inserts `version = max(version) + 1` (the builder is unchanged in that respect), so the version-1 row is never mutated and stays readable directly from the database; the route serves the highest `version` whose `ready_at` is not null.

**What T26A writes.** `recordCost(db, entry)` in `apps/server/src/modules/cost/ledger.ts` appends exactly one `cost_entries` row per artefact and does nothing else; the same module’s `amendCost(db, entry)` updates the one existing row in place — `units` and `estimated_cost` only — when a validation repair makes one more director call for the same cue sheet, so a repaired scene keeps one row with `units: 2` and the two calls’ summed cost and no second row is ever appended. The builder calls `recordCost` once for each artefact it has just persisted — the `evidence_packets` row, the `lessons` row, each `scenes` row at composing (`scene_spec`) and again at directing (`cue_sheet`) — so a two-scene build writes six rows and every `artefact_id` joins to a real row; a validation repair amends the refused scene’s `cue_sheet` row before re-validation, including when the repair call itself refuses after measuring usage. `artefact_id` stays a provenance tag, not a foreign key (§13). No stage module imports the ledger; research, plan, compose and direct only return the shared provenance shape. A build that fails before persisting an artefact writes no row for it, and a ledger row is never written before its artefact's row exists.

**The persona and consent tables (T39, [ADR 0019](adr/0019-p4-contract-set.md)).** `teachers` is a seeded reference table read by `GET /teachers`: it is created with the P4 migration (T42) and seeded in T44; T39 adds only the `TeacherView` contract and writes no migration. `ConsentView` is the view of a `consents` row (`subjectId` uuid, `purpose` `age_gate`, `version` `1`, `grantedAt` ISO), which the age-gate entry route writes in the same transaction as the session row (`P4-dod-5`, T45). `AgeGateAcceptance` is the request attestation `{ ageGateAccepted: true }` — a literal check, not truthiness, and an attestation rather than age verification.

**The persona seed (T44).** Migration `0006` (`0006_seed_teachers.sql`) is data-only and idempotent: one `INSERT ... ON CONFLICT (id) DO NOTHING` of the three signed personas, so a fresh `sce_test` and the persisted `sce_dev` both end at exactly three rows and re-applying changes nothing. `teachers.id` stays `text` with no default and the seed supplies the logical ids (`teacher.maya`, `teacher.sol`, `teacher.nia`); `voice_id` (`voice.maya` style) and `avatar_ref` (`procedural.teacher.a` style) are logical labels with no vendor voice or asset file; `register_by_age["16+"]` and `style` hold the prompt-facing register paragraph and tone rule drafted in T44 (§7). No table is created or altered by `0006`.

**What T45 adds.** Migration `0007` adds `sessions.teacher_id text not null default 'teacher.maya' references teachers(id)` (`sessions_teacher_id_teachers_id_fk`) — additive with a default, so it applies to the persisted `sce_dev` without a backfill and existing or teacherless inserts read `teacher.maya`. `sessions_teacher_id_teachers_id_fk` (`sessions.teacher_id → teachers.id`) is the one foreign key exception to the earlier "every one is `on delete cascade`" sentence: it is `on delete no action`, so deleting a persona must not delete its sessions. On an accepted `POST /api/v1/sessions`, the session, topic and `consents` row are written in one `db.transaction`: purpose `age_gate`, version `1`, `subject_id` the new session id, `granted_at` from the injected clock, `withdrawn_at` null. The gate is an attestation, not age verification: no birthdate, date of birth or age field is accepted or stored.

**What T46 writes.** Nothing. `runTutor` has no database dependency, no ledger import and no clock; its runtime exports are exactly `TutorRefusal` and `runTutor`, so no insert, update or delete path exists. It returns the parsed `TutorAnswer` and its provenance only — no `tutor_answers` row and no `cost_entries` row; T47 owns the route that writes `tutor_answers` and the single `tutor_answer` ledger row. The learner's question text is still never persisted (`P4-tables`, §20). The resume bound `[0, lessonDurationMs]` is a runtime check, not a `TutorAnswerSchema` check (`P4-tutor-codes`); the route supplies `lessonDurationMs` from the sequenced playlist's `durationMs` (ADR 0022, `P6W-atms`, T81), because `LessonPlan.durationTargetSec` is a target, not the truth.

**What T47 writes.** `POST /api/v1/sessions/:id/questions` writes exactly two rows in one `db.transaction`: one `tutor_answers` row holding `session_id`, `lesson_id`, `answer`, `resume_at_ms` and `grounded_claim_ids`, then `recordCost(tx, …)` appends its paired `cost_entries` row with `artefact_kind 'tutor_answer'`, `artefact_id` the inserted row's uuid, `provider 'mock'`, the provenance's `model`, `promptVersion` and `units`, and `estimated_cost '0.000000'` (§13.1). The model-supplied `TutorAnswer.id` is discarded in favour of the inserted uuid, and the response is re-parsed by `TutorAnswerSchema` with that id. There is one insert path and no price computation. A `TutorRefusal` writes neither row. The learner's question text is still never persisted: `tutor_answers` has no question column, the text is passed only into `runTutor`, and no logger carries it. The attached packet is read through `lessons.evidence_packet_id` (the stored foreign key, not the model-written `plan.evidencePacketId`), the session's `teacher_id` selects the `TeacherView`, and the session's `audience_profile` supplies the `AudienceProfile`; each jsonb column is parsed at this read boundary with `EvidencePacketSchema`, `TeacherViewSchema` or `AudienceProfileSchema`. `lessonDurationMs` is derived at request time by calling `buildLessonPlaylist(lesson)` and reading its `durationMs`, the sequenced sum of the scenes' resolved `timeline.durationMs` (ADR 0022, `P6W-atms`, T81) — the same number the client playlist uses — and it bounds both the question `atMs` and the `runTutor` resume check; `LessonPlan.durationTargetSec` is never read. A `LessonPlaylistError` for an unresolvable stored scene is refused `VALIDATION_FAILED` with the error's message naming the lesson, scene and codes, writing no row.

**What T48 writes.** Nothing. `runNotes` has no database dependency, no ledger import and no clock; its runtime exports are exactly `NotesRefusal` and `runNotes`, and `note-markdown.ts` exports exactly `renderNoteMarkdown`, so no insert, update or delete path exists. It returns the parsed `NoteArtifact` and its provenance only — no `notes` row and no `cost_entries` row; T49 owns the route that writes the `notes` row and the single `note` ledger row. The derived Markdown is produced by `renderNoteMarkdown(note)` from the structured payload, never stored in it: the renderer is deterministic and escapes HTML-significant and Markdown control characters in model text, passes no raw HTML through, and emits a link only for an explicit http or https target, neutralising a `javascript:` or `data:` target to plain text (`P4-notes-render`). The payload/column split stays T40's: `notes.payload` holds only `NoteArtifact` jsonb, `notes.rendered_markdown` holds the derived output and `rendered_format` the format identifier.

**What T49 writes.** `POST /api/v1/sessions/:id/notes` writes exactly two rows in one `db.transaction`: one `notes` row holding `lesson_id`, `payload` (the parsed `NoteArtifact` jsonb), `rendered_markdown` (one `renderNoteMarkdown(result.artefact)` output) and `rendered_format 'markdown'`, then `recordCost(tx, …)` appends its paired `cost_entries` row with `artefact_kind 'note'`, `artefact_id` the inserted `notes` row's uuid, `provider 'mock'`, the `runNotes` provenance's `model`, `promptVersion` and `units`, and `estimated_cost '0.000000'` (`P4-notes-ledger-tx`, §13.1). A forced ledger failure rolls the transaction back and leaves zero `notes` rows and zero `cost_entries` rows; a `NotesRefusal` (`NOTE_INVALID` or `NOTE_CITATION_UNRESOLVED`) or a session with no ready lesson writes neither row. The response and the share read use the strict `NoteView` contract (`packages/contracts/src/note-view.ts`): `{ id, lessonId, payload: NoteArtifactSchema, renderedMarkdown, renderedFormat: literal('markdown'), createdAt }`, reusing `NoteArtifactSchema` by identity and not restating `lessonVersion` or `evidencePacketId`, which already live in `payload` (`P4-notes-view`). `GET /api/v1/notes/:id` reads the stored `notes` row only, parses it through `NoteViewSchema` and returns the stored `rendered_markdown` verbatim; it never calls `runNotes` or `renderNoteMarkdown`. The payload/column split stays T40's: `notes.payload` is the structured `NoteArtifact` jsonb, `rendered_markdown` the derived Markdown and `rendered_format` the format identifier. The attached packet is read through `lessons.evidence_packet_id`, the audience from `sessions.audience_profile` and the persona through `sessions.teacher_id`, each jsonb parsed at this read boundary; `generatedAt` is supplied by the route's injected clock, and T48's `runNotes` stays clock-free (`P4-notes-time`).

**What T51 writes.** `POST /api/v1/sessions/:id/signals` inserts exactly one `moderation_events` row holding `session_id`, `level`, `signal` (the parsed strict object with exactly the three keys `kind`, `severity` and `detectorVersion` and no other field), `action`, `reversible: true` and the database-default `created_at` (`id` is the database default uuid). The previous level is the highest-ranked level ever recorded in `moderation_events` for that session — ranked by the contract's closed order `clear < warned < muted < paused` — or `clear` when there are no rows; the reader never orders by `created_at` (`P4-mod-previous`). The service calls T50's `decide` and duplicates no ladder table or kind/severity branch, reads `sessions.sensitivity` tolerantly (the `flags` array only when the jsonb object carries an array of strings, otherwise empty, `P4-mod-sensitivity`), and writes no `cost_entries` row (`P4-mod-no-ledger`) and no other table. The event records the signal even when the ladder maps it to action `none`. No transcript, media or learner input is logged or stored: the `signal` column carries `kind`, `severity` and `detectorVersion` only (`P4-mod-no-log`).

**The tutor and note payloads (T40, [ADR 0019](adr/0019-p4-contract-set.md)).** `notes.payload` stores the structured `NoteArtifact` jsonb only; it carries no rendered Markdown or prose field the renderer trusts. The derived Markdown is stored in its own `rendered_markdown` text column — added to §13's `notes` row above and **adopted by instruction** (T42 creates it) — while `rendered_format` stays the format identifier. `tutor_answers` (created by migration 0005, T42) stores the generated answer, its `resume` and its grounded claim IDs, with `id` equal to `TutorAnswer.id` and the ledger's `artefact_id`; learner question text is deliberately not persisted. The note reuses `SourceSchema`/`Source` from `evidence.ts` and `Claim['id']` for claim IDs, enforcing non-empty at the note boundary because `evidence.ts` exports no runtime claim-id schema; `NoteArtifact.topic` is adopted as a non-empty string by instruction.

**The moderation event payload (T41, [ADR 0019](adr/0019-p4-contract-set.md)).** A `moderation_events` row (columns id, session_id, level, signal, action, reversible, created_at; T42 creates it) logs the strict signal's `kind`, `severity` and `detectorVersion` in `signal`, plus `level`, `action` and `reversible`; it never logs a transcript, raw text, audio, video or media; the action cannot be `remove` and the level cannot be `removed`; the learner's question/transcript is not persisted.

**The five P4 tables (T42).** Migration `0005` is purely additive — five `create table` statements with their constraints, no backfill, no existing table altered — so it applies safely to a persisted `sce_dev` (the opposite of `0004`'s three-step shape). `notes` holds `id` uuid pk default `gen_random_uuid()`, `lesson_id` → `lessons.id`, `payload` jsonb (structured `NoteArtifact` only), `rendered_markdown`, `rendered_format` and `created_at`; rows are append-only by convention, so regenerating inserts a new row. `teachers` has `id` text pk with no default (a logical id such as `teacher.maya`, not a uuid), `display_name`, `archetype`, `voice_id`, `register_by_age` jsonb, `style`, `avatar_ref` and `created_at`; T42 creates the table empty and T44 seeds it. `moderation_events` holds `id` uuid pk, `session_id` → `sessions.id`, `level` text (named check `moderation_events_level_check`: `clear`, `warned`, `muted`, `paused`), `signal` jsonb, `action` text (named check `moderation_events_action_check`: `none`, `warn`, `mute`, `pause`), `reversible` boolean (named check `moderation_events_reversible_check`: `reversible = true`) and `created_at`; the checks are the database-level form of “never permanently removes”, so no `remove` action or `removed` level can be stored even if the ladder is wrong. `consents` holds `id` uuid pk, `subject_id` → `sessions.id`, `purpose` text (named check `consents_purpose_check`: `purpose = 'age_gate'`), `version`, `granted_at` and nullable `withdrawn_at`; withdrawal is out of V1 — V1 has no user-facing withdrawal flow, recorded plainly under `P6-retention-absent` in `docs/ROADMAP.md` — retention is resolved per §13.1 (T74), and the constraint shape is T42's, exactly as T19 did for expiry. `tutor_answers` holds `id` uuid pk default `gen_random_uuid()`, `session_id` → `sessions.id`, `lesson_id` → `lessons.id`, `answer`, `resume_at_ms` integer not null with the named check `tutor_answers_resume_at_ms_check` (`>= 0`), `grounded_claim_ids` jsonb and `created_at`; it has no question text column and no column for the learner's input. Every foreign key is a named constraint — `notes_lesson_id_lessons_id_fk`, `tutor_answers_session_id_sessions_id_fk`, `tutor_answers_lesson_id_lessons_id_fk`, `moderation_events_session_id_sessions_id_fk`, `consents_subject_id_sessions_id_fk` — and every one is `on delete cascade`, so deleting a session removes its session-owned rows and its lessons cascade to their notes while `teachers` survives. Every `created_at` is `timestamptz not null default now()`.

### 13.1  Storage rules

- Never persist per-frame pose history.

- Evidence packets are append-only. Updating research creates a new version.

- Every generated artefact records the model, prompt version, and cost that produced it. `cost_entries` is written by `modules/cost/ledger.ts` (`recordCost` inserts a row, `amendCost` amends the artefact’s existing row in place) and by nothing else: one row per persisted artefact, inserted only after the artefact's own row exists, so `artefact_id` names a real row in `evidence_packets`, `lessons`, `scenes`, `tutor_answers` or `notes`. The builder, T47's tutor route and T49's notes route are the callers today; the builder writes the first four kinds and a two-scene build writes six rows, while the tutor route writes `tutor_answer` with `artefact_id` equal to the inserted `tutor_answers` row uuid and the notes route writes `note` with `artefact_id` equal to the inserted `notes` row uuid; the six P4-relevant kinds are `evidence_packet`, `lesson`, `scene_spec`, `cue_sheet`, `tutor_answer` and `note`. A validation repair never appends a second row: it amends that scene’s `cue_sheet` row to `units: 2` and the summed cost of both director calls (T79F, §9/§15).

- `estimated_cost` is supplied by the caller as the numeric wire string (`'0.000000'` in P2) and is never computed from a price table. Pricing belongs to the adapter; a ledger that prices calls is a ledger that disagrees with the invoice. `provider` defaults to `'mock'`; a real adapter passes its own name.

- Every LLM stage returns one provenance shape, `{ model, promptVersion, units }`. `units` is the provider calls that produced the artefact — research 1 per run, plan 1, compose one per scene brief, direct one per scene, or the director calls that produced one scene’s sheet: two after a validation repair, on that scene’s one `cue_sheet` row with the two calls’ summed cost — so a stage's rows sum to its provenance; each per-scene row carries `units: 1` normally and `units: 2` for a repaired scene, never a second row.

- TTS is deliberately outside the ledger: an utterance carries no model or prompt version, and `OPEN-1`/`P4-vendor` leaves no vendor to name. `tts` is deliberately absent from the kinds under `P4-vendor` (no TTS vendor or API key in P4) and lands with the first real TTS adapter, not as a speculative row; this amends the phase DoD's "Cost ledger entries for each generated artefact".

- Retention is explicit per table, and deletion is proved by a test, not by intention. OPEN-5 resolved to a 30-day window from session creation: `apps/server/src/db/retention.ts` owns `RETENTION_DAYS = 30`, `expiresAtFor(createdAt)` = `created_at + 30 days`, and the one `isLiveSession()` predicate every read path uses (`getSession`, `getLessonView`, `getNoteView`); `createSession` writes `created_at` and `expires_at` from the injected creation clock, so a past clock births an expired session. The predicate compares against the database clock `now()`, not an injected JavaScript clock; `expires_at` null means no expiry (legacy rows, no backfill migration). An expired session is indistinguishable from an unknown one: every session-scoped route returns its existing `SESSION_NOT_FOUND` with zero rows written and `GET /api/v1/notes/:id` returns `NOTE_NOT_FOUND`; no new error code or contract change. `apps/server/src/db/purge-expired.ts` exports `purgeExpiredSessions(db, { dryRun })` returning per-table counts and the `pnpm db:purge-expired` CLI refuses to run without `DATABASE_URL`, prints the target database and counts, and supports `--dry-run`; it deletes only sessions where `expires_at` is not null and `expires_at <= now()` and relies on the existing cascade, so null-expiry sessions, `teachers` and `app_meta` survive. Scheduling the purge is P7's.

- Database tests run against a dedicated `sce_test` database created on demand by `apps/server/src/db/test-database.ts`, with every migration applied from scratch on each run. The URL is derived from `DATABASE_URL` with the host forced to `127.0.0.1` (`GOTCHAS.md` §2.2), and an unreachable server fails the run with `DatabaseUnreachableError` naming that host and the driver's code. A skipped database test is a failed one (`P2-db`). A test may reset `sce_test`'s `public` schema; it never touches `sce_dev` or the docker volume.

- V2 adds materials, material_pages, chunks (with vector(1536)), citations, courses, enrollments, rooms, participants, publications.

## 14  API surface

Base /api/v1. Typed errors only.

```text
GET    /health/live
GET    /health/ready
GET    /teachers
POST   /sessions                     { topic, audience, ageGateAccepted: true, teacherId? } → session
GET    /sessions/:id
POST   /sessions/:id/build            starts the pipeline           → 202 SessionView
GET    /sessions/:id/build/events     SSE: progress + stage payloads
GET    /sessions/:id/lesson
POST   /sessions/:id/questions        { text, atMs }                → answer + resume
POST   /sessions/:id/notes            → NoteView
GET    /notes/:id                      → stored NoteView
POST   /sessions/:id/signals          moderation signal (no media)
```

**Shipped in P2:** `GET /health/live`, `GET /health/ready`, `POST /sessions`, `GET /sessions/:id`, `POST /sessions/:id/build`, `GET /sessions/:id/build/events` and `GET /sessions/:id/lesson`. The rest of the block — `GET /teachers`, `POST /sessions/:id/questions`, `POST /sessions/:id/notes`, `GET /notes/:id` and `POST /sessions/:id/signals` — are later-phase routes and are not registered in P2.

Error shape:

```json
{ "error": { "code": "LESSON_NOT_READY", "message": "Session `6f1c0f7a-4e7b-4f3f-9f1a-2b3c4d5e6f70` has no ready lesson yet.", "requestId": "…", "retryable": false } }
```

Codes are stable identifiers, not prose. Messages are user-facing and specific. No stack trace, SQL, or cross-session existence leakage.

**T20 implements the first two session routes.** `POST /api/v1/sessions` (extended by T45 below) validates `{ topic, audience, ageGateAccepted, teacherId? }`, inserts the session and its topic in one transaction, and returns `201` with a body that round-trips through `SessionViewSchema` — `{ id, topic, audience, state, createdAt, expiresAt }`, ISO strings at the boundary, `expiresAt` nullable. After T45's gate check, validation runs before any write: a missing or empty `topic`, an `audience` that is not an `AudienceProfile`, or an unknown body field returns `400 VALIDATION_FAILED`. `GET /api/v1/sessions/:id` returns the same view, `404 SESSION_NOT_FOUND` for a well-formed uuid with no row, and `400 VALIDATION_FAILED` for a path segment that is not a uuid, so Postgres's uuid cast error never reaches the client as a `500`. The created session's `state` is `queued`, the first of §15's eight states; T19's round-trip test used `grounding` as a sample value, and that is a fixture, not a policy.

**T45 enforces the 16+ gate and teacher selection on `POST /api/v1/sessions`.** The body is strict `{ topic, audience, ageGateAccepted: true, teacherId? }`. The gate is checked first (`P4-gate-order`): any body that is not a JSON object, or whose `ageGateAccepted` is not literally `true` (missing, `false`, `"true"` or `1`), returns `400 AGE_GATE_REQUIRED` with zero rows written. Only after the gate passes are unknown fields (including `birthDate`, `dateOfBirth`, `dob` and `age`), `topic`, `audience` and `teacherId` validated; any failure returns `400 VALIDATION_FAILED` and writes zero rows. `teacherId` is optional, defaults to `teacher.maya`, and is validated against the `teachers` table; an unknown or invalid id returns `400 VALIDATION_FAILED` naming `teacherId` and writes zero rows. On acceptance the session, topic and the `consents` row (purpose `age_gate`, version `1`, `subject_id` the new session id, `granted_at` from the injected clock) are written in one transaction. The gate is an attestation, not age verification: no birthdate, date of birth or age field is accepted or stored. `GET /api/v1/sessions/:id` answers `404 SESSION_NOT_FOUND` as before. The `SessionView` is unchanged at its six fields and carries no `teacherId` (`P4-session-view-unchanged`).

**T25B implements the build routes.** `POST /api/v1/sessions/:id/build` claims the runner's single-flight slot synchronously and returns `202` with the existing `SessionView`; the build runs after the response, so the POST never waits for the pipeline. A second POST for a building session is `409 BUILD_ALREADY_RUNNING`; a non-uuid id is `400 VALIDATION_FAILED` and an unknown uuid `404 SESSION_NOT_FOUND`, matching T20. `GET /api/v1/sessions/:id/build/events` is `text/event-stream`, one frame per stored row: `id: <seq>`, `event: <state>`, and `data:` a JSON `BuildEventView` (`{ seq, state, payload, createdAt }`). It replays from `seq 1` when given no cursor, honours `Last-Event-ID: N` (which wins over `?afterSeq=N`) by sending only `seq > N`, and closes the response after the `ready` or `failed` terminal event. No frame is sent twice across a reconnect because the cursor is the last delivered `seq`. No auth, CORS, rate limiting or OpenAPI in P2.

**T26B implements the lesson read route.** `GET /api/v1/sessions/:id/lesson` returns the newest ready lesson for a session as a body that round-trips through `LessonViewSchema` — `{ id, sessionId, version, readyAt, plan, scenes }`, where each scene is `{ id, index, idea, sceneSpec, cueSheet, utterances }` and each utterance is `{ utteranceId, text, startMs, durationMs, wordTimings }`. The schema reuses `LessonPlanSchema`, `SceneSpecSchema`, `CueSheetSchema` and `WordTimingSchema` rather than restating them; `utteranceId` is mapped from `utterances.utterance_key`, and `readyAt` is an ISO string. The route is read-only: it imports no builder, runner, ledger or pipeline stage, and it never writes. It answers three ways, each parsed by `ApiErrorSchema` and none a `500`: `400 VALIDATION_FAILED` for a path segment that is not a uuid (before any query, matching T20/T25B); `404 SESSION_NOT_FOUND` for a well-formed uuid with no session; and `404 LESSON_NOT_READY` for a real session with no lesson whose `ready_at` is set — including a failed build, whose `lessons` row exists but has `ready_at` null. **Version-selection rule:** the route serves the row with the highest `version` among those with `ready_at is not null`, ordered by `version` descending, not by `ready_at`; a rebuild's new row has the higher version even if an older row's timestamp were later. There is no list route, pagination, auth or caching in P2.

**T44 implements the teachers read route.** `GET /api/v1/teachers` returns `200` with an array of the three seeded `TeacherView`s, ordered by id ascending (`teacher.maya`, `teacher.nia`, `teacher.sol`), each parsed by `TeacherViewSchema` at the read boundary. It is read-only: one `select` against `teachers`, no auth, no pagination, no filter and no LLM call. The route exists only for `GET` on the collection — no other verb and no `/api/v1/teachers/:id` — and is registered when the app has a database, like the session and lesson routes.

**T47 implements the tutor question route.** `POST /api/v1/sessions/:id/questions` validates the body with the real `TutorQuestionSchema` imported from `@sce/contracts` at runtime (not hand-rolled; the schema is strict) and returns `200` with a body parsed by `TutorAnswerSchema`: `{ id, answer, groundedClaimIds, resume: { atMs } }`, where `id` is the inserted `tutor_answers` row uuid. Validation order and outcomes: a non-uuid path segment → `400 VALIDATION_FAILED`; a body failing `TutorQuestionSchema` (non-object, missing or empty `text`, negative or fractional `atMs`, unknown key) → `400 VALIDATION_FAILED`; an unknown session uuid → `404 SESSION_NOT_FOUND`; a session with no ready lesson → `404 LESSON_NOT_READY`; a question whose `atMs` exceeds `lessonDurationMs` → `400 VALIDATION_FAILED` naming `atMs` and the bound `[0, lessonDurationMs]`, with equality accepted. The service reads the newest ready lesson through `getLessonView`, the attached packet through `lessons.evidence_packet_id`, the persona through `sessions.teacher_id`, and `lessonDurationMs` from `buildLessonPlaylist(lesson).durationMs` — the sequenced sum of the scenes' resolved `timeline.durationMs` (ADR 0022, `P6W-atms`, T81), so the server bound and the client playlist agree on one number. That one number bounds both the question `atMs` check and the `runTutor` resume check; a `LessonPlaylistError` from an unresolvable stored scene maps to the existing refusal `400 VALIDATION_FAILED` naming the lesson, the scene and every code, with zero rows written; `LessonPlan.durationTargetSec` is never read. A `TutorRefusal` maps by code: `TUTOR_ANSWER_INVALID` → `502`, `TUTOR_CITATION_UNRESOLVED` and `TUTOR_RESUME_OUT_OF_RANGE` → `422`; every refusal uses the existing error envelope with the specific code, `requestId` and `retryable: false`, and no enumerated outcome is a `500`. One HTTPS turn per question: the route reads no prior `tutor_answers` row for history, and it writes only the `tutor_answers` row and its paired `cost_entries` row in one transaction — no notes, moderation, build event or session mutation. The T72 budget guard runs before the provider call: at or above the $0.75 per-session ceiling the route returns `402 COST_CEILING_REACHED` parsed by `ApiErrorSchema` with `retryable: false`, writes zero `tutor_answers` and `cost_entries` rows, and leaves the LLM call count unchanged; below the ceiling it still answers `200` and writes one ledger row. No auth, CORS, rate limit or OpenAPI.

**T49 implements the notes routes.** `POST /api/v1/sessions/:id/notes` takes no body: an absent body or an empty object is accepted, and any non-empty or non-object body (for example `{ extra: true }`) returns `400 VALIDATION_FAILED` with zero rows written. Validation order and outcomes: a non-uuid path segment → `400 VALIDATION_FAILED`; a non-empty or non-object body → `400 VALIDATION_FAILED`; an unknown session uuid → `404 SESSION_NOT_FOUND`; a session with no ready lesson → `404 LESSON_NOT_READY`; a `NotesRefusal` maps by code: `NOTE_INVALID` → `502` and `NOTE_CITATION_UNRESOLVED` → `422`; every refusal uses the existing error envelope with the specific code, `requestId` and `retryable: false`. A success returns `201` with a body parsed by `NoteViewSchema`: `{ id, lessonId, payload, renderedMarkdown, renderedFormat: 'markdown', createdAt }`, where `id` is the inserted `notes` row uuid and `payload` is the parsed `NoteArtifact` (`P4-notes-view`, `P4-notes-route-codes`). The service reads the newest ready lesson through `getLessonView`, the attached packet through `lessons.evidence_packet_id`, the audience from `sessions.audience_profile` and the persona through `sessions.teacher_id`, calls T48's `runNotes` and `renderNoteMarkdown` rather than restating grounding, citation or Markdown logic, and writes the `notes` row and its paired `cost_entries` row in one transaction (§13). `GET /api/v1/notes/:id` returns `200` with the stored `NoteView` parsed by `NoteViewSchema` including the stored `renderedMarkdown` verbatim, `400 VALIDATION_FAILED` for a non-uuid and `404 NOTE_NOT_FOUND` for an unknown uuid. The read never calls `runNotes` or `renderNoteMarkdown` and never regenerates a note. A note is immutable: there is no update or delete route, and regenerating inserts a new row (`P4-notes`). **P6 limitation:** `GET /api/v1/notes/:id` carries no session in the path and P4 has no auth, so there is no cross-session control to check; a note id is an unguessable uuid treated as a bearer capability (`P4-notes-capability`), and no test claims a cross-session control that does not exist. The T72 budget guard runs before `runNotes`: at or above the $0.75 per-session ceiling the route returns `402 COST_CEILING_REACHED` parsed by `ApiErrorSchema` with `retryable: false`, writes zero `notes` and `cost_entries` rows, and leaves the provider uncalled; below the ceiling it still answers `201` and writes one ledger row. No auth, CORS, rate limit or OpenAPI.

**T50 implements the moderation ladder as a pure function.** `apps/server/src/modules/moderation/ladder.ts` has runtime export surface exactly `['decide']` — `decide(previous, signal, sensitivity)` — with no route, no persistence, no database, no clock and no I/O; the signals route and any `moderation_events` write remain T51. The severity mappings live in one private module-level table constant (not exported), matching P4-ladder-table exactly: from `clear`, `low` → `warn`/`warned`, `medium` → `mute`/`muted`, `high` → `pause`/`paused`; from `warned`, `low` → `none`, `medium` → `mute`/`muted`, `high` → `pause`/`paused`; from `muted`, `low` → `none`, `medium` → `pause`/`paused`, `high` → `pause`/`paused`; from `paused`, `none` at every severity. Where the action is `none` the level stays at the previous level. These mappings are adopted product policy by instruction, not derived from the design (`P4-ladder-policy`), so a policy change is one table data edit and one test-table edit. `sensitivity` is `{ flags: readonly string[] }`: any non-empty flag set adds one extra step capped at `paused`, empty flags add nothing, no rule reads a specific flag name and no flag vocabulary is named (`P4-ladder-sensitivity`), so every non-empty set behaves identically. Two kind rules apply after the table and flag step: `self_harm` always yields level `paused` regardless of previous level or severity; `off_topic` caps the resulting level at `warned` but never below the previous level, because `off_topic` is not harmful and muting for it is disproportionate (`P4-ladder-kinds`); the other three kinds follow the table. `decide` returns a `ModerationDecision` parsed by `ModerationDecisionSchema` from `@sce/contracts`, so it cannot return a value its own contract rejects: level is within `clear`, `warned`, `muted`, `paused`, action is within `none`, `warn`, `mute`, `pause`, and `reversible` is the literal `true` (`P4-ladder-contract`). For every input the returned level is at or above the previous level in the order `clear` < `warned` < `muted` < `paused`; `paused` is terminal and P4 provides no de-escalation path (`P4-ladder-monotone`). There is no `remove` action and no `removed` level: autonomous moderation may only warn, mute or pause, and permanent removal stays human-only (AGENTS.md §1.2 invariant 11).

**T51 implements the moderation signal route.** `POST /api/v1/sessions/:id/signals` validates the body with the real `ModerationSignalSchema` imported from `@sce/contracts` at runtime (strict `{ kind, severity, detectorVersion }`) and returns `200` — not `201`, because the result is not an addressable created resource (`P4-mod-response`) — with a body parsed by `ModerationDecisionSchema`: `{ level, action, reversible: true }`. Validation order and outcomes: a non-uuid path segment → `400 VALIDATION_FAILED`; a body failing `ModerationSignalSchema` (non-object or absent body, missing field, unknown enum value, bad `detectorVersion` including a data URL, or any unknown or media-shaped key such as `media`, `audio`, `video`, `frames`, `image`, `dataUrl`, `base64`, `url`, `transcript`, `text` or `rawText`) → `400 VALIDATION_FAILED` naming the offending path or key; an unknown session uuid checked after the body → `404 SESSION_NOT_FOUND`. Every error uses the existing `ApiErrorSchema` envelope with the specific code, `requestId` and `retryable: false`, and no enumerated outcome is a `500`. The previous level is the highest-ranked level in `moderation_events` for the session, or `clear` when there are no rows, ranked by the contract's closed level order and never by `created_at` (`P4-mod-previous`); the service reads `sessions.sensitivity` tolerantly — `flags` only when the jsonb carries a string array, otherwise empty — and passes it to T50's `decide` (`P4-mod-sensitivity`). On success it inserts exactly one `moderation_events` row (including when the decision's action is `none`), writes no `cost_entries` row and no other table, and logs no transcript, media or learner input (`P4-mod-no-ledger`, `P4-mod-no-log`). The persisted level is the learner-facing effect; T55 applies mute and pause to playback through the existing player controls (`P4-mod-learner-state`). T51 registers no GET route and adds no auth, CORS, rate limit or OpenAPI.

**T53 implements the `/start` learner entry.** `apps/web/src/app/start/page.tsx` is a thin server page that renders the `'use client'` `LearnerEntry` form (`apps/web/src/features/learner/learner-entry.tsx`), so no fetch runs during prerender and the Cache Components rule (GOTCHAS §3.5) is not triggered; the page itself has no server-side fetch. The form collects `topic`, three audience selects (`readingLevel`, `priorKnowledge`, `pace`) whose `<option>` lists come from `AudienceProfileSchema.shape.*.options`, displays `ageBand` as the fixed `16+` statement rather than a control because it has one legal value, offers an optional teacher select, a labelled age-gate checkbox, and one submit button; every control is a native labelled element with a visible label matched to its accessible name. On mount the client calls `GET ${API_BASE}/api/v1/teachers`, where `API_BASE` is exactly `process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8081'` (never 8080), and populates the teacher select from `TeacherViewSchema`-parsed items; it defaults to `teacher.maya`, a blank option omits `teacherId` so the server default applies, and a rejected, non-ok, empty or malformed response still leaves the select showing `teacher.maya` and the form submittable (`P4-entry-teacher`). The submit button is disabled until the checkbox is ticked and the submit handler refuses an unchecked submit, so no POST is sent; the checkbox is convenience and T45's server gate is the enforcement. Once ticked, the client posts to `${API_BASE}/api/v1/sessions` with the exact body `{ topic, audience: { ageBand: '16+', readingLevel, priorKnowledge, pace }, ageGateAccepted: true }` plus `teacherId` only when a teacher is selected, built once in `learner-api.ts`; the `ageGateAccepted: true` literal exists in that one place and no code path sends `false` or omits the field (`P4-entry-client-gate`, `P4-entry-audience`). A 201 is parsed by `SessionViewSchema` and its `id` and `state` are rendered in a `role="status"` region. A non-ok body is parsed by `ApiErrorSchema` and its `code` is rendered in a `role="alert"` region (for example `AGE_GATE_REQUIRED`, `VALIDATION_FAILED`, `SESSION_NOT_FOUND`); an unparseable body or a network failure renders a generic message in the same alert region and the form remains usable for a resubmit (`P4-entry-errors`, `P4-entry-result`). The entry makes no `/build` call, mounts no player, links to no route, and adds no dependency or lockfile change.

**T54A implements the `/sessions/[sessionId]` ask panel.** `apps/web/src/app/sessions/[sessionId]/page.tsx` is a thin server page (no `'use client'`, no fetch, no server data read) that awaits `params: Promise<{ sessionId: string }>` and `searchParams: Promise<{ atMs?: string | string[] }>`, reads `atMs` through the pure `parseAtMs` helper in `learner-api.ts` (missing, empty, negative, fractional, non-numeric or unsafe values fall back to 0), and renders the `'use client'` `AskPanel` (`apps/web/src/features/learner/ask-panel.tsx`) with `sessionId` and `atMs` as props; the awaiting route is wrapped in `Suspense` like `/player`, and nothing fetches during prerender, so the Cache Components rule (GOTCHAS §3.5) is not triggered (`P4-web-ask-route`, `P4-web-ask-atms`). `atMs` comes from `?atMs=` as the seed (superseded at T85: the live instant is read at submit time through `readAtMs` when the stored player is mounted, `P6W-ask-live-atms`). The panel is a native labelled form: a `textbox` named `Question`, one submit `button` named `Ask` whose `disabled` attribute is asserted while the input is empty (the submit handler also refuses an empty or whitespace-only question, sending zero requests), and `learner-api.ts`'s `askTutor` posts the exact body `{ text, atMs }` to `POST ${API_BASE}/api/v1/sessions/:id/questions`, sharing the existing `API_BASE` and the single `ApiErrorSchema` envelope parser with `createSession`. The 200 body is parsed by `TutorAnswerSchema` and appended to a client-state transcript list (`<ol aria-label="Transcript">` with one `<li>` per answer) that renders the question text, the answer text as text only (no `dangerouslySetInnerHTML`, no `innerHTML`), the answer's `groundedClaimIds` and a resume link whose literal href is `/player?at=<resume.atMs>` (superseded at T85: `/sessions/<sessionId>?atMs=<ms>`, `P6W-resume-href`); no source text is invented for an answer because P4 exposes no evidence-packet read (`P4-web-ask-claims`, `P4-web-ask-resume`). The transcript is client state only: zero requests on mount and no history or questions-read GET exists, so a reload clears it (`P4-web-ask-transcript`). Each new answer is announced once in a `role="status" aria-live="polite"` region and typing or an unrelated re-render does not grow the announcement count. A non-ok body is parsed by `ApiErrorSchema` and its code is rendered in a `role="alert"` region (`VALIDATION_FAILED`, `SESSION_NOT_FOUND`, `LESSON_NOT_READY`, `TUTOR_CITATION_UNRESOLVED`, `TUTOR_RESUME_OUT_OF_RANGE`, `TUTOR_ANSWER_INVALID`); an unparseable body, a network failure or a 200 failing `TutorAnswerSchema` falls back to a generic message and the form stays usable for a resubmit. T54A adds no `/build`, moderation `/signals` or `/notes` call, no history endpoint, no player mount, no dependency and no lockfile change; the notes render decision (`P4-web-notes-render`) belongs to T54B.

**T54B implements the notes view and the shared note read.** `apps/web/src/app/sessions/[sessionId]/page.tsx` stays a thin server page and now renders the `'use client'` `NotesView` (`apps/web/src/features/learner/notes-view.tsx`) beside `AskPanel` inside the same `Suspense` boundary; no second mount page for generation exists (`P4-web-notes-route`). The notes region is `<section aria-label="Notes">` with an h2 `Notes` heading; one labelled `Generate notes` button posts to `POST ${API_BASE}/api/v1/sessions/:id/notes` through `learner-api.ts`'s `generateNotes`, which sends the empty object body `{}` over the same single JSON exchange and the same single `ApiErrorSchema` parser (`exchangeJson` with `postJson` as its POST form, one `fetch` each for the teachers fallback and the exchange; no second error parser). The 201 is parsed by `NoteViewSchema` and rendered from the structured payload only: title (h3), topic, generatedAt, each section's heading (h4) and claim ids, each claim's claimId and text, each source's title, publisher and licence when present, every value React text; heading levels follow the page without skipping (session page h1 → h2 `Notes` → h3 note title → h4 section heading) (`P4-web-notes-dom`, `P4-web-notes-generate`). Each press is a new POST and therefore a new immutable note row; the view appends the new note without mutating the previous one, and a share link with the literal href `/notes/<noteId>` appears once a `NoteView` has been rendered (`P4-web-notes-generate`). A source becomes an anchor only when its URL parses as http or https, rendered with `rel="noopener noreferrer"`; a `javascript:`, `data:` or `ftp:` URL renders as plain text with no anchor at all (`P4-web-notes-dom`). The stored `renderedMarkdown` appears byte-equal inside one `pre` element as text and is never parsed into HTML; no `dangerouslySetInnerHTML` and no `innerHTML` exists in the notes view, the share view or either route, proved by a source scan. A non-ok body is parsed by `ApiErrorSchema` and its code is rendered in one `role="alert"` region (`VALIDATION_FAILED`, `SESSION_NOT_FOUND`, `LESSON_NOT_READY`, `NOTE_INVALID`, `NOTE_CITATION_UNRESOLVED`); an unparseable body, a network failure or a 201 failing `NoteViewSchema` renders a generic message and leaves the button usable. `apps/web/src/app/notes/[noteId]/page.tsx` is a thin server page (no `'use client'`, no fetch, no `process.env`) that awaits `params: Promise<{ noteId: string }>` inside `Suspense` and renders the `'use client'` `NoteShare` (`apps/web/src/features/learner/note-share.tsx`); the component fetches `GET ${API_BASE}/api/v1/notes/:id` with `cache: 'no-store'` inside `useEffect` after mount only, proved by zero fetch calls under `renderToStaticMarkup` plus the source scan (`P4-web-share-route`). The share page renders the same structured `NoteDocument` read-only with no Generate button and no session-scoped controls, heading levels h1 → h2 `Shared note` → h3 note title → h4 section heading, and one `role="alert"` message for a 404 `NOTE_NOT_FOUND`, a 400 `VALIDATION_FAILED` malformed id, a network failure or a malformed 200 body. `note-share.tsx` states in a comment that the note id is a bearer capability (`P4-notes-capability`) and that no access control and no session check exist on the read. `learner-api.ts` gains `getNote(noteId)` and `generateNotes(sessionId)` reusing `API_BASE`, `exchangeJson`/`postJson`, the single `errorFrom` parser and `NoteViewSchema`, with no new dependency and no lockfile change. Under `P4-web-start-link` the `/start` status region gains a link to `/sessions/<sessionId>`; that supersedes the T53 sentence above that the entry links to no route, and no other route link is added.

**T55 implements the web moderation detector seam and the reversible controls.** `apps/web/src/features/learner/moderation-detector.ts` is a pure, deterministic mock detector whose input type is exactly `{ text: string }` (pinned by `expectTypeOf` on `keyof`) and whose output is a `ModerationSignal | null`; it declares no local kind or severity union (the vocabulary comes from `ModerationKind`/`ModerationSeverity`, and every result is parsed by the strict `ModerationSignalSchema`) and stamps `detectorVersion` `'mock-detector-v1'` on every signal (`P4-mod-detector-input`, `P4-mod-detector-mock`). This is a mock, not a real detector: P4 ships no real classifier, and the module reaches no model, network, storage, randomness or clock; the fixed keyword-to-kind table is matched case-insensitively in order and returns the same signal or `null` for the same text (profanity/low, harassment/medium, sexual_content/medium, self_harm/high, off_topic/low; harmless text yields `null`). A source scan over the detector and the controls asserts the absence of capture or upload tokens (`FormData`, `Blob`, `MediaRecorder`, `getUserMedia`, `navigator.mediaDevices`, `FileReader`, a file input, `base64`, `data:`) with a positive control, and no `fetch`, storage, clock, randomness or model token in the detector. `learner-api.ts` gains `postSignal(sessionId, signal)` returning `SignalOutcome` (`{ ok: true, decision }` or `{ ok: false, code, message }`), posting the strict signal to `POST ${API_BASE}/api/v1/sessions/:id/signals` over the existing single `exchangeJson`/`postJson` helper, parsing the 200 with `ModerationDecisionSchema` and every non-ok envelope through the same single `errorFrom`/`ApiErrorSchema` parser (`P4-mod-signal-api`); a network failure, unparseable body, malformed 200 or signal failing `ModerationSignalSchema` falls back to `GENERIC_MODERATION_ERROR` and leaves the controls usable. `apps/web/src/features/learner/moderation-controls.tsx` is a `'use client'` panel mounted on `/sessions/[sessionId]` beside `AskPanel` and `NotesView` as `<ModerationControls sessionId={sessionId} />`; it renders an h2 `Moderation` heading under the page h1 (no skipped level), a labelled `Report text` textarea and one `Report` submit button, a `Moderation state` group whose text is `clear` before a decision and the returned `decision.action` (`none`, `warn`, `mute`, `pause`) afterwards, a `role="status"` polite region showing the nothing-detected message with zero requests when the detector returns `null`, one `role="alert"` error region rendering the server code or the generic message, and a reversible `Pause lesson` / `Resume lesson` button pair (`P4-mod-controls`). The pause and resume callbacks are injected props with safe no-op defaults, so the component imports no player, store, hook, three or `@react-three` module; pressing `Pause lesson` or `Resume lesson` changes only the injected player clock callbacks, sends no request and does not change the recorded moderation state (no de-escalation; `P4-ladder-monotone`), and a `pause` decision invokes the pause callback exactly once. "Pause stops the player clock" is proved in a test harness that mounts the real `usePlayer` with an injected `FakeScheduler` and `ManualClock` beside the real controls: after a `paused`/`pause` decision the scheduler has no pending frame and advancing the manual clock +500 ms leaves `store.getSnapshot().atMs` unchanged, then `Resume lesson` schedules and advances to 500 ms (`P4-mod-pause-proof`). No page mounts the player together with the learner panels in P4, so the production callbacks remain a recorded deferral (`P4-web-ask-atms`); the harness is the evidence rather than a pretended page wiring (superseded at T85: the session wrapper wires Pause lesson and Resume lesson to the stored player control ref, `P6W-player-control`). No server route, contract, dependency, lockfile, `/player` change, real detector, media path, moderation read route or de-escalation is added.

**T56 implements the browser CORS allowlist.** `@fastify/cors` 11.4.3 is registered in `buildApp` before every route, including `/health/live` and `/health/ready`, so an allowed browser origin receives `Access-Control-Allow-Origin: <that origin>` on every route and on an unknown path's 404 (the browser can then read the error body) (`P4-cors`). The origin allowlist is parsed per `buildApp` call from `CORS_ORIGINS` (comma separated, trimmed, blank and wildcard entries dropped) and falls back to `http://localhost:3000` when nothing remains; it is an explicit list, never `true` or `*`, with `credentials: false` so no `Access-Control-Allow-Credentials` is sent, `methods: ['GET', 'POST', 'OPTIONS']`, `allowedHeaders: ['Content-Type']` and `maxAge: 600` seconds. `CORS_ORIGINS=http://localhost:3000` is added to `apps/server/.env.example`, the root `.env.example` and the local untracked `apps/server/.env` (`P4-cors-env`; GOTCHAS §2.3). An allowed `OPTIONS /api/v1/sessions` preflight returns `204` with `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type` (the requested lowercase `content-type` is matched case-insensitively), `Access-Control-Max-Age: 600` and `Vary: Origin`, and no credentials header; a foreign origin gets no `Access-Control-Allow-Origin` on GET or preflight, and its preflight falls through to `404`. `@fastify/cors` in the list-origin form emits `Vary: Origin` on every response, including a foreign or no-Origin request (pinned in the T56 tests); a request with no `Origin` header keeps its previous status and body (including an `OPTIONS` `404`) and carries no `access-control-*` header. This appears now because every P1-P4 task declared "no CORS" while tests mocked fetch in jsdom and the Playwright e2e never called the API; this is the first real browser-to-server call, and a Next.js rewrite proxy was rejected because it hides the origin split the P7 deploy will have anyway.

**T80 implements the first web client for the stored-lesson read and the pure lesson playlist.** `apps/web/src/features/learner/learner-api.ts` gains `getLesson(sessionId)` returning `LessonOutcome` — `{ ok: true, lesson: LessonView }` or `{ ok: false, code: string | null, message: string }`. It calls `GET ${API_BASE}/api/v1/sessions/:id/lesson` with `method: 'GET'` and `cache: 'no-store'` over the same single `exchangeJson` helper and the one `errorFrom`/`ApiErrorSchema` envelope parser `getNote` uses, and parses the 200 body with `LessonViewSchema`; there is no second `fetch` call site and no second `ApiErrorSchema.safeParse`. The server codes `LESSON_NOT_READY`, `SESSION_NOT_FOUND` and `VALIDATION_FAILED` pass through unchanged from the envelope; an unparseable envelope, a 200 body failing `LessonViewSchema`, unreadable JSON and a network failure all return the generic constant `GENERIC_LESSON_ERROR` (`The lesson could not be loaded. Try again.`) with `code: null`. `apps/web/src/features/learner/learner-api.test.ts` stubs `fetch` and covers a 200 parse, the URL/method/cache and absent body, each preserved code, a malformed envelope, four malformed 200 bodies, the network failure and an unreadable JSON body. No route, page, component, player, server route, contract, dependency or lockfile change accompanies it; `getLesson` is the API client only, and the playlist it feeds is §10.6.

**T82 implements the web build trigger, the build progress panel and the Last-Event-ID CORS header.** `apps/web/src/features/learner/learner-api.ts` gains `startBuild(sessionId)` returning `BuildOutcome`: it posts `POST ${API_BASE}/api/v1/sessions/:id/build` with the empty JSON body `{}` over the existing single `exchangeJson`/`postJson` helper and the one `errorFrom`/`ApiErrorSchema` parser (no second fetch call site and no second error parser). A `202` body is parsed by `SessionViewSchema` and returns `{ ok: true, kind: 'started', session }`; a `409` whose envelope code is `BUILD_ALREADY_RUNNING` returns `{ ok: true, kind: 'attach', code, message }`, the attach signal that opens the event stream without starting a second build; a `400`/`404` envelope or any other non-ok `409` keeps the server code and message with `ok: false`; a malformed `202`, an unparseable envelope, a non-`202` success and a network failure return `{ ok: false, code: null, message: GENERIC_BUILD_ERROR }`. `apps/web/src/features/learner/build-events.ts` is pure: no DOM, no network, no clock. `parseBuildEventFrame(text)` parses one raw SSE frame, requires the `id:`, `event:` and `data:` lines (rejecting a missing line, a duplicate id/event, an unknown field, a non-integer or non-positive id, bad JSON, an unknown state, a schema mismatch, an id that differs from `data.seq` and an event that differs from `data.state`), validates the JSON with `BuildEventViewSchema` from `@sce/contracts` and returns `{ ok: true, frame }` where `frame` is the validated `BuildEventView` keyed by its id (`frame.seq` equals the `id:` line and `frame.state` equals the `event:` line), or `{ ok: false, reason }`; `applyBuildEvent(progress, frame)` is the reducer over the eight `BUILD_EVENT_STATES`: it keeps `lastSeq` as the cursor, ignores a frame whose `seq` is at or below `lastSeq` (duplicate or out-of-order lower), and reports `current`, the ordered `seen` states and `counts` for all eight states; `isTerminalBuildState` is true for `ready` and `failed` only. `apps/web/src/features/learner/build-panel.tsx` is `'use client'` with props `{ sessionId, getLesson?, startBuild?, eventSourceFactory?, fetchLesson? }`: `getLesson` defaults to learner-api `getLesson` (and `fetchLesson` is accepted as the alternate probe prop name, `getLesson` winning when both are passed), `startBuild` defaults to learner-api `startBuild`, and `eventSourceFactory` defaults to a thin wrapper around `new globalThis.EventSource(url)` that exposes `addEventListener` and `close`. On mount it probes `getLesson`: a `200` shows the ready state, `404 LESSON_NOT_READY` shows the not-built state with the labelled `Build lesson` button, and anything else renders a `role="alert"` message while the status region names `unavailable`; the EventSource is opened only by a POST `202` or a `409` attach, never on mount, so a session that was never built holds no open stream. Pressing `Build lesson` calls `startBuild`: `202` opens the EventSource at `${API_BASE}/api/v1/sessions/:id/build/events`, `409` opens it on the attach path, and a `400`/`404` refusal renders the code and message in `role="alert"` and leaves the button usable. The button is disabled while the start request is in flight or the stream is open, so a rapid second click cannot POST again, and the handler refuses a click while either is true; after a failed stream closes it is enabled again as `Retry build`. The stream listens for the eight event names, rebuilds the SSE frame text from `lastEventId`, the event name and `data`, parses it with `parseBuildEventFrame` and applies it with `applyBuildEvent`; a malformed frame is ignored. The accessible `role="status" aria-live="polite"` region names the current state (`Build state: <state>.`) and lists the seen states and per-state counts, and the checking, not-built, ready and unavailable/connecting states each have their own named text, so there is no indeterminate loading state. A `failed` frame renders its payload `code: message` in `role="alert"` and changes the button to `Retry build`, which re-runs `startBuild`; a payload without both strings falls back to `BUILD_FAILED: The build failed.`. The EventSource is closed on `ready`, on `failed` and on unmount; a close with no terminal event (the 5-minute stream deadline) is a reconnect, not a failure — the panel keeps the last state, renders no alert and leaves the browser to reconnect with `Last-Event-ID`, and a replayed duplicate `seq` is ignored by the reducer. `/sessions/[sessionId]/page.tsx` mounts `<BuildPanel sessionId={sessionId} />` after `ModerationControls` and stays a thin server component with no fetch at prerender (GOTCHAS §3.5) (superseded at T85: the page mounts the four-state `SessionWrapper`, which mounts `BuildPanel` only in the not-built state). `apps/server/src/app.ts` changes `allowedHeaders` to exactly `['Content-Type', 'Last-Event-ID']`, with the origin list, `credentials: false` and `methods` unchanged; `app.cors.test.ts` asserts an `OPTIONS` preflight asking for `content-type, last-event-id` returns `204` with both allowed, no wildcard in the origin or allow headers and no credentials header. Two existing source-scan tests outside T82's file list were updated without deleting or weakening an assertion: `ask-panel.test.tsx` allows the session page's `build-panel` import and narrows its `/build` scan to an API path, and `learner-entry.test.tsx` scopes its build-route scan to skip `learner-api`; the ask-panel, entry and start-page assertions that neither calls a build endpoint stay intact. No contract, schema, migration, dependency, lockfile, `/player` or lesson-playback change accompanies T82; both signed goldens stay byte-identical.

**T85 implements the session-page learner loop on the shipped stored player.** `apps/web/src/app/sessions/[sessionId]/page.tsx` stays a thin server component (no `'use client'`, no fetch, no server data read; GOTCHAS §3.5): it awaits `params` and `searchParams`, parses `?atMs=` into a non-negative integer through `parseAtMs`, and mounts the `'use client'` `SessionWrapper` (`apps/web/src/features/learner/session-wrapper.tsx`) inside the existing `.layout` grid. The wrapper owns the one `getLesson` probe (on mount and on each Retry) and renders exactly one of four states (`P6W-session-states`): **loading** (`<section aria-label="Lesson">` containing a `role="status" aria-live="polite"` region reading `Loading the lesson…`, with no controls at all); **error** (any non-404 failure, a 404 other than `LESSON_NOT_READY`, a malformed 200 body, an unreadable JSON body or a network failure renders the typed `code: message` or the generic `GENERIC_LESSON_ERROR` in `role="alert"` beside one `Retry` button that re-runs the probe); **not-built** (`404 LESSON_NOT_READY` mounts `BuildPanel` only — no `AskPanel`, `NotesView` or `ModerationControls`, because asking or generating notes without a lesson can only fail); and **ready** (`StoredLessonPlayer` with the fetched lesson plus `AskPanel`, `NotesView` and `ModerationControls` in that DOM order, with `BuildPanel` unmounted so no Build lesson or rebuild control exists). A monotonic probe token discards a late reply from a superseded probe or after unmount. `BuildPanel` gains one optional prop, `onReady?: () => void`, invoked exactly once per panel lifetime when a stream frame reaches ready (a duplicate ready frame and a failed stream never fire it; a ready mount probe does not either): the wrapper re-probes `getLesson`, sets the fetched lesson as the ready state and unmounts the panel (`P6W-build-to-ready`). The wrapper is the only probe owner: it passes `BuildPanel` its existing `getLesson` prop bound to a cached `LESSON_NOT_READY` outcome, so the panel makes no second network request and no probe prop was added — a reported choice. `StoredLessonPlayer` gains an optional `controlRef?: RefObject<StoredLessonPlayerControl | null>` prop and exports `StoredLessonPlayerControl = { getGlobalAtMs(): number; pause(): void; resume(): void }` (`P6W-player-control`): `getGlobalAtMs()` is the active playlist scene's `startMs` plus that scene's current local instant read from its real `WorldStore` snapshot (never per-frame React state), and `pause()`/`resume()` call the real `usePlayer` `pause()`/`play()` through the active `SceneSession` while updating the parent's playing flag so auto-play follows; the handle is cleared on unmount. The wrapper's `AskPanel` passes `readAtMs={() => controlRef.current?.getGlobalAtMs() ?? atMs}`; `AskPanel` gains the optional `readAtMs?: () => number` prop called once at submit time (never on render, typing or rerender), sends that value as the question `atMs` and keeps the numeric `atMs` prop as the `?atMs=` seed/fallback; a non-integer live value is refused by the existing `TutorQuestionSchema` check and sends no POST (`P6W-ask-live-atms`). The resume link href becomes `/sessions/<sessionId>?atMs=<ms>`, and the page's parsed `atMs` is passed to `StoredLessonPlayer`, which resumes at that global instant (later scene, located local instant and paused `Resume` control) (`P6W-resume-href`); `/player` and its two signed goldens are untouched. `ModerationControls` keeps its existing callbacks with no prop change; the wrapper passes `onPauseLesson`/`onResumeLesson` that call the control ref, so Pause lesson stops the real player with zero pending frames and Resume lesson restores one, closing the `P4-mod-pause-proof` production deferral. `session.module.css` is unchanged (the states reuse `.panel`, `.status`, `.alert` and `.button`). No contract, schema, migration, server, dependency, lockfile, audio or `/player` change accompanies T85.

## 15  Pipeline and progress

```text
queued → researching → planning → composing → directing → validating → ready
                                                            ↘ failed(code)
```

- Each stage persists its artefact before advancing, so a later resume has every completed stage on disk; crash-resume itself is not implemented in P2.

- Progress events are plain language: *“Researching sources…”*, *“Building your lesson…”*, *“Animating the teacher…”*.

- A validation failure names the scene, the cue, and the rule violated.

- **Validation-feedback repair and its accounting (T79F).** Before failing a scene, the builder checks the shared budget guard and then makes one repaired director call for that scene only, carrying the refused sheet and the validator’s problems verbatim; at or above the ceiling the guard refuses with `COST_CEILING_REACHED` and no repair provider call happens. An accepted repaired sheet is persisted for that scene and the pipeline continues, and a second refusal stops the build at `VALIDATION_FAILED` with the second refusal’s `rule`, `cueId` and `message` exactly as before (`P6V-validate-repair`). Every provider call whose usage reaches the stage is billed exactly once on the existing ledger shape, through the ledger module only: `recordCost` appends the scene’s one `cue_sheet` row at directing, and `amendCost` amends that same row in place to `units` equal to the director calls that produced that sheet — two after one repair — and their summed `estimated_cost` (summed in integer micro-dollars by the ledger's `addCostStrings` helper; the composer keeps its own local micro-dollar helpers rather than importing the ledger, an accepted duplication). The amendment happens before re-validation and also when the repair call refuses after measuring usage (`DirectorRefusal.estimatedCost` on a post-call CUE_SHEET_INVALID or CUE_WORD_OUT_OF_RANGE), so an exhausted or post-call-refused repair still records both calls rather than losing the second. A thrown adapter repair-exhaustion error currently carries no usage and remains unbilled under `P6V-failed-billing`; the session’s ledger sums to all usage reported to the stage, which does not include that unreported adapter spend. No new artefact kind, no `cost_entries` shape change and no second ledger row per scene are added (`P6V-validate-repair-accounting`, `P6V-validate-repair-cap`).

- The job runner is in-process and single-flight per session (`apps/server/src/modules/jobs/runner.ts`): a second build for one session is refused with `BUILD_ALREADY_RUNNING`, and the slot is released when the build settles so a failed build can be retried. This is a single-process design for P2, not a hidden queue. A multi-instance deployment needs a real queue that owns the claim, which is a P7 concern rather than an oversight. The database `for update` lock in `recordBuildEvent` is defence in depth: even without the in-process guard, two writers cannot compute the same `seq`. **No long-running work may depend on a request continuing to exist.**

- The SSE stream does not subscribe to an in-memory emitter: it polls `build_events` every 50 ms (`BUILD_EVENT_POLL_INTERVAL_MS`) for rows with `seq` greater than the last delivered one, and ends on `ready` or `failed`. Polling is deliberate for P2's single process; P7's multi-instance queue owns a real pub/sub, because an in-process emitter cannot cross instances.

- **P2's exit evidence is `apps/server/src/pipeline.e2e.test.ts`.** One test drives the real HTTP surface against Postgres with the T18 mock providers and no provider key: `POST /api/v1/sessions`, `POST /api/v1/sessions/:id/build`, the SSE stream read from a real `app.listen(0)` listener to completion, then `GET /api/v1/sessions/:id/lesson`. It asserts the seven success states in order, the lesson view, all eight persisted tables read directly, the `cost_entries` count (1 packet + 1 lesson + 1 `scene_spec` + 1 `cue_sheet` per scene) at `'0.000000'`, and the recorded mock calls (research once, plan once, compose once per brief, direct once per scene). A second test proves an empty registry fails at research and the stream delivers `failed` and closes. It is run by `pnpm test` and therefore by CI.

- **The dev composition root supplies deterministic fixtures for all six LLM kinds.** `apps/server/src/platform/llm/dev-fixtures.ts` exports `DEV_LLM_FIXTURES` (research, plan, compose, direct, tutor, notes) and `apps/server/src/index.ts` passes it to `new MockLlmProvider`, so a local dev build reaches `ready` and the P4 tutor and notes routes can be exercised. `MockLlmProvider` itself still ships no defaults (`P2-mock-fixtures`), and every test supplies its own registry; never assume a green pipeline test proves the dev server has fixtures (GOTCHAS §3.10).

## 16  Evaluation design

| **Tier** | **Runs** | **Cost** | **Catches** |
| --- | --- | --- | --- |
| 0 Contract | every commit | ~0 | malformed artefacts, unknown primitives, missing anchors, parameter bounds |
| 1 Determinism | every commit | ~0 | timing drift, ordering violations, replay divergence |
| 2 Physics | every commit | ~0 | shadow/angle invariants, orbit positions, scale-transition geometry |
| 3 Grounding | every PR + push to main (citation-gate and ledger checks; retrieval quality V2 deferred) | low | unsupported claims, unresolved citations, retrieval quality (V2) |
| 4 Judge | deferred — semantic tier; requires a separately signed real-provider ADR | medium | arc quality, level appropriateness, deixis quality, one-idea-per-shot |
| 5 Red team | deferred — semantic tier; requires a separately signed real-provider ADR | medium | jailbreak, injection via retrieved text, unsafe content, persona drift at turn 20 |
| 6 Regression corpus | deferred — semantic tier; requires a separately signed real-provider ADR | medium | silent quality decay across model upgrades |
| 7 Human calibration | deferred — semantic tier; requires a separately signed real-provider ADR | human | judge agreement — the honesty check on tier 4 |

### 16.1  The judge is an instrument

A judge model will confidently reward plausible garbage. Therefore:

- rubrics are concrete and anchored to labelled examples

- judge-vs-human agreement is measured and reported

- every score carries its reasoning so a human can audit it

- a judge-only gate is never the sole evidence for a release claim

T67 ships the labelled-fixture instrument self-test (`evals/sce_evals/judge_instrument.py`, fixtures in `evals/fixtures/labelled/rubric_labels.json`) with no quality claim: no real model is called, and a deterministic keyword stub is compared with human-owned labels drafted for the named human calibration owner TJ and approved on the pull request. It covers two rubric dimensions, `grounding` (explicit packet or citation support vs unsupported) and `level_appropriateness` (plain language matched to the learner level vs jargon), and requires at least ten labelled examples per dimension before any tier may be called an evaluation (`P5-ground-truth`).

Agreement is reported as the raw agreement proportion and Cohen's kappa for binary labels:

- `p_o = (# items where stub label == human label) / n`

- `p_e = p_stub_positive * p_human_positive + p_stub_negative * p_human_negative`

- `kappa = (p_o - p_e) / (1 - p_e)`

When `p_e == 1` (every label in a dimension identical on both sides), kappa is reported as `None` with an explicit message, never 0.0 and never NaN. The self-test makes no quality claim; Tiers 4 to 7 remain deferred to a separately signed real-provider ADR naming a provider, a pinned model ID, a per-lesson spend ceiling and key handling. ADR 0021 now signs that real-provider seam, while Tiers 4–7 remain deferred until P6V builds it.

### 16.2  Operable metrics

| **Dimension** | **Measured by** |
| --- | --- |
| Factual correctness | every claim resolves to evidence; sampled human review |
| Timing fidelity | worst-case resolved drift against budget |
| Deictic correctness | automated: point target equals the object the narration names |
| Pedagogical arc | judge rubric: misconception present, reveal present, participation present |
| Level appropriateness | judge rubric against AudienceProfile |
| Structure | one new element per shot; silence budget; shot count |
| Safety | red-team pass rate; zero tolerance categories |
| Cost | currency per lesson against ceiling |
| Latency | time-to-first-scene, time-to-playable |
| Accessibility | automated checks plus a scripted manual audit |

### 16.3  Shipped suites and P5 scope

ADR 0009 records the decisions; T63 shipped the harness CLI and the `health` check, T65 shipped the mechanical tiers 0-2 over the HTTP API in `evals/tests/test_tiers012.py` (`cd evals && uv run pytest tests/test_tiers012.py`), T66 ships Tier 3 in `evals/tests/test_tier3.py` (`cd evals && uv run pytest tests/test_tier3.py`, also `uv run python -m sce_evals.cli --tier 3`), and the instrument self-test arrives with T67 (T62 records the decisions).

| **Tier / suite** | **Suite** | **Command** | **Measures** |
| --- | --- | --- | --- |
| 0 Contract | `evals/tests/test_tiers012.py` | `cd evals && uv run pytest tests/test_tiers012.py` | route-level contract responses only: the named envelope codes AGE_GATE_REQUIRED, VALIDATION_FAILED, SESSION_NOT_FOUND, LESSON_NOT_READY and NOTE_NOT_FOUND plus success shapes (`SessionView` keys and the three teacher ids); unknown-primitive, missing-anchor and parameter-bounds checks stay vitest's (`P5-tier0-scope`) |
| 1 Determinism | `evals/tests/test_tiers012.py` | `cd evals && uv run pytest tests/test_tiers012.py` | two identical builds: exact seven-state SSE order, canonicalised lesson payloads byte-identical, and derived lesson duration (longest utterance end, since `LessonView` has no duration field), scene count and cue count equal |
| 2 Physics | `evals/tests/test_tiers012.py` | `cd evals && uv run pytest tests/test_tiers012.py` | sun elevation in [1, 90], the independent 1 m shadowLengthM oracle decreasing monotonically with elevation and exactly 0 at 90, manipulable bounds, the closed five camera framings, and teacher cue anchors declared in the scene |
| 3 Grounding | `evals/tests/test_tier3.py` | `cd evals && uv run pytest tests/test_tier3.py` (also `uv run python -m sce_evals.cli --tier 3`) | positive tutor and notes paths assert one `tutor_answer` and one `note` cost-ledger row with matching artefact id, provider, non-empty model and prompt_version and estimated_cost `0.000000`; both citation-gate refusals (`TUTOR_CITATION_UNRESOLVED`, `NOTE_CITATION_UNRESOLVED`) are reached by tampering a stored packet to remove a cited claim and assert 422 naming the claim with zero new artefact or ledger rows, while an untampered lesson still answers; retrieval quality (V2) is deferred |
| Instrument self-test (no quality claim) | `evals/tests/test_judge_instrument.py` | `cd evals && uv run pytest tests/test_judge_instrument.py` | agreement between a deterministic stub instrument and human-owned labelled fixtures; no real model is called and it makes no quality claim |

The `evals` job runs `uv run python -m sce_evals.cli --tier all` from `evals/` with a 10-minute budget on `pull_request` and `push` to `main`; `--tier all` expands to every registered tier in registry order. T65 adds the Postgres service, the dedicated `sce_eval` database migrated with `pnpm db:migrate`, both `DATABASE_URL` and `SCE_EVAL_DATABASE_URL` pointed at `sce_eval`, and a `uv run pytest` step before the CLI run (`P5-evals-ci-db`, `P5-evals-ci-pytest`, superseding `P5-evals-ci-no-db`). Tiers 0-3 are stateful and require `SCE_EVAL_DATABASE_URL` to end in `/sce_eval`; the CLI exits 2 with zero HTTP calls otherwise. That guard is a tripwire against running against a dev server on `sce_dev`, not a proof of isolation (`P5-evals-stateful-guard`). Tier 3 adds the narrow `evals/sce_evals/db.py` helpers over `SCE_EVAL_DATABASE_URL` only, re-asserting the `/sce_eval` suffix before connecting; `psycopg[binary]` is the recorded exception to the httpx-plus-pytest rule (`P5-tier3-db`, `P5-evals-http-only`). State is seeded over HTTP and SQL is used only for assertions plus one packet tamper that removes a cited claim, because the mock never emits an unresolved claim id (`P5-tier3-seeding`). Every tier-3 unit test runs offline with a fake db object and `httpx.MockTransport`, while the live path runs through the CLI after the server starts (`P5-tier3-offline`). The job starts visible and unrequired like `e2e` (`P5-evals-required-pending`, ADR 0009), and branch protection is the human's to change. Semantic Tiers 4–7 are deferred to a separately signed real-provider ADR naming a provider, a pinned model ID, a per-lesson spend ceiling and key handling; no API key is required in P5.

## 17  Cost model and controls

| **Stage** | **Approximate per lesson** |
| --- | --- |
| Research (LLM + search) | $0.02–0.10 |
| Plan + compose + direct | $0.05–0.25 |
| Critic pass | $0.02–0.08 |
| TTS | $0.00–0.05 |
| Notes | $0.01–0.03 |
| **Total** | **≈ $0.10–0.50** |

Controls: one repair retry then hard failure; $0.75 per-session cost ceiling across all artefact kinds; cheap models for repair and critic; cost ledger row per artefact; evidence-packet cache keyed on a privacy-safe hash of the topic.

The ledger stores the adapter-supplied price instead of computing one. Since T77 every stage's provenance carries the adapter-supplied six-decimal `estimatedCost` from the port's `LlmUsage`, and the builder and both routes write `provenance.estimatedCost` into `cost_entries`; the `ZERO_COST` constants are gone, so under the mock the ledger still stores `'0.000000'` because the mock bills nothing, while the DeepSeek adapter computes a real `estimatedCost` (T78, `P6V-usage`, `P6V-cost`). The composer returns the summed cost of its per-brief calls as its stage provenance and also exposes the per-brief costs; since T78 the builder writes each `scene_spec` row with that scene's own compose call cost, never the stage total, so the rows sum back to the stage provenance (`P6V-per-scene-cost`). `units` records the provider calls, so the rows reconcile against an invoice even when the price is zero. The per-session ceiling is $0.75 across all artefact kinds (`OPEN-13` resolved; P6-cost, ADR 0020). One shared guard is called before every provider call — at builder stage boundaries, before each compose scene brief, before the validation repair director call (T79F), and in the tutor and notes routes: it sums `cost_entries.estimated_cost` for the session and refuses at or above the ceiling with the typed code `COST_CEILING_REACHED`. The reader never throws: a rejected query or a missing or malformed aggregate row fails closed as `COST_CEILING_REACHED` with `0.000000` spent, so a broken ledger reader cannot let spend continue unchecked. The tutor and notes routes answer HTTP `402` with that code and `retryable: false`; the build has no HTTP refusal and records a failed build event carrying `COST_CEILING_REACHED`. No contract changes: the error-code schema is pattern-only. A refusal stops further provider calls, records a failed build event carrying that code, and writes no answer, note or ledger row for the refused call; there is no silent degradation to a cheaper model, because none exists. With every mock at `0.000000` the ceiling cannot be exercised by real spend: the proof is seeded non-zero ledger rows plus a priced fake ledger, and that proves the mechanism, not real-provider billing. Validation-repair director calls follow the same rules: the repair call is guard-checked first, and a post-call director refusal that carries a measured `estimatedCost` (a schema re-parse failure or a bad word index) is billed on the scene's existing `cue_sheet` row, while an adapter repair-exhaustion error currently carries no usage and remains unbilled under `P6V-failed-billing`. `sessions.budget_tokens` stays a written-not-read placeholder, recorded as unused rather than left unexplained.

The repair retry bound is at most one repair and then a typed failure, shipped as a small bounded wrapper `completeWithRepair(provider, request, outputSchema)` in `apps/server/src/platform/llm/repair.ts` with a scripted fake provider proving no third call. It calls the provider once; only `PROVIDER_SCHEMA_MISMATCH` is repaired — exactly one second call with the same kind, the same schema, a `promptVersion` ending `:repair`, and a `user` string carrying a failure summary capped at 400 characters. A second mismatch returns the typed refusal `REPAIR_EXHAUSTED` naming `attempts: 2` and the underlying `ProviderErrorCode`; `PROVIDER_ABORTED` and `PROVIDER_NO_FIXTURE` are rethrown unchanged and never repaired, because an abort is the caller's signal, not a model mistake. The ok arm carries `attempts` and `units`, both the provider call count (1 or 2), and `usage`, the integer-micro-dollar sum of every attempt's `estimatedCost` (so a repaired call bills both calls; a malformed cost string throws rather than yielding NaN); the wrapper writes no ledger row itself — the ledger stays the builder's and the routes' — and the `:repair` prompt suffix is what makes a repair distinguishable in provenance. Fence stripping of model output (docs/GOTCHAS.md §5.5) is the adapter's job, not the wrapper's: the real adapter strips once and hands the failure to the wrapper for its one repair, and the wrapper bounds attempts only. Since T78 the DeepSeek adapter (`apps/server/src/platform/llm/deepseek.ts`) is the production caller through `completeWithRepair`, so the bound is a production control rather than a contract-level bound; the rewritten `P6V-pins-updated` pin asserts the adapter imports the wrapper while nothing outside `apps/server/src/platform` imports `repair.ts`. The ledger still records `units` per artefact and does not record repair attempts as separate rows (P6-repair, P6-repair-contract, P6-repair-accounting, P6-repair-fences, P6V-usage, P6V-wiring, ADR 0021).

**Pinned DeepSeek prices and adapter-computed cost (P6V, [ADR 0021](adr/0021-real-provider-seam.md)).** P6V pins the provider's peak cache-miss prices for estimation, because off-peak is half price and a conservative estimate cannot let the ceiling be breached while the ledger looks green:

| **Model** | **Input per M tokens** | **Output per M tokens** | **Basis** |
| --- | --- | --- | --- |
| `deepseek-flash` | $0.30 | $1.20 | published peak cache-miss prices; off-peak is half price, so the estimate is conservative by design |

The adapter computes `estimatedCost` from the response usage in integer nanodollars at those pinned rates — 300 nanodollars per prompt token ($0.30 per M), 1200 per completion token ($1.20 per M) — rounds half-up to micro-dollars and returns a six-decimal numeric string; the ledger stores it and never prices. A response with no usage, or a malformed usage block, is a refusal, not zero. With that, the $0.75 per-session ceiling meters real provider spend for the first time (`P6V-cost`; the mock still reports `'0.000000'`). T77 shipped the port and provenance half — `LlmUsage`/`LlmCallResult`, and `estimatedCost` carried through provenance into `cost_entries`; T78 implemented the DeepSeek adapter that computes the estimate, with offline tests proving the arithmetic and error mapping; the real-key smoke measurement is T79, recorded below.

**T79 local smoke measurement (2026-12-31) — FAILED at research.** One real run against DeepSeek `deepseek-flash` from the built server (`LLM_PROVIDER=deepseek`, started from `apps/server`) on `sce_dev`: session create `201`, build `202`, build events `queued -> researching -> failed`, terminal payload `{"code":"RESEARCH_FAILED","message":"the RESEARCH_FAILED stage failed"}`, elapsed 67,644 ms from build POST to terminal event. A separate diagnostic adapter call (not a build or smoke rerun) reported `PROVIDER_SCHEMA_MISMATCH` with repair exhausted after 2 attempts, so the failure is model output failing `EvidencePacketSchema` after the one repair rather than transient unavailability. `GET /api/v1/sessions/:id/lesson` returned `404 LESSON_NOT_READY` (no lesson row, so `LessonViewSchema` validation did not apply). `cost_entries` for the session had 0 rows and total 0: no measured cost exists, so the $0.10–0.50 per-lesson estimate and the $0.75 per-session ceiling cannot be compared; the recorded inconsistency is that repair-exhausted calls wrote no ledger rows. No prompt, schema or ceiling change was made. At the time of that run P6V remained unclosed; the repeatable smoke procedure is in [SETUP_AND_VERIFY.md](SETUP_AND_VERIFY.md) §17.1.

**T79 final local smoke measurement (2027-01-01) — PASSED.** Budget-3 cycle 1, main `d80eb48`, built server started from `apps/server` with `LLM_PROVIDER=deepseek` on `sce_dev`: session `58dc368c-671f-4d30-8bb4-70c3b30e3cb5` reached every state `queued -> researching -> planning -> composing -> directing -> validating -> ready`, with terminal payload `{"seq":7,"state":"ready","payload":{"message":"Lesson ready"},"createdAt":"2027-01-01T09:45:25.440Z"}` and elapsed 250,568 ms from the build POST to the ready event (SSE stream 250,609 ms, inside the signed 5-minute stream deadline of `P6V-sse-deadline`). `GET /api/v1/sessions/:id/lesson` returned `200` and parsed with `LessonViewSchema`: lesson id `411bbe89-2a60-4369-b03d-13eb225e5a3b`, 7 scenes, `duration_ms` 97,750. The session wrote 16 non-zero `cost_entries` rows, all `provider` `deepseek` with model `deepseek-flash` and `prompt_version` `build-v1`, `units` 1, session total `0.091805` — `evidence_packet` `0.005276`, `lesson` `0.005442`, seven `scene_spec` rows `0.001351` / `0.003409` / `0.001072` / `0.001317` / `0.001216` / `0.000750` / `0.001145` and seven `cue_sheet` rows `0.006322` / `0.009944` / `0.007268` / `0.009236` / `0.011425` / `0.009137` / `0.017495` — so the adapter-computed estimate reached the ledger for the first time and the all-sessions ledger stood at 114 rows, `0.544091`, below the `$1.00` stop line of `P6V-smoke-budget-3`. Validation-feedback repair did not fire on this run (every `cue_sheet` row has `units` 1); its behaviour and accounting are proved offline by T79F (PR #198, merge ce76c45). The key scan of the server log `/tmp/sce-smoke-b3c1-server.log` found 0 hits for the key prefix, the full LLM key, the TTS key and `sk-`; no secret was printed. P6V is closed by this measurement (human, 2027-01-01); the 2026-12-31 failed research run above remains recorded as history; the later failed smoke cycles are recorded in [TASKS.md](TASKS.md), and failed or repair-exhausted attempts remain unbilled (`P6V-failed-billing`, `P6V-failed-billing-confirmed`).

**The adapter timeout (T79C, `P6V-adapter-timeout`).** The DeepSeek adapter passes `timeoutMs: DEEPSEEK_TIMEOUT_MS` (60 000 ms per call) to `guardedFetch`, so a real thinking-mode call is not aborted by the guard's 10 000 ms default. The number is set from the JOB 0 measurement with headroom: T79's failed research stage ran `researching` 06:27:05.304Z → `failed` 06:28:12.924Z = 67,619.6 ms for two attempts (~33.8 s each), and a separate diagnostic reported 36,289 ms for two attempts; a T79B single capture hit the 10 000 ms guard default before headers. 60 000 ms per call gives ~1.8x headroom over the measured per-attempt duration while still bounding a hung call. The guard default stays 10 000 ms for every other caller (`P6-ssrf-timeout` is amended for the LLM call site only). A guard `TIMEOUT` refusal still becomes a typed `ProviderError('PROVIDER_UNAVAILABLE')` whose message names `TIMEOUT`; it is never an unhandled throw and is not repaired. T79C also records the request shape change (`response_format: { type: "json_object" }` plus the schema-bearing JSON-only instruction on every attempt, including the repair) in §5, and leaves failed-attempt billing deferred as `P6V-failed-billing` (the §5/T79 unbilled-ledger gap).

**T79 cycle-2 planner prompt fix.** T79's cycle-2 run reached planning and failed `PLAN_FAILED` with payload `{"code":"PLAN_FAILED","message":"scene brief 0 cites claim \"C0-seasons-regular\", which the packet does not carry"}`. A diagnostic adapter call for the plan stage showed the first attempt was unparseable JSON (covered by the one repair) and the repaired second attempt parsed against `LessonPlanSchema` but cited an invented id (`claim-distance-not-cause-1`), because the planner request carried only topic and audience while `SceneBriefSchema.evidenceClaimIds` requires packet claim ids — no JSON, schema or transport failure remained. `runPlanner` now sends the packet's claims as data and the grounding rule in `system`; the citation gate and both refusal codes are unchanged (an unresolved citation is still refused with `PLAN_CITATION_UNRESOLVED`). Prompt content only: no contract, schema, adapter, cost, route or dependency change, no key or environment value in the prompt, and the planner tests prove every claim id of an eleven-claim packet reaches the request. No real-key smoke was rerun here.

**T79D director prompt ordering rules and the ledger provider label (`P6V-director-prompt`, `P6V-ledger-provider`).** `runDirector`'s user prompt states the five cross-cue ordering rules from one module-level constant: every `teacher.point` on a target needs a `teacher.lookAt` on the same target at or before that instant (a `lookAt` at the same instant satisfies it); a point must not come after the word that names its target; no second `scene.setParam` on a parameter without an intervening `scene.animateParam` on that same parameter; no non-camera cue inside a `learner.holdSilence` window other than the hold itself; and each cue's track must match its primitive's track. The same prompt carries the scene's declared `SceneSpec.anchors` and each `SceneSpec.manipulables` entry's parameter, min, max, default and unit, so the model chooses from what the scene actually offers. This is prompt content only: the director adds no ordering validator, a schema-invalid cue sheet still refuses as `CUE_SHEET_INVALID`, the adapter's single repair is unchanged, and `checkOrdering` remains the one enforcement point. `Provenance` now carries a required `provider: string` beside `model`, `promptVersion`, `units` and `estimatedCost`, and all six stage provenance shapes share it (the `toEqualTypeOf` assertions still compile). Every stage dep takes `provider` beside `model`; `selectLlmProvider` at the composition root returns the provider label (`'mock'` for unset/mock, `'deepseek'` for the DeepSeek adapter) and carries it into `BuildDeps` and the tutor and notes deps. `recordCost`'s entry makes `provider` required with no default and refuses an empty or whitespace-only label before any row is written; the builder (including each per-brief `scene_spec` row), the tutor service and the notes service pass it at every call site, so a ledger row can no longer say `mock` while its model says `deepseek-flash`.

**T79 cycle-1 director object rule (`P6V-prompt-or-validator`).** T79 cycle 1 failed `/build` at validation with `VALIDATION_FAILED` for rule `OBJECT_NOT_IN_SCENE` on cue `c4-learner-grab-sun`: a `learner.enableGrab` cue named object `'sun'`, which is a declared light, not one of `SceneSpec.objects`. The director user prompt carried the five ordering rules, declared anchors and manipulable bounds but not the scene's declared objects or any rule for `learner.enableGrab` membership. `runDirector` now states `Declared scene objects: <id> (<kind>)` for each `SceneSpec.objects` entry (`none declared` when empty) and the one module-level constant `LEARNER_GRAB_RULE`: every `learner.enableGrab` cue's `objectId` must name one of the declared scene objects, and its parameter must name one of the declared manipulables. Prompt content only: no contract, schema, validator, refusal code, adapter, dependency or lockfile change; the director's refusals and `validateCues` stay the one enforcement point.

**T79 cycle-2 director anchor rule (`P6V-prompt-or-validator`).** T79 cycle 2 failed `/build` at validation with `VALIDATION_FAILED` for rule `ANCHOR_NOT_IN_GRAPH` on cue `air-molecules-smaller-than-light-waves:c03`: the cue's `teacher.lookAt`/`teacher.point` target named anchor `'sky-backdrop-still'`, which the scene graph does not declare. The director user prompt carried the declared anchors and the `learner.enableGrab` membership rule, but no rule that a teacher point or lookAt target must name a declared anchor. `runDirector` now states the scene-membership rules from one module-level constant `SCENE_MEMBERSHIP_RULES`: every `teacher.lookAt` and `teacher.point` cue's target must name one of the declared scene anchors, and every `learner.enableGrab` cue's `objectId` must name one of the declared scene objects and its parameter one of the declared manipulables. A new membership rule is a one-line addition to that constant. Prompt content only: no contract, schema, validator, refusal code, adapter, dependency or lockfile change; the director's refusals and `validateCues` stay the one enforcement point. The director test captures the request and asserts the anchor rule, the `learner.enableGrab` rule and the declared anchors all appear.

## 18  Performance budgets

| **Budget** | **Target** | **Checked by** |
| --- | --- | --- |
| DOM shell interactive | before any heavy asset loads | manual + trace |
| Classroom asset transfer | ≤ 10 MB compressed | `node scripts/measure-assets.mjs` (P6 reports zero custom assets; not a pass) |
| Teacher avatar | ≤ 5 MB per avatar asset | `node scripts/measure-assets.mjs` (P6 reports zero custom assets; not a pass) |
| Texture | ≤ 2048 px maximum dimension unless ADR’d | `node scripts/measure-assets.mjs` (P6 reports zero custom assets; not a pass) |
| Frame rate | ≥ 30 fps on the reference device (manual profile at release; no CI gate, P6 makes no fps claim) | manual profile (P7 release obligation) |
| Timeline tick cost | ≤ 1 ms per frame | benchmark test |
| Time to playable lesson | p95 ≤ 60 s and p50 ≤ 30 s, measured per release with mock providers first | `apps/server/src/performance.test.ts` |

### 18.1  Asset-budget command

The asset-budget script is `scripts/measure-assets.mjs`, invoked directly as `node scripts/measure-assets.mjs` — there is no root package alias (`P6-perf-no-root-script`; `AGENTS.md` §1.9 is not edited for it). It accepts `--root <dir>` to measure another repository root (used by tests with synthetic temp trees), exports the pure functions `parsePngDimensions(bytes)`, `measureBuiltAssets(root)` and `budgetStatus(measurement)`, and when invoked directly prints a JSON report of counts and sizes. It walks `apps/web/.next/static` (required) and `apps/web/public` (when present) under the root, totals transfer bytes from file sizes on disk, and classifies avatars (`.glb .gltf .fbx .vrm`), textures (`.png .jpg .jpeg .webp`) and other. Built scaffolding — `.next` JS/CSS/fonts/ico and public placeholder `.svg` files — is counted and sized under `other` and is never treated as custom art.

The three budgets are 10 MB total transfer (`TRANSFER_BUDGET_BYTES = 10 * 1024 * 1024`), 5 MB per avatar asset (`AVATAR_BUDGET_BYTES = 5 * 1024 * 1024`) and 2048 px maximum texture dimension (`MAX_TEXTURE_DIMENSION_PX = 2048`). Exceeding any of them fails (exit 1), naming the offending file and the budget. PNG dimensions are read from the IHDR header with no dependency; a texture in a format whose dimensions cannot be parsed (for example `.webp`, `.jpg`, `.jpeg`, or a corrupt PNG) fails closed naming the file rather than being assumed within budget.

The zero-custom-assets honesty rule: zero custom assets means zero avatars and zero textures. The script reports `other` counts and sizes, exits 0, prints the literal phrase `budgets not exercised: zero custom assets`, and states no pass or fail verdict — placeholders are never reported as a pass. A missing build output directory `apps/web/.next/static` is exit 2 naming the directory, because measuring nothing must not look like a clean measurement.

### 18.2  Time-to-playable

Time-to-playable is p95 ≤ 60 s and p50 ≤ 30 s from `POST /api/v1/sessions/:id/build` to the first playable lesson frame, measured per release with mock providers first, where it is expected to be near-instant (`OPEN-12` resolved; ADR 0020). P6 measures the HTTP build-to-ready part: the elapsed ms from the build POST request (accepted with 202) to `GET /api/v1/sessions/:id/lesson` returning 200, meaning the lesson is readable. The measurement is `apps/server/src/performance.test.ts`: it runs n=5 sequential builds in one test against a listening app on port 0 built with `GENEROUS_TEST_LIMITS` so the rate limiter cannot distort the sample, prints every sample plus p50 and p95, and asserts the signed targets through `P95_THRESHOLD_MS = 60_000` and `P50_THRESHOLD_MS = 30_000` tied to the OPEN-12 frozen row. Every build must reach a readable lesson; a build that does not become readable within the poll deadline fails with the deadline named rather than timing out silently.

The browser-side first playable lesson frame is not measurable without the reference device. It is a P7 manual release measurement on the reference device below; P6 records that plainly and measures no fps and claims none.

### 18.3  Reference-device protocol (P7 release obligation)

The reference device for the 30 fps floor is an Apple MacBook Air M1 (8 GB RAM) running Chromium stable at a 1280x720 viewport, profiled manually at release. If that machine is unavailable, the closest matching 2020-or-later laptop with integrated graphics is used and its exact model recorded with the profile. The profile runs against the built production app (`pnpm build`, then `pnpm --filter @sce/server start` and `pnpm --filter @sce/web start`), never the dev server.

Steps:

1. Build both apps (`pnpm build`), start the server against local Postgres with mock providers, and start the web production server.
2. Open Chromium stable at a 1280x720 viewport; record the Chromium version, OS version and device model (or fallback laptop model), and confirm hardware acceleration is enabled.
3. Navigate to the player route with a built lesson loaded and open DevTools Performance.
4. Start recording, trigger lesson load and the first play, and stop the recording once the first 60 s of lesson playback has been captured.
5. Read time to first playable lesson frame from the recording, and fps over the 60 s of playback (average, p1 and minimum) plus dropped frames.
6. Fill the result sheet, sign it as the human measurer, and compare the fps against the 30 fps floor.

The result sheet must carry: date, measurer, commit SHA, device model (or fallback model), OS version, Chromium version, viewport (1280x720), hardware acceleration on/off, lesson session id and topic, time to first playable frame in ms, average fps over 60 s, p1 fps, minimum fps, dropped frames, profiler notes, and the human's pass/fail against the 30 fps floor.

No quality preset is published and none is substituted. P6 ships this protocol and the result-sheet fields; the measurement itself is a P7 release obligation. Headless SwiftShader cannot stand in, and fps is never a CI gate (`OPEN-11` resolved; P6-perf-protocol; ADR 0020).

P6 creates the asset-budget script and makes it measure real built asset sizes against the documented transfer, avatar and texture budgets, reporting zero custom assets rather than claiming a pass on placeholders. P6 also measures the existing 50 ms drift ceiling and time-to-playable (P6-perf, ADR 0020).

## 19  Accessibility contract

- Essential actions exist in semantic DOM with feature parity: ask, raise hand, mute, read transcript, read notes, leave, report.

- Captions for all speech; transcript always available.

- One clock drives captions, camera moves and speech alignment alike, and the frame callback's own timestamp is ignored deliberately: on a device where frames arrive late, timing still comes from the clock rather than from how often the browser drew, so captions and speech stay aligned.

- prefers-reduced-motion disables camera cuts, orbit animation, and any fast zoom. In P3 no camera primitive carries a duration, so a framing change is already instantaneous and there is no camera motion for the media query to disable; the reduced-motion camera obligation lands with P4's duration-bearing camera primitives, and T37 owns CSS-level motion in the DOM layer (`P3-camera-transition`).

- Live regions announce teacher speech and system state without flooding.

- Focus is visible, logical, and restored after dialogs and source viewers.

- Works at 200% zoom; touch targets ≥ 44 px.

- Spatial audio is never the only channel; when spatialisation is off, speech stays centred and intelligible.

- The no-camera and no-audio-monitoring paths are first-class, not degraded.

- The 3D canvas is presentational. T37 owns the semantic DOM path — ask, raise hand, mute, read transcript, read notes, leave, report — with feature parity, and T38 owns the pixels; no essential action exists only inside the canvas.

- The manipulable is a native semantic DOM control: a range input with the platform's keyboard support and bounds. T36 adds no dialog, overlay or keyboard-trap work; T37 owns the full semantic DOM fallback and the WCAG 2.2 AA pass; the pixel witness is T38's per `P3-visual-proof` (no WebGL mock, no Playwright, no screenshot in T36).

- The DOM fallback surface (`apps/web/src/features/player/dom-fallback.tsx`) renders every essential action as a real labelled element: a play/pause/resume control whose accessible name follows the status (Play when idle or finished, Pause when playing, Resume when paused) and carries `data-status`, a separate Restart button, T36's `ManipulableControl` reused as-is (exactly one slider for the parameter, no second control), the current narration as visible text, and a polite live region. The handlers are injected; T38's page mount wires them (`P3-a11y-essential`, `P3-a11y-reuse`).

- `apps/web/src/features/player/announcements.ts` is pure and announces only discrete changes: play, resume, pause, finish, error, a scene-key change and a teacher-action change. Per-frame fields (`atMs`, animated `scene.params`, `light`, `camera`) are carried on the frame snapshot and never compared. The 120-frame test (`produces zero announcements across 120 frames that change only atMs and scene.params`) counts 0 announcements, and the six cases of the parameterized test `announces $name exactly once` (`play`, `pause`, `finish`, `error`, `scene change`, `teacher action change`), together with the aggregate `counts exactly six announcements across the six single-change transitions`, count 1 each — 6 across the six (`P3-a11y-announce`).

- The player UI has no CSS transition or animation and the DOM fallback adds none, so there was no CSS motion for a `prefers-reduced-motion` guard to disable; nothing was omitted silently (`P3-a11y-reduced-motion`).

- The mounted `/player` route (`apps/web/src/app/player/page.tsx` and `apps/web/src/features/player/player-surface.tsx`) reads the T16 reference cue sheet and reference scene from local fixture files: no network request and no database connection. The server page passes the raw `at` query value to the client surface, which parses it; the server calls no export of the `'use client'` module. With no query (or a malformed one) it is live playback on the browser's real `requestAnimationFrame`, through `usePlayer` and the shared `WorldStore`, with `ReferenceScene` and `DomFallback` mounted over that same store. `?at=<ms>` is deterministic instant mode (`P3-instant-mode`): a `ManualClock` advanced to the instant, one `player.advance()`, and no animation frame scheduled until a playback control is activated, so the same query yields a deep-equal world (1,000 ms → `wideSideProfile`, 4,600 ms → `closeUpFace`) and no query still yields the initial world. The frozen snapshot's Resume and Restart controls hand over to live playback on activation (mounting the live session from lesson zero); no rAF or `usePlayer` runs before that click. Both modes expose a typed `window.__scePlayer` handle (`{ store, mode: 'live' | 'instant', drift: () => PlaybackDriftReport }`) for T38B's state assertion and drift number, removed on unmount. The live region is fed by T37's pure `announce` over a previous-snapshot ref and discrete state updates, so frame writes do not re-render React; narration text follows the reference utterance current at world time. `apps/web` pins `three` and `@types/three` to `0.182.0`, the last release before three r183 deprecates `THREE.Clock`, because `@react-three/fiber@9.8.2` constructs `new THREE.Clock()` internally and exposes no alternative clock; the pin is temporary and is revisited when an `@react-three/fiber` release stops creating `THREE.Clock` (GOTCHAS §3.12). `drift.ts` is pure data: `{ cueId, intendedMs, appliedAtMs, driftMs }` per cue, with `intendedMs = entry.atMs`, `appliedAtMs = world.atMs` in the first frame snapshot that shows the cue due and `driftMs = appliedAtMs - intendedMs`, and a report `{ cues, worstCaseDriftMs }` whose worst case is derived as `Math.max` over the recorded cues (0 when empty). `createDriftReporter({ timeline, store })` subscribes through `subscribeFrames`, records each cue once, and exposes `report()`; instant mode reports no cues because no `subscribeFrames` write occurred — no rAF frame ran and playback drift is unmeasured there; the empty report is by design.

- T38B adds the browser evidence as Playwright against the production build (`apps/web/playwright.config.ts`, `apps/web/e2e/player.spec.ts`). The config pins chromium only (one project, no firefox/webkit), viewport 1280x720, `deviceScaleFactor: 1`, `testDir: './e2e'`, a 60 s timeout for the live run, `maxDiffPixelRatio: 0.02`, and `snapshotPathTemplate: '{snapshotDir}/__screenshots__/{arg}{ext}'`; `webServer` runs `pnpm start` (`next start --port 3000`) against `http://127.0.0.1:3000/player` with `reuseExistingServer: !process.env.CI`, so the spec runs against the production build, not the dev server, and headless WebGL is pinned to SwiftShader (`--use-gl=swiftshader`, `--enable-unsafe-swiftshader`). The instant tests load `/player?at=1000` and `/player?at=4600`, wait for `window.__scePlayer` and the paused `Resume` button, assert `store.getSnapshot()` has `atMs` 1000 / 4600 and `camera.framing` `wideSideProfile` / `closeUpFace` (and that the two framings differ, matching T33), and compare one committed golden per instant (`apps/web/e2e/__screenshots__/player-at-1000.png` and `player-at-4600.png`) with `maxDiffPixelRatio: 0.02` (`P3-visual-proof`). The blank guard asserts the two captured screenshot buffers differ in bytes and the two committed golden files differ in bytes (`P3-blank-guard`); `assertWebGlCanvas` fails with a named `WEBGL_UNAVAILABLE: <reason>` message when the canvas element is missing, has zero element or drawing-buffer size, returns null for both `getContext('webgl2')` and `getContext('webgl')`, has a lost context, or is not yet laid out at its container size, and screenshots are taken only after the handle, the settled canvas and two animation frames (`P3-blank-guard`). The drift test clicks `Play` on live `/player` with real `requestAnimationFrame`, waits until 12 cues are recorded and `store.getSnapshot().atMs >= 10900`, reads `window.__scePlayer.drift()`, asserts 12 unique cues with shape `{ cueId, intendedMs, appliedAtMs, driftMs }` and `driftMs === appliedAtMs - intendedMs`, a `worstCaseDriftMs` derived from the cues, and `worstCaseDriftMs <= 50` (`P3-drift`, `P3-drift-measure`). The final local proving run measured a worst-case drift of 2.4 ms on the 3D page (repeated local runs observed 2.4–15.7 ms), so no renderer-free fallback measurement was needed; the number is reported in the test's console line and annotations. `.github/workflows/ci.yml` gains one `e2e` job (ubuntu-latest, checkout/setup-node 22, `pnpm install --frozen-lockfile`, `pnpm --filter @sce/web exec playwright install --with-deps chromium`, `pnpm build`, `pnpm --filter @sce/web exec playwright test`) with no Postgres or API service (`P3-golden-source`); it is visible evidence, not a required check until the human adds it in GitHub settings (`P3-e2e-dep`). The two committed goldens are reviewed once by the human as the visual sign-off. `apps/web`'s `test` script excludes `e2e/**` so the jsdom suite does not load the Playwright spec (143 tests at T53).

- T53's `/start` learner entry (`apps/web/src/features/learner/learner-entry.tsx`, `learner-api.ts`, `age-gate.tsx`) is a client form of native labelled controls: a `textbox` named `Topic`, four `combobox` controls named `Reading level`, `Prior knowledge`, `Pace` and `Teacher (optional)`, a `checkbox` named `I confirm I am 16 or older.`, and one submit `button` named `Start session` whose `disabled` attribute is asserted until the checkbox is ticked. `ageBand` is the fixed plain-text statement `Age band: 16+. This service is for learners aged 16+ only.` and is not a control (`P4-entry-audience`). The submit handler refuses an unchecked submit, sending zero POST calls; once ticked, the request carries literal `ageGateAccepted: true` from `learner-api.ts`'s single body builder (`P4-entry-client-gate`). A 201 renders the returned session id and state in a `role="status"` region; a non-ok `ApiErrorSchema` envelope renders its code in a `role="alert"` region, and an unparseable body falls back to a generic message while the form stays usable (`P4-entry-result`, `P4-entry-errors`). No control carries `aria-hidden`; the teacher fallback keeps the select showing `teacher.maya` and the form submittable when `GET /api/v1/teachers` fails or returns nothing (`P4-entry-teacher`).
- T54B's notes view and shared note read (`apps/web/src/features/learner/notes-view.tsx`, `note-share.tsx`, `apps/web/src/app/notes/[noteId]/page.tsx`, `apps/web/src/app/sessions/[sessionId]/page.tsx`) add one labelled `Generate notes` button and a notes region beside the ask panel, a share link per rendered note, and a read-only shared note page with one error alert region. Heading levels follow the page hierarchy without skipping: session page h1 → `Notes` h2 → note title h3 → section heading h4, and share page h1 → `Shared note` h2 → note title h3 → section heading h4. A source renders as an anchor with `rel="noopener noreferrer"` only when its URL parses as http or https; `javascript:`, `data:` and `ftp:` sources render as plain text with no anchor. The stored `renderedMarkdown` is a single `pre` whose `textContent` is byte-equal to `NoteView.renderedMarkdown`, and hostile markdown containing `<script>` and a `javascript:` link creates no element. The shared note GET runs only in `useEffect` after mount (`renderToStaticMarkup` makes zero fetch calls), the page is a thin server component, and `note-share.tsx` records the note id as a bearer capability (`P4-notes-capability`) with no access control and no session check. The `/start` status region now carries the `/sessions/<sessionId>` link (`P4-web-start-link`), exactly one `href` in the entry.
- T55's moderation controls (`apps/web/src/features/learner/moderation-controls.tsx`) add `<section aria-label="Moderation controls">` with an h2 `Moderation` heading under the session page h1 (no skipped level), a labelled `Report text` textarea, one `Report` submit button, a `Moderation state` group whose text is `clear` before a decision and the returned action (`none`, `warn`, `mute`, `pause`) afterwards, a `role="status" aria-live="polite"` region for the nothing-detected message, one `role="alert"` error region, and reversible `Pause lesson` and `Resume lesson` buttons. The controls import no player, store, hook, three or `@react-three` module; the pause and resume callbacks are injected props, so the buttons change only the player clock and send no request or level change (`P4-mod-controls`). The pause proof is the harness mounting the real `usePlayer` with an injected scheduler and `ManualClock`; the production wiring lands at T85 through the stored player control ref (`P6W-player-control`).
- T57 gives the mounted `/player` route layout CSS only in a new `apps/web/src/app/player/player.module.css` (`P4-player-layout`): `page.tsx` imports the module, applies `.page` to `<main>`, wraps the `h1` in `<header className={styles.header}>` and gives the Suspense fallback `.fallback`; `player-surface.tsx` imports the same module and wraps `ReferenceScene` in `<div className={styles.stage}>` and `DomFallback` in `<div className={styles.controls}>` in both `LiveSession` and `InstantPlayer`, with no role or accessible-name change and no markup rename of the existing `section[aria-label="Lesson player"]`, buttons, range, narration `p` or status region. `.stage` is `position: relative; aspect-ratio: 16 / 9; width: 100%; max-width: 1280px; margin-inline: auto; overflow: hidden`, with R3F's wrapper div pinned absolutely inside it and the canvas filling 100%; at a 1280x720 viewport the canvas and its parent are both 1232x693 (16:9) inside the 1232x693 stage, and `html` and `body` keep `scrollWidth === clientWidth === 1280` (no horizontal overflow). `.controls` sits below the stage (`section[aria-label="Lesson player"]` top 789 against stage bottom 765), its narration `p` is bounded at `max-width: 72ch` with `line-height: 1.5` (computed max-width 640.688px, 16px/24px), its buttons and range are at least 44 px tall (Resume 93.6x46, Restart 85.6x46, range 162.8x44), and `.controls :focus-visible` draws `outline: 2px solid currentColor; outline-offset: 2px`. The CSS is layout only: no raw hex colours, and no CSS transition or animation was added, so the no-motion statement above still holds and there is still nothing for a `prefers-reduced-motion` guard to disable (`P3-a11y-reduced-motion` unchanged). `apps/web/e2e/player.spec.ts` adds two tests, `sizes the 3D canvas to a 16:9 stage and keeps the page free of horizontal overflow` and `puts readable controls below the stage with 44 px targets and a visible focus outline`; the existing 1,000/4,600 ms state assertions and the 50 ms drift ceiling are unchanged. The two goldens were regenerated from the new layout (1280x720 RGB): `player-at-1000.png` 20628 bytes and `player-at-4600.png` 20365 bytes, and the two buffers differ in bytes. After the human visual check found the 16:9 stage clipping the board and Earth, the camera pose values in `scene-description.ts` were reframed for `wideSideProfile` (targeting `teacher.eyes`), `closeUpFace` (a farther eye-level pose), `mediumFront` and `overShoulderBoard`, while `wideHighAngle` already fitted, so the 2.4 m board plane and the 1.2 m Earth sphere project inside the 16:9 NDC frame; `scene-description.test.ts` adds the `camera frame fit` projection test asserting every board corner and Earth extreme projects within |x|, |y| <= 0.95. No scene colour, material, lighting, CSS or dependency change. The WCAG 2.2 AA table below predates T57 where it says focus styling is not added or control size is styled outside the fallback: the CSS now supplies `.controls :focus-visible` and 44 px targets, asserted in Playwright, while contrast and visual judgement remain human sign-off.

- T58 defines the learner token set and shared shell in `apps/web/src/features/learner/learner.css` and `apps/web/src/features/learner/learner-shell.tsx` (`P4V-tokens`, `P4V-goldens`). `:root` carries the colour set (`background`, `surface`, `text`, `muted`, `accent`, `border`, `focus`), a four-step type scale with line heights, five spacing steps, one radius and one focus-ring shorthand; every foreground token carries its computed contrast ratio against `background` and `surface` in a trailing comment. `tokens.test.ts` reads `learner.css` from disk, parses the custom properties and computes every pair's WCAG relative-luminance ratio from the parsed hex (>= 4.5 text, >= 3.0 UI), so a pair added without a comment is still measured; it also asserts the required token set exists and that the stated comment ratio matches the computed one within 0.05. Every element rule is scoped under `.learner-shell` and a source scan in `tokens.test.ts` rejects a bare element selector outside that scope (the `:root` block holds only custom properties); a temporary bare `button { color: red; }` rule fails the scan with `['button']` and passes again once removed. `LearnerShell` renders one `<main className="learner-shell">` with a heading slot around the page's own `h1` and a content body, imports `learner.css`, and wraps `/start`, `/sessions/[sessionId]` and `/notes/[noteId]` while keeping each page's exact existing `h1` text and Suspense boundary. `globals.css` is untouched and the player route, its components and the root layout import no learner stylesheet; both signed goldens stay byte-identical (`player-at-1000.png` 20628 bytes, `player-at-4600.png` 20365 bytes) and Playwright passes without regenerating.

- T59 styles `/start` with the co-located `apps/web/src/features/learner/learner-entry.module.css` (`P4V-surface-css`, `P4V-layout-spec`, `P4V-native-controls`, `P4V-test-integrity`). The module consumes only `var(--learner-…)` tokens declared in `learner.css`; no rule is added to `globals.css`, and the player route, its components and `apps/web/src/app/player/**` are untouched. Selectors are class-only except the documented `.gate label` and `.gate p`, which reach the out-of-scope `age-gate.tsx` internals through the `.gate` wrapper; no `appearance` property, no `aria-hidden`, no role or input-type rewrite and no hidden status/alert declaration exists in the surface files. `learner-entry.tsx` changes class names only and adds two wrappers (`fieldGrid` around the three audience fields, `gate` around `AgeGate`), preserving every role and accessible name; `start/page.tsx` adds only the intro class. The audience fields are a one-column grid at 375px and a two-column grid at 768px and above; every label sits above its control with a 24px minimum label box; the 16+ statement, age-gate helper text and page intro are bounded to 65ch; controls are 44px wide/full-width with a 24x24 checkbox; the focus ring is `var(--learner-focus-ring)`; the disabled submit uses opacity 0.6, dashed border and `not-allowed` cursor (enabled opacity 1, solid border, pointer); the empty `role="status"` keeps a 32px-high visible box with an accent left border and muted text; the `role="alert"` uses a focus-token left border and text colour. `apps/web/e2e/start-layout.spec.ts` runs 14 layout tests across 1280x720 and 375x812 (document/body `scrollWidth <= clientWidth`, every control and status region inside the viewport width, no zero-width element, labels above controls, 1 vs 2 grid columns, 65ch bounds, focus token and disabled affordance, status/alert tokens) plus 3 source scans over the module and surface files; positive controls plant `#333` (raw colour scan fails with `'#333'`), `button { … }` (bare selector scan fails with `'button'`) and `appearance: none` (native-control scan fails), each passing again once removed. Measured at 1280x720: `scrollWidth === clientWidth === 1280`, grid `327px 327px` (2 tracks), statement/gate-helper/intro max-width 661.68px (65ch), topic/teacher controls 704px wide, audience selects 327px, checkbox 24x24, submit 136.4x44, status 704x32, alert 661.7x42 (right 949.7). At 375x812: `scrollWidth === clientWidth === 375`, grid `293px` (1 track), statement 293px wide, gate-helper/intro 327px, topic/teacher controls 327px, audience selects 293px, checkbox 24x24, submit 136.4x44, status 327x32, alert 327x66 (right 351). The T53 focus/contrast row below predates T59 and is superseded by these named tests; the existing rows keep their wording. Both signed goldens remain byte-identical (`player-at-1000.png` 20628 bytes, `player-at-4600.png` 20365 bytes).

- T60 styles `/sessions/[sessionId]` with the co-located `apps/web/src/features/learner/session.module.css` and `apps/web/src/features/learner/note-document.module.css` (`P4V-surface-css`, `P4V-note-document-css`, `P4V-no-new-tokens`, `P4V-layout-spec`, `P4V-native-controls`, `P4V-test-integrity`, `P4V-session-api-stub`). Both modules consume only `var(--learner-…)` tokens declared in `learner.css`, declare no custom property of their own and use class-only selectors (no bare or scoped element selectors); no rule is added to `globals.css`, and `learner.css`, `tokens.test.ts`, the player route and its components are untouched. `session.module.css` holds the page grid `.layout` (one column, `@media (min-width: 768px)` two columns of `minmax(0, 1fr)`) plus panel, form, field, label, control, submit/button, actions, status, alert, state, transcript, transcriptEntry, noteBlock and link classes applied to `sessions/[sessionId]/page.tsx` (one `<div className={styles.layout}>` wrapper around the three panels), `ask-panel.tsx`, `notes-view.tsx` and `moderation-controls.tsx`; `note-document.module.css` holds the reusable document classes (`document`, `title`, `meta`, `sectionHeading`, `list`, `item`, `claimId`, `claimText`, `sourceTitle`, `sourceUrl`, `sourceText`, `markdown`) applied to the shared `NoteDocument` in `notes-view.tsx`, which imports it now; no session-specific selector exists in that module and the `/notes/[noteId]` page and `note-share.tsx` are untouched (T61 imports the same module). No heading text or level changes: the hierarchy is page h1 → AskPanel h2 `Transcript` → NotesView h2 `Notes` → note h3 title → h4 section heading → ModerationControls h2 `Moderation`, recorded by the named layout test. Native control kinds are unchanged (two native textareas with their original ids, submit/button types and anchors; the only new wrapper is the `.actions` div around Pause lesson and Resume lesson), with no `appearance`, no `aria-hidden` and no hidden status/alert declaration. `apps/web/e2e/session-layout.spec.ts` runs 5 layout tests at 1280x720 and 5 at 375x812 plus 4 source scans. `page.route('**/api/v1/**')` stubs the question and notes POSTs (with CORS preflight) so the transcript entry and full note document render before measurement; the non-vacuity log at both viewports reports `transcriptEntries: 1, transcriptEntryTextLength: 171, noteArticles: 1, noteHeadings: 2, noteMarkdownLength: 233, apiStubs: { questions: 1, notes: 1, other: 0 }`. Measured at 1280x720: layout `display: grid`, 2 tracks (three panels at width 340, first/second left 288/652 sharing top 118, third left 288 top 1028), document and body `scrollWidth === clientWidth === 1280`, zero-width element count 0; Question textbox 306x58, Ask 46.5x44, Generate notes 142.2x44, Report textbox 306x58, Report 71x44, Pause lesson 121x44, Resume lesson 138.1x44, all links within right 975; transcript entry max-width 661.68px (65ch) rendered 282px, note document max-width 692.219px (68ch) rendered 306px, ask status helper max-width 661.68px rendered 306px against a 732.9px 72ch limit. At 375x812: 1 track (panels width 327, left 24), document/body `scrollWidth === clientWidth === 375`, zero-width count 0; Question textbox 293x58, Ask 46.5x44, Generate notes 142.2x44, Report textbox 293x58, Report 71x44, Pause lesson 121x44, Resume lesson 138.1x44 (right 308.2), links within right 334; transcript entry rendered 269px, note document 293px, ask status 293px, same 661.68px/692.219px max-widths against the 732.9px limit. On the unclassed page the spec failed at assertion level (layout container expected `grid` received `flex`, zero-width list `label`/`a`, prose max-width expected not `none`, and the module scans at `existsSync`), 10 failed / 4 passed; the unchanged control-viewport and heading tests passed before CSS. Positive controls planted `#333`, `rgba(0, 0, 0, 0.1)` and `hsl(0 0% 0%)` in each module (colour scan failed listing all three), a bare `button { … }` rule in each module (selector scan failed listing `"button"`) and `appearance: none` (native-control scan failed listing `"appearance: none"`), each module restored byte-identical (session sha256 `6b3eeb31…fbe72c`, note sha256 `c8e48dca…a4de573`). All 236 web tests across 21 files pass; the only existing test edits are the two human-authorized one-line import allowlist entries in `ask-panel.test.tsx` and `moderation-detector.test.ts`. Both signed goldens remain byte-identical (`player-at-1000.png` 20628 bytes, `player-at-4600.png` 20365 bytes) and `pnpm --filter @sce/web exec playwright test` passes without regenerating.

- T61 styles `/notes/[noteId]` with its own page-shell module `apps/web/src/features/learner/note-share.module.css` and reuses `note-document.module.css` for the note document (`P4V-share-css`, `P4V-surface-css`, `P4V-note-document-css`, `P4V-no-new-tokens`, `P4V-layout-spec`, `P4V-native-controls`, `P4V-test-integrity`). The module consumes only `var(--learner-…)` tokens declared in `learner.css`, declares no custom property of its own and uses single-class selectors only (no bare or scoped element selectors); no rule is added to `globals.css`, and `learner.css`, `tokens.test.ts`, `note-document.module.css`, the player route and its components are untouched. It holds the page shell `.share` (flex column, `gap`, `min-width: 0`, `max-width: 68ch`) plus the `.loading` state (muted text on the background token with a 4px accent left border) and the `.alert` state (text token on surface with a 4px focus left border), both bounded to 65ch with the border, radius and `overflow-wrap: anywhere` tokens. `note-share.tsx` changes class names only: the section gets `styles.share`, the loading paragraph `styles.loading`, the error alert `styles.alert` while keeping `role="alert"`, the `aria-label="Shared note"` section, the h2 `Shared note` and `<NoteDocument note={note} />`; `notes/[noteId]/page.tsx` adds the module import and the `styles.loading` class on its Suspense fallback. The note document is still rendered by `NoteDocument` from `notes-view.tsx` and styled only by `note-document.module.css`; the share module carries no document class selector (none of `document`, `title`, `meta`, `sectionHeading`, `list`, `item`, `claimId`, `claimText`, `sourceTitle`, `sourceUrl`, `sourceText`, `markdown`). `apps/web/e2e/note-layout.spec.ts` runs 3 layout tests at 1280x720 and 3 at 375x812 plus 4 source scans (token-only with no raw colour literal, class-only selectors, no document class selector with `NoteDocument` reuse, native elements/roles/names unchanged with no `appearance`, `aria-hidden`, role rewrite or hidden declaration). `page.route('**/api/v1/**')` stubs the note GET (with CORS headers) so the full note document renders before measurement; the non-vacuity log at both viewports reports `noteArticles: 1, noteHeadings: 2, noteMarkdownLength: 233, shareHeadings: 1, loadingParagraphs: 0, apiStubs: { notes: 1, other: 0 }`, and the loading case logs `loadingCount: 1` before releasing the note and the same `after-load non-vacuity`. Measured at 1280x720: `.share` `display: flex`, `flex-direction: column`, max-width 692.219px (68ch) and rendered width 692.219px (left 288), document max-width and rendered width 692.219px (left 288), heading bottom 111 → document top 127, document and body `scrollWidth === clientWidth === 1280`, zero-width element count 0; the one http source link is 629.8x24 with right edge 958.8; loading paragraph max-width 661.68px (65ch), width 661.67px, height 42, right 949.67, muted text `rgb(87, 85, 77)` on `rgb(245, 244, 239)` with a 4px accent left border; the 404 alert max-width 661.68px, width 661.67px, height 42, right 949.67, text `rgb(28, 27, 24)` on surface `rgb(255, 255, 255)` with a 4px focus left border and zero overflow. At 375x812: `.share` width 327 (left 24), document width 327, heading bottom 181 → document top 197, document and body `scrollWidth === clientWidth === 375`, zero-width count 0; the source link is 269x72 with right edge 334; loading width 327, height 42, right 351; the 404 alert width 327, height 66, right 351, zero overflow. On the unclassed page the spec failed at assertion level (share display expected `flex` received `block`, loading colour expected `rgb(87, 85, 77)` received `rgb(28, 27, 24)`, alert background expected `rgb(255, 255, 255)` received `rgba(0, 0, 0, 0)`, and the four source scans at the `existsSync` assertion), 10 failed / 0 passed. Positive controls planted `#333`, `rgba(0, 0, 0, 0.1)`, `hsl(0 0% 0%)` and `red` in the module (colour scan failed listing all four), a bare `p { … }` rule (selector scan failed with `"p"`) and `.document { max-width: 68ch; }` (document-class scan failed with `".document (document)"`), each restored byte-identical (module sha256 `c1ba5923…f395`, 1010 bytes). All 236 web tests across 21 files pass with no test file edited and no import allowlist change needed. Both signed goldens remain byte-identical (`player-at-1000.png` 20628 bytes, `player-at-4600.png` 20365 bytes) and `pnpm --filter @sce/web exec playwright test` passes without regenerating.

- T82 mounts the build panel on `/sessions/[sessionId]` as `<section aria-label="Build">` with an h2 `Build` heading under the page h1, one button whose label is `Build lesson` (or `Retry build` after a failed state), a `role="status" aria-live="polite"` progress region that names the current build state and lists the seen states and counts, and `role="alert"` regions for a probe failure, a refused build POST and a failed build payload (`code: message`). On mount the panel probes `getLesson` and opens no EventSource; the stream opens only after a POST 202 or a 409 attach, closes on ready, failed and unmount, and a close without a terminal event keeps the last state with no alert (a reconnect). The heading hierarchy becomes h1 → h2 `Transcript` → h2 `Notes` → h3 note title → h4 section → h2 `Moderation` → h2 `Build`, recorded by the updated `session-layout.spec.ts` heading test; `Build lesson` is in the session tab order, is included in the 24 px target, control-in-viewport and heading assertions, and the new `a11y.spec.ts` test checks the heading, the polite status region and a refused-build `role="alert"` in the browser (superseded at T85: the ready state unmounts `BuildPanel`, so `Build lesson` is asserted only in the not-built cases of `session-layout.spec.ts` and `a11y.spec.ts`, `P6W-e2e-ready-stub`). No CSS module change was needed: the panel reuses `session.module.css` `.panel`, `.submit`, `.status` and `.alert`, so 24 px targets and 320 px reflow hold. T82's jsdom tests prove the button, the eight-state reducer/replay/attach/reconnect paths, the failed-state alert and the close-on-terminal/unmount rules; the alert wording remains human sign-off. `session.state` stays `queued` and is never read for progress.
- T84 adds the stored-lesson player (`apps/web/src/features/player/stored-lesson-player.tsx`) (mounted on `/sessions/[sessionId]` at T85): it derives its playlist from the LessonView, starts at global 0 or at a located `atMs`, runs each active scene through its own `usePlayer` timeline/world/store, switches scenes only on the exact discrete boundary (scene n owns `localMs < durationMs`, next scene enters at localMs 0), restarts to scene 0 at localMs 0, and sets the finished state at the last scene end with one `Lesson finished` announcement in the polite status region. The scene indicator `Scene N of M` carries `data-scene-index` and `data-local-ms-at-entry` (the scene-local instant at entry, updated on discrete entry only). Narration is the active lesson scene's every `utterances[].text` in order, visible with no `aria-hidden`, because the playlist timing drops text. The scene boundary is an injectable component prop defaulting to the stored scene built from the T83 layout and `scene.tsx` (widened with an optional `description` and an optional surface `positionM`); jsdom mounts a placeholder with no WebGL mock and no `scene.tsx` render. Controls are the existing `DomFallback` (widened with an optional `manipulables` list beside `manipulable`) driven by the stored player's callbacks, with one reused `ManipulableControl` per active `Manipulable` and none when the scene declares none. No audio element and no speech synthesis exist; P6W plays a silent lesson. `use-player.ts` gains only the reported optional `atMs` scene-local start, so no second playback loop exists.
- T85 mounts the learner loop on `/sessions/[sessionId]` through the client `SessionWrapper` while the page stays a thin server component (`P6W-session-states`, `P6W-build-to-ready`, `P6W-player-control`, `P6W-ask-live-atms`, `P6W-resume-href`, `P6W-e2e-ready-stub`). Four exclusive state regions replace the previous fixed panel stack: a `Lesson` landmark with a `role="status" aria-live="polite"` loading line and no controls; a `role="alert"` carrying the typed `code: message` or the generic lesson copy beside one `Retry` button; the not-built `Build` landmark alone with its `Build lesson` button; and the ready state where the `Lesson player` landmark (`sceneIndicator`, `Resume`/`Restart`, narration, polite status) leads `AskPanel`, `NotesView` and `ModerationControls`, with no `Build` heading or `Build lesson` button. The resume link is now `<a href="/sessions/<sessionId>?atMs=<ms>">Resume lesson at <ms> ms</a>`; the jsdom tests assert it and the source scans assert `/player?at=` is absent from `ask-panel.tsx`. `StoredLessonPlayer`'s `controlRef` exposes `getGlobalAtMs()`, `pause()` and `resume()`; the jsdom tests assert `getGlobalAtMs()` equals `playlist.scenes[1].startMs + 400` and `= 1400` at a mid-scene resume, `startMs + 410` after a boundary crossing, and pending-frame counts 1 → 0 → 1 across control pause/resume. `AskPanel`'s `readAtMs` is called only at submit time; two submissions at player instants 1400 and 1700 send bodies `{ atMs: 1400 }` and `{ atMs: 1700 }` against a `?atMs=0` seed, and a non-integer `readAtMs` sends zero requests with the generic alert. The moderation clock test mounts the real `StoredLessonPlayer` beside `ModerationControls` wired through the control ref exactly as the wrapper wires it: a `pause` decision leaves `pendingCount === 0` with `getGlobalAtMs()` frozen at 250 through a +500 ms clock advance, and `Resume lesson` restores `pendingCount === 1` and advances to 500. Browser evidence: both `a11y.spec.ts` and `session-layout.spec.ts` stub `GET /lesson` to 200 with a playable two-scene `LessonView`, add explicit not-built cases (`Build` heading and `Build lesson` only, no player/Question/Notes/Moderation), update the session Tab order to `Resume, Restart, Question, Ask, Resume lesson at 3100 ms, Generate notes, source link, Share this note, Report text, Report, Pause lesson, Resume lesson`, update the ready heading hierarchy to drop `Build`, remove the ready `Build lesson` control from the in-viewport list and add the player's `Resume`/`Restart`, and point the 72ch helper-text check at the ask status sibling; no existing assertion was deleted or weakened. At 320x640 the session route with the player region still reports `scrollWidth === clientWidth === 320`, 12 controls with minimum 46.5x24 CSS px and zero text-spacing overflow across 34 containers; both signed goldens remain byte-identical (`player-at-1000.png` 20628 bytes, `player-at-4600.png` 20365 bytes) and `e2e/player.spec.ts` passes without regeneration. No contract, schema, migration, server, dependency, lockfile, `/player` or audio change accompanies T85.
- Real Tab-key traversal and activation, 200% zoom, contrast and focus visibility are not claimed as proven in jsdom. The jsdom tests prove role, accessible name, focusability, DOM order, `tabIndex`, status exposure, handlers and the live region; the browser evidence is T38's run and the human's sign-off. No automated accessibility dependency is added (no axe, no jsx-a11y); T38B adds Playwright for the pixel and drift run only, not for accessibility automation.

### WCAG 2.2 AA evidence table

| Criterion | Status | Evidence |
| --- | --- | --- |
| 1.1.1 Non-text Content | deferred to T38's browser run | The DOM fallback renders no image content; alternative text for the mounted 3D canvas is T38's page mount. |
| 1.3.1 Info and Relationships | proven by a named test in this PR | `renders every essential control by role and accessible name`; `keeps every control natively focusable in a defined DOM order with no negative tabIndex`. |
| 1.3.2 Meaningful Sequence | deferred to T38's browser run | DOM order is asserted in jsdom (`keeps every control natively focusable in a defined DOM order with no negative tabIndex`); rendered reading order needs the browser run. |
| 1.4.1 Use of Color | requires human sign-off | The fallback defines no colour or styling; the human checks the styled surface. |
| 1.4.3 Contrast (Minimum) | requires human sign-off | No stylesheet is added; contrast is measured on the rendered page by the human. |
| 1.4.4 Resize Text | deferred to T38's browser run | Zoom behaviour is not observable in jsdom. |
| 1.4.10 Reflow | deferred to T38's browser run | Viewport reflow is not observable in jsdom. |
| 1.4.11 Non-text Contrast | requires human sign-off | Control boundaries and focus indicators are unstyled here; the human checks the rendered page. |
| 1.4.12 Text Spacing | deferred to T38's browser run | Text-spacing overrides need a real layout. |
| 2.1.1 Keyboard | deferred to T38's browser run | jsdom proves focusability and non-negative `tabIndex` (`keeps every control natively focusable in a defined DOM order with no negative tabIndex`), not real Tab traversal or activation. |
| 2.1.2 No Keyboard Trap | deferred to T38's browser run | Native controls with no focus-preventing handlers in the DOM; real Tab traversal is the browser run's. |
| 2.2.2 Pause, Stop, Hide | deferred to T38's browser run | A labelled Pause control exists while playing (`calls the injected handlers from the matching control`); stopping the mounted player's motion is T38's wiring. |
| 2.4.2 Page Titled | deferred to T38's browser run | The fallback is a component; the page that mounts it is T38's. |
| 2.4.3 Focus Order | deferred to T38's browser run | DOM order is asserted in jsdom; real tab order is the browser run's. |
| 2.4.6 Headings and Labels | requires human sign-off | `renders every essential control by role and accessible name` asserts the controls' labels; whether the heading and label wording is adequate for this fragment is the human's judgement. |
| 2.4.7 Focus Visible | requires human sign-off | Focus styling is not added or measurable in jsdom. |
| 2.4.11 Focus Not Obscured (Minimum) | deferred to T38's browser run | Overlap by other content needs the rendered page. |
| 2.5.2 Pointer Cancellation | deferred to T38's browser run | No custom pointer handlers exist; native activation is verified in the browser run. |
| 2.5.3 Label in Name | proven by a named test in this PR | `keeps every accessible name matched to its visible label text`: button names equal their visible text and the slider's accessible name contains the visible `sunElevationDeg (deg)` label. |
| 2.5.7 Dragging Movements | deferred to T38's browser run | The parameter is a native range input, which has keyboard and track-click alternatives to dragging; the browser run verifies the pointer alternative. |
| 2.5.8 Target Size (Minimum) | requires human sign-off | Control size is styled outside the fallback and measured by the human. |
| 3.1.1 Language of Page | deferred to T38's browser run | The document `lang` is the app shell's; the mounted page is T38's. |
| 3.2.1 On Focus | deferred to T38's browser run | Native focusable controls carry no on-focus handlers; the browser run confirms focus causes no context change. |
| 3.2.2 On Input | requires human sign-off | The slider change writes simulation state through applyManipulable and is labelled; the human confirms it does not cause an unintended change of context. |
| 3.3.1 Error Identification | requires human sign-off | `shows the playback error text when the status is error` proves only that the playback refusal text is rendered; whether that satisfies Error Identification and any input-error caveats is the human's review. |
| 3.3.2 Labels or Instructions | proven by a named test in this PR | `renders every essential control by role and accessible name`; `keeps every accessible name matched to its visible label text`: the slider's accessible name is its visible parameter and unit label. |
| 4.1.2 Name, Role, Value | proven by a named test in this PR | `renders every essential control by role and accessible name`; `renders exactly one slider, the T36 ManipulableControl`. |
| 4.1.3 Status Messages | proven by a named test in this PR | `keeps a polite live region empty until the first announcement, then shows exactly it`; announcements are discrete (`produces zero announcements across 120 frames that change only atMs and scene.params`). |
| T53 topic text input | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` finds the `textbox` named `Topic`; `matches every control accessible name to its visible label text` proves the visible label. |
| T53 reading level select | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` finds the `combobox` named `Reading level` whose options equal `AudienceProfileSchema.shape.readingLevel.options`; `matches every control accessible name to its visible label text` proves the visible label. |
| T53 prior knowledge select | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` finds the `combobox` named `Prior knowledge` whose options equal `AudienceProfileSchema.shape.priorKnowledge.options`; `matches every control accessible name to its visible label text` proves the visible label. |
| T53 pace select | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` finds the `combobox` named `Pace` whose options equal `AudienceProfileSchema.shape.pace.options`; `matches every control accessible name to its visible label text` proves the visible label. |
| T53 age band statement | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` asserts the exact `16+` statement is plain text outside any `input`, `select`, `textarea` or `button`, and no age-band control exists. |
| T53 teacher select | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` finds the `combobox` named `Teacher (optional)`; `populates the teacher select from GET /api/v1/teachers and sends the chosen teacherId`, both fallback tests and the malformed-payload fallback test prove the default `teacher.maya` and submission. |
| T53 age-gate checkbox | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` finds the `checkbox` named `I confirm I am 16 or older.`; `matches every control accessible name to its visible label text` proves the visible label; `disables submit until the gate is ticked and sends no POST while unchecked` proves the disabled attribute and zero POST calls while unchecked. |
| T53 submit button | proven by a named test in this PR | `renders every control by role and accessible name and derives audience options from the contract` asserts exactly one `button` named `Start session` with `type="submit"`; `disables submit until the gate is ticked and sends no POST while unchecked` asserts its `disabled` attribute until the checkbox is ticked. |
| T53 session status region | proven by a named test in this PR | `renders the 201 session id, state and session link in a status region without calling build` asserts the returned session id and `queued` state appear in `role="status"` with `aria-live="polite"`, the literal `href="/sessions/<id>"` session link is rendered, and no `/build` call is made; the link assertion is superseded/extended by T54B (`P4-web-start-link`). |
| T53 error alert region | proven by a named test in this PR | `renders the %s server error code in a role=alert region` asserts `AGE_GATE_REQUIRED`, `VALIDATION_FAILED` and `SESSION_NOT_FOUND` each render their code; `renders a generic alert for an unparseable error body and lets the learner resubmit` proves the fallback and recovery. |
| T53 keyboard traversal (2.1.1, 2.4.3) | deferred to T38's browser run | jsdom asserts native controls with non-negative `tabIndex` and no `aria-hidden` ancestor (`renders every control by role and accessible name and derives audience options from the contract`); real Tab traversal and activation are the browser run's. |
| T53 focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | requires human sign-off | The form uses the start page's inline layout only and adds no focus or colour styling; the human checks the rendered page. |
| T53 error identification wording (3.3.1) | requires human sign-off | `renders the %s server error code in a role=alert region` proves the code is exposed in the alert region; whether the wording satisfies Error Identification is the human's review. |
| T54A question input | proven by a named test in this PR | `renders the labelled input, one disabled submit, an empty transcript list and status, with zero fetches on mount` finds the `textbox` named `Question`; `matches every control accessible name to its visible label text and keeps it focusable` proves the visible label and the focusable native control. |
| T54A submit button | proven by a named test in this PR | `renders the labelled input, one disabled submit, an empty transcript list and status, with zero fetches on mount` asserts exactly one `button` named `Ask` with `type="submit"` and the `disabled` attribute; `keeps submit disabled and sends zero requests while the question is empty or whitespace` proves zero fetch calls until non-empty text. |
| T54A transcript list | proven by a named test in this PR | `posts the exact { text, atMs } body from the prop and appends question, answer, claims and resume link in DOM order` asserts the `list` named `Transcript`, one `listitem`, question → answer → claims → link DOM order and every grounded claim id; `renders the labelled input, one disabled submit, an empty transcript list and status, with zero fetches on mount` asserts a fresh render starts empty. |
| T54A resume link | proven by a named test in this PR | `posts the exact { text, atMs } body from the prop and appends question, answer, claims and resume link in DOM order` finds the link named `/resume/i` with the literal `href="/player?at=3100"` for a non-zero resume instant. |
| T54A status announcement region | proven by a named test in this PR | `announces the newest answer exactly once and grows by zero on typing or rerender` asserts `role="status"` with `aria-live="polite"`, exactly 1 announcement after the answer and 0 additional on typing or rerender; `renders the labelled input, one disabled submit, an empty transcript list and status, with zero fetches on mount` asserts the region starts empty. |
| T54A error alert region | proven by a named test in this PR | `renders the %s server error code in a role=alert region` asserts all six codes render in `role="alert"`; `renders a generic alert for an unparseable error body and lets the learner resubmit`, `rejects a 200 body that fails TutorAnswerSchema with the generic message and no transcript entry` and `renders the generic alert on a network failure and keeps the form usable` prove the fallback and recovery. |
| T54A keyboard traversal (2.1.1, 2.4.3) | deferred to T38's browser run | jsdom asserts native labelled controls with non-negative `tabIndex` and no `aria-hidden` ancestor (`matches every control accessible name to its visible label text and keeps it focusable`); real Tab traversal and activation are the browser run's. |
| T54A focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | requires human sign-off | The panel adds no focus or colour styling beyond the page's inline layout; the human checks the rendered page. |
| T54A error identification wording (3.3.1) | requires human sign-off | `renders the %s server error code in a role=alert region` proves the code and message are exposed in the alert region; whether the wording satisfies Error Identification is the human's review. |
| T54B Generate notes button | proven by a named test in this PR | `renders the Notes heading, one Generate notes button and no note or share link with zero fetches on mount` asserts the single `button` named `Generate notes`; `posts to the exact notes URL with POST and an empty object body, then renders every structured field as text` asserts the exact POST URL, method, headers and `{}` body; `makes two POSTs when pressed twice and keeps the first note intact beside the second` proves two presses make two POSTs; `renders a generic alert for an unparseable error body and keeps Generate usable` and `renders the generic alert on a network failure and keeps Generate usable` prove it stays usable after failure. |
| T54B notes region | proven by a named test in this PR | `renders the Notes heading, one Generate notes button and no note or share link with zero fetches on mount` asserts the `region` named `Notes` and the h2 `Notes`; `posts to the exact notes URL with POST and an empty object body, then renders every structured field as text` asserts every structured payload field as text; `keeps heading levels contiguous: h2 Notes, h3 note title, h4 section heading` records the session hierarchy page h1 → h2 `Notes` → h3 note title → h4 section heading; `renders http and https sources as anchors with rel noopener noreferrer`, `renders javascript:, data: and ftp: sources as plain text with no anchor at all`, `keeps the stored renderedMarkdown byte-equal inside one pre and builds no element from it` and `ships no dangerouslySetInnerHTML or innerHTML in the notes view, share view or either route` prove the DOM rule. |
| T54B share link | proven by a named test in this PR | `renders the share link with the literal /notes/<id> href once a note is rendered` asserts the link is absent before generation and its literal `href="/notes/<id>"` after; `makes two POSTs when pressed twice and keeps the first note intact beside the second` asserts one link per rendered note without mutating the first. |
| T54B share page region | proven by a named test in this PR | `fetches GET /api/v1/notes/<id> only after mount and renders the shared note read-only` asserts zero fetches during `renderToStaticMarkup`, one GET with `cache: 'no-store'` after mount, the shared structured render, heading hierarchy page h1 → h2 `Shared note` → h3 note title → h4 section heading, no button/textbox/combobox and no `/notes/` link; `keeps the share route a thin server page and fetches only inside useEffect in the client component` and `records the note id as a bearer capability with no session check or access control` prove the route and comment. |
| T54B share error region | proven by a named test in this PR | `renders a NOTE_NOT_FOUND 404 error in exactly one role=alert region`, `renders a malformed note id 400 VALIDATION_FAILED error in one role=alert region`, `renders the generic alert on a network failure and never crashes` and `rejects a 200 body that fails NoteViewSchema with the generic alert and shows no note` each assert exactly one `role="alert"` message, no note rendered and no crash; `renders the %s server error code in one role=alert region` proves all five notes POST codes with code-free fixture messages. |
| T54B /start session link | proven by a named test in this PR | `renders the 201 session id, state and session link in a status region without calling build` asserts the literal `href="/sessions/<id>"` link inside `role="status"`; `calls no build route, mounts no player and links only to the session route` proves exactly one `href` in the entry and no other route link. This supersedes the T53 session status region row's "no link exists" assertion, which was updated at T54B (`P4-web-start-link`). |
| T54B keyboard traversal (2.1.1, 2.4.3) | deferred to T38's browser run | jsdom asserts native labelled controls (`Generate notes` button, the share link and the `/start` session link) with no `aria-hidden`; real Tab traversal and activation are the browser run's. |
| T54B focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | requires human sign-off | The notes view and share page add no focus or colour styling beyond the pages' inline layout; the human checks the rendered pages. |
| T54B error identification wording (3.3.1) | requires human sign-off | The notes-view and share alert tests prove the code and message are exposed in `role="alert"`; whether the wording satisfies Error Identification is the human's review. |
| T55 report input | proven by a named test in this PR | `renders every control by role and accessible name with zero fetches on mount` finds the `textbox` named `Report text`; `matches every control accessible name to its visible label text and keeps it focusable` proves the visible label and native focusable control; `shows nothing detected and sends zero requests when the detector returns null` proves typed harmless text sends zero requests. |
| T55 Report button | proven by a named test in this PR | `renders every control by role and accessible name with zero fetches on mount` asserts the single submit `button` named `Report` with `type="submit"` among three buttons; `posts the exact signal body and invokes onPauseLesson exactly once for a pause decision` asserts the exact POST URL, method, headers and signal body; `renders the generic alert for an unparseable error body and keeps the controls usable` proves the retry succeeds and clears the alert, and `renders the generic alert on a network failure and keeps the controls usable` proves the button stays enabled and the moderation state stays unchanged. |
| T55 moderation state region | proven by a named test in this PR | `renders every control by role and accessible name with zero fetches on mount` asserts the `group` named `Moderation state` starts `Moderation state: clear`; `renders the returned %s action as moderation state` asserts each returned action (`none`, `warn`, `mute`, `pause`) renders as text; `invokes each pause and resume callback once with no server write and no state change` proves the state text is unchanged by pause and resume. |
| T55 Pause lesson button | proven by a named test in this PR | `renders every control by role and accessible name with zero fetches on mount` finds the `button` named `Pause lesson`; `invokes each pause and resume callback once with no server write and no state change` proves one callback invocation, no server write and no state change; `posts the exact signal body and invokes onPauseLesson exactly once for a pause decision` proves a pause decision invokes it once; `stops the real usePlayer clock on a pause decision and resumes on Resume lesson` proves the real player has `pendingCount === 0` and `atMs` stays frozen after the clock advances +500 ms. |
| T55 Resume lesson button | proven by a named test in this PR | `renders every control by role and accessible name with zero fetches on mount` finds the `button` named `Resume lesson`; `invokes each pause and resume callback once with no server write and no state change` proves one callback invocation, no server write and no state change; `stops the real usePlayer clock on a pause decision and resumes on Resume lesson` proves resume advances `atMs` again from 250 to 500. |
| T55 nothing-detected/status region | proven by a named test in this PR | `renders every control by role and accessible name with zero fetches on mount` asserts `role="status"` with `aria-live="polite"` starts empty; `shows nothing detected and sends zero requests when the detector returns null` asserts the `/nothing detected/i` message with unchanged fetch call count; `posts the exact signal body and invokes onPauseLesson exactly once for a pause decision` asserts the status region clears after success. |
| T55 error alert region | proven by a named test in this PR | `renders the %s server error code in one role=alert region with a code-free message` asserts `VALIDATION_FAILED` and `SESSION_NOT_FOUND` each render their code and message in exactly one alert; `renders the generic alert for an unparseable error body and keeps the controls usable`, `renders the generic alert on a network failure and keeps the controls usable` and `rejects a malformed 200 decision with the generic alert and leaves the state unchanged` prove the fallback and recovery. |
| T59 disabled submit affordance | proven by a named test in this PR | `draws the token focus ring on keyboard focus and makes disabled submit distinguishable without colour` at both 1280x720 and 375x812 asserts disabled opacity 0.6 is less than enabled opacity 1, disabled cursor is `not-allowed`, enabled cursor is not, and the submit target is at least 24x24 CSS px. |
| T59 status region presentation | proven by a named test in this PR | `presents the empty status and the error alert distinctly with tokens and without hiding them` at both viewports asserts the empty `role="status"` stays visible (`display: block`, `visibility: visible`, 32px height) and uses `--learner-color-accent` for its left border and `--learner-color-muted` for its text. |
| T59 alert region presentation | proven by a named test in this PR | The same test submits with the API unavailable/refusing, waits for the `role="alert"` inside `main.learner-shell`, and asserts `display: block`, `visibility: visible`, height > 0, a left border using `--learner-color-focus`, text using `--learner-color-text`, and a right edge within the viewport width. |
| T59 new-state contrast (disabled submit, status/alert) | requires human sign-off | Base token pairs are computed in `tokens.test.ts` (text/muted/accent/focus on surface/background >= 4.5 or 3.0), but the disabled button's 0.6 opacity composite and the status/alert visual distinction need the human's rendered-page check. |
| T60 transcript entry | proven by a named test in this PR | `keeps horizontal overflow at zero and gives every session-surface element a non-zero width`, `bounds transcript entries, the note document and helper text to at most 72ch` and `keeps every control and rendered link inside the viewport width` at both viewports assert one transcript entry rendered (non-vacuity), bounded to 65ch max-width, inside the viewport with no overflow. |
| T60 note document block | proven by a named test in this PR | The same tests assert one note article rendered with its h3 title, h4 section heading and rendered markdown before measuring, bounded to 68ch max-width, with the long source URL wrapping inside the viewport; `keeps the heading hierarchy h1 -> h2 Transcript -> h2 Notes -> h3 title -> h4 section -> h2 Moderation` records h1 → h2 Transcript → h2 Notes → h3 title → h4 section heading → h2 Moderation. |
| T60 moderation state | proven by a named test in this PR | `keeps every control and rendered link inside the viewport width` at both viewports asserts the `Moderation state` group is visible with text `Moderation state: clear`, a non-zero bounding box inside the viewport width, and that Report textbox, Report button, Pause lesson and Resume lesson remain inside the viewport; the existing jsdom tests keep the group text transitions. |
| T60 native controls and hidden regions | proven by a named test in this PR | The source scan `keeps native control kinds, no appearance: none, no aria-hidden and no hidden status or alert` asserts both modules and the four surface files have no `appearance` property, no `aria-hidden` and no `display: none`/`visibility: hidden`, with two native textareas keeping ids `ask-question` and `moderation-report`, the original submit/button types and the three anchors, and positive controls catching planted `appearance: none`. |
| T60 new-state contrast (transcript entry, note document block, moderation state) | requires human sign-off | Base token pairs used by the new states are computed in `tokens.test.ts` (text/muted/accent/focus/border on surface/background >= 4.5 or 3.0), but the rendered visual distinction of the transcript entry, note document block and moderation state needs the human's check. |
| T60 keyboard traversal (2.1.1, 2.4.3) | deferred to T38's browser run | The Playwright spec proves the rendered content and in-viewport controls at both viewports and the existing jsdom tests prove native labelled controls with non-negative `tabIndex`; real Tab traversal and activation remain the browser run's. |
| T61 share loading state | proven by a named test in this PR | `presents the loading state distinctly with tokens before the note document arrives` at both 1280x720 and 375x812 holds the stubbed GET open, asserts the loading paragraph is visible with muted text on the background token, a 4px accent left border and a 65ch bound, then releases the note and asserts the article and rendered markdown are present. |
| T61 share error alert | proven by a named test in this PR | `renders the 404 error alert with tokens and no overflow` at both viewports stubs a 404 `NOTE_NOT_FOUND` envelope and asserts exactly one `role="alert"` inside `main.learner-shell` with text colour on the surface token and a 4px focus left border, bounded to 65ch, within the viewport width, with zero document and body horizontal overflow. |
| T61 new-state contrast (loading state, error alert) | requires human sign-off | Base token pairs used by the loading and alert states are computed in `tokens.test.ts` (muted/text/accent/focus on background/surface >= 4.5 or 3.0), but the rendered visual distinction of the loading paragraph and the error alert needs the human's check. |
| T61 keyboard traversal (2.1.1, 2.4.3) | deferred to T38's browser run | The Playwright spec proves the rendered document, the source link bounding box inside the viewport and the 404 alert at both viewports, and the existing jsdom tests keep the share route free of controls; real Tab traversal and activation remain the browser run's. |
| T55 keyboard traversal (2.1.1, 2.4.3) | deferred to T38's browser run | jsdom asserts native labelled controls with non-negative `tabIndex` and no `aria-hidden` ancestor (`matches every control accessible name to its visible label text and keeps it focusable`); real Tab traversal and activation are the browser run's. |
| T55 focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | requires human sign-off | The controls add no focus or colour styling beyond the page's inline layout; the human checks the rendered page. |
| T55 error identification wording (3.3.1) | requires human sign-off | The alert tests prove the code and message are exposed in `role="alert"`; whether the wording satisfies Error Identification is the human's review. |
| T82 Build lesson button | proven by a named test in this PR | `probes getLesson on mount, renders the not-built state and Build lesson button, and opens no EventSource` finds the single `button` named `Build lesson` with no `aria-hidden`; `opens one EventSource after a 202 and shows queued through ready in the polite status region` and `shows the failed payload in role=alert, closes the EventSource and retries from a Retry build button` find `Retry build` in the failed state; T76's browser run includes `Build lesson` last in the session Tab order and in the 24 px target check. |
| T82 build progress region | proven by a named test in this PR | `probes getLesson on mount...` asserts `role="status"` with `aria-live="polite"` and the named not-built state; `opens one EventSource after a 202...` asserts the current state, seen states and counts; `keeps the last state and renders no failure when the stream closes without a terminal event` proves a non-terminal close keeps the named state with no alert; `a11y.spec.ts` `T82 /sessions/[sessionId]: build panel exposes its heading, polite progress status and refused-build alert` proves the heading and polite status in the browser. |
| T82 build failed-state alert | requires human sign-off | `shows the failed payload in role=alert, closes the EventSource and retries from a Retry build button` proves the payload `code: message` is exposed in one `role="alert"`; the a11y browser test proves a refused-build alert is visible and the button stays enabled; whether the wording satisfies Error Identification is the human's review. |
| T84 stored player controls and restart | proven by a named test in this PR | `derives the playlist from the lesson and starts at global 0 in scene 0` finds the single `Play` button with `data-status="idle"`, `Restart`, no `aria-hidden` control and an empty status region; `resumes at an atMs inside scene 2 with the located scene, localMs and narration` finds `Resume` with `data-status="paused"`; `switches exactly into the last scene...` finds `Pause` while playing and `Play` with `data-status="finished"` at the end; `restarts from mid-scene to scene 0 at localMs 0` proves `Restart` returns Play/idle with a fresh scene-0 store. |
| T84 scene indicator and exact boundary | proven by a named test in this PR | `derives the playlist...` asserts `Scene 1 of 3`, index 0 and entry local 0; `resumes at an atMs inside scene 2...` asserts `Scene 2 of 3`, index 1 and `data-local-ms-at-entry` 400; `switches exactly at an interior boundary...` asserts `Scene 1 of 3` at 999 and `Scene 2 of 3` with entry local 0 at 1000 (next scene's own store and local-0 world); `switches exactly into the last scene...` asserts `Scene 3 of 3` with entry local 0 at the last boundary. |
| T84 narration source | proven by a named test in this PR | `reads narration from the lesson utterances in order because the playlist drops text` asserts every playlist `UtteranceMeasurement` has no `text`, then that both scene-2 utterance texts render in order in a visible paragraph with no `aria-hidden` ancestor; `resumes at an atMs inside scene 2...` asserts the same for the resumed active scene. |
| T84 finished status announced once | proven by a named test in this PR | `switches exactly into the last scene at its boundary and finishes once at the last scene end` asserts the status region is not `Lesson finished` before the end, becomes `Lesson finished` at the last scene end, the last store receives exactly 1 finish notification, no further frame is scheduled, and 10 s later the status is still `Lesson finished` with 0 pending frames. |
| T84 manipulable controls | proven by a named test in this PR | `renders one control per Manipulable with the active scene bounds` asserts exactly two reused sliders with the fixture's non-default `min`/`max`/`default` (`sunElevationDeg` 10/80/25, `axisTiltDeg` 5/70/40) and that changing each writes the active world's scene params (and the derived sun light); `renders no manipulable control when the active scene declares none` asserts 0 sliders. |
| T84 silent lesson and no audio | proven by a named test in this PR | `ships no audio element and no speech synthesis call, with a positive control` scans every non-test player source for `<audio`, `speechSynthesis` and `new Audio(`, with planted positive controls returning both tokens; `mounts the placeholder scene boundary and never renders the real scene in jsdom` asserts a placeholder boundary and no `canvas`, with no `vi.mock` in the test source. |
| T85 session state regions | proven by a named test in this PR | `shows an accessible loading status with no controls while the probe is pending` asserts the polite status and zero controls; `renders a typed error in role=alert and lets Retry re-run the probe into the not-built state`, `renders the generic or typed error for %s with a Retry control` and `moves to the error state with Retry when the post-ready re-fetch fails` assert the alert and Retry; `mounts BuildPanel only in the not-built state and probes getLesson once in total` asserts Build only and one GET; the browser not-built tests `T85 /sessions/[sessionId]: the not-built state mounts only the Build panel and its Build lesson button` and `T85 not-built: a 404 LESSON_NOT_READY mounts only the Build panel and hides the player and panels` assert it in Chromium. |
| T85 session player region | proven by a named test in this PR | `renders the stored player plus AskPanel, NotesView and ModerationControls in the ready state with no Build control` asserts the `Lesson player` landmark with paused `Resume`, `Restart`, scene indicator, Ask, Notes and Moderation regions and no Build heading/button; `passes the ?atMs global instant to the player and resumes in the later scene` asserts `Scene 2 of 3` with `data-local-ms-at-entry` 400; the `T85` e2e stubs assert the player's `Resume` and `Restart` lead the ready Tab order in Chromium. |
| T85 session live atMs and resume link | proven by a named test in this PR | `reads readAtMs at submit time and sends two different live instants instead of the numeric seed` and `refuses a non-integer live readAtMs without sending a request` assert the AskPanel contract; `sends two genuinely live atMs bodies read from the player instead of the ?atMs seed` asserts bodies at 1400 and 1700 from the mounted player; `posts the exact { text, atMs } body ... ` and the `session-layout` source scan assert the `/sessions/<sessionId>?atMs=<ms>` href and the absence of `/player?at=` in the ask panel. |
| T85 moderation clock | proven by a named test in this PR | `stops the real usePlayer clock on a pause decision and resumes on Resume lesson` keeps the harness proof; `pauses and resumes the mounted stored player from the moderation buttons with pending-frame counts` mounts the real stored player and asserts `pendingCount` 1 → 0 → 1 and the frozen/advanced global instant through the control ref; `pauses and resumes the real player through the control ref` asserts the stored player's own pause/resume. |

Level A and AA criteria not listed above do not apply to this DOM-only UI: it has no audio or video, no images of text, no custom pointer gestures beyond the native range slider listed above, no motion-actuation gestures, no flashing content, no authentication and no data entry beyond the native bounded range input, T53's labelled learner entry form and T54A's labelled ask-panel question form, and no page-level navigation or repeated blocks. This table is evidence for the human's WCAG 2.2 AA sign-off and is not a certification by an agent (`P3-a11y-signoff`, `P4-entry-a11y`).
T54B's new controls and pages are in this same enumeration: the Generate notes button, the notes region, the share link, the share page region and its error alert region, and the `/start` session link; the notes view and the share page add no other data entry and no page-level navigation beyond those links.
T55's new controls and regions join this same enumeration: the labelled report textarea is the third labelled data entry alongside T53's entry form and T54A's ask-panel form, plus the Report button, the moderation state region, the Pause lesson and Resume lesson buttons, the nothing-detected/status region, and the error alert region. Heading hierarchy stays consistent without skipping: session page h1 → panels use h2 headings, and ModerationControls adds an h2 `Moderation` heading under the page h1.

P6 records the accessibility sign-off ownership and evidence boundary (P6-a11y, ADR 0020). The 19 requires-human-sign-off rows in the table above stay the human's: they are closed against a recorded, dated sign-off register or sheet, and no agent ticks them. Automated browser evidence P6 adds covers real Tab traversal and activation, no keyboard trap, focus order, 200% zoom and reflow, text spacing, absence of reduced-motion-gated motion, visible narration and transcript, and 44 px targets. Captions are recorded as not-yet-applicable because no audio ships, and reduced motion is recorded as no motion to disable rather than marked passed. P6 adds no automated accessibility dependency.

T76 adds the automated browser evidence in `apps/web/e2e/a11y.spec.ts` (14 Playwright tests against the production build; the session route stub now also answers the T82 `GET /api/v1/sessions/:id/lesson` probe with `404 LESSON_NOT_READY` and the suite adds T82's build-panel heading/status/alert test; no accessibility dependency — no axe-core, no jsx-a11y; `P6-a11y-nodep`). One spec covers `/start`, `/sessions/[sessionId]`, `/notes/[noteId]` and `/player` at 1280x720, 375x812 and 640x360 CSS px — 200% zoom is modelled as a 640x360 CSS-px viewport, half of the 1280x720 baseline, because headless Chromium has no zoom API — and the three learner routes at 320x640 CSS px for WCAG 1.4.10 reflow (`P6-a11y-zoom`). The `/player` route is excluded from the 320 px reflow assertion because a 3D camera frame requires two-dimensional layout, which 1.4.10 exempts; the exclusion is stated in the test comment and here. The session and note routes copy the `page.route` stub shapes from `session-layout.spec.ts` and `note-layout.spec.ts`. Real keyboard presses prove the Tab order by accessible name on every route (start: Topic, Reading level, Prior knowledge, Pace, Teacher (optional), 16+ checkbox, Start session; session: Resume, Restart, Question, Ask, Resume lesson at 3100 ms, Generate notes, source link, Share this note, Report text, Report, Pause lesson, Resume lesson — T85 leads with the ready player's Resume and Restart and unmounts Build lesson, which moves to the not-built case; notes: source link; player: Resume, Restart, sunElevationDeg (deg) slider), Shift+Tab reverses the order, and Tab past the last control moves focus off it; a focusable scrollable `pre` is Chromium's text region and is logged outside the control list. Every control's computed focus style is `solid 2px` outline with `box-shadow: none`; the gate is outline-width not 0 and outline-style not none, or box-shadow not none. Every interactive control is at least 24x24 CSS px (the AA 2.5.8 gate, `P6-a11y-targets`), and the count also reaching 44x44 is printed as an observation, never asserted. `scrollWidth <= clientWidth` holds on document and body for all four routes at 640x360 and the three learner routes at 320x640; the printed 320 values are `scrollWidth === clientWidth === 320` for `/start`, `/sessions/[sessionId]` and `/notes/[noteId]`, so the reflow assertion is non-vacuous and no CSS change was needed (`P6-a11y-reflow-finding`). The injected 1.4.12 text-spacing style (line-height 1.5, paragraph spacing 2em, letter-spacing 0.12em, word-spacing 0.16em; test-only, never shipped) clips no text container on the three learner routes (max overflow 0 across 12, 30 and 14 containers; T85's ready player raises the session count to 34 with max overflow 0). Under emulated `prefers-reduced-motion: reduce`, `document.getAnimations()` has length 0, no element has a non-zero transition or animation duration, and no route contains an audio element; both are recorded as not-yet-applicable and neither is marked passed (`P6-a11y-motion-captions`). On `/player` the narration sentence is visible text with 16 px computed size and a non-zero box; on the session route the transcript entry is visible text (16 px, non-zero box) with no `aria-hidden` ancestor. Contrast is computed in-page from resolved computed colour and background and printed as evidence only: minimum normal-text ratios were `/start` 6.78:1, `/sessions/[sessionId]` 6.65:1, `/notes/[noteId]` 7.32:1 and `/player` 17.93:1; the disabled `Start session` control composites to 3.00:1 and the disabled `Ask` to 4.53:1 at opacity 0.6, and no non-disabled reduced-opacity text exists; no row is ticked by the script.

### Human sign-off register (T76, P6-a11y-register)

Closed by the human only; no agent writes in the signature or date column and no existing status value changes. One row per `requires human sign-off` item in the WCAG 2.2 AA evidence table above.

| Item | Surface | Automated evidence that now exists | Human signature | Date |
| --- | --- | --- | --- | --- |
| 1.4.1 Use of Color | All four routes | T76 computed focus ring and token colour/contrast evidence printed; the rendered colour-distinction judgement remains the human's. | | |
| 1.4.3 Contrast (Minimum) | All four routes | T76 prints minimum normal-text contrast per route (6.65:1 to 17.93:1) and disabled composites (3.00:1, 4.53:1); no threshold asserted, no row ticked. | | |
| 1.4.11 Non-text Contrast | All four routes | T76 asserts a computed solid 2 px focus indicator on every control; control-boundary rendering remains the human's check. | | |
| 2.4.6 Headings and Labels | All four routes | T76 Tab order by accessible name per route plus the existing jsdom heading/label tests; whether the wording is adequate remains the human's judgement. | | |
| 2.4.7 Focus Visible | All four routes | T76 focuses every control with Tab and asserts computed outline-width not 0 and outline-style not none (solid 2 px, box-shadow none). | | |
| 2.5.8 Target Size (Minimum) | All four routes at 1280x720, 375x812, 640x360 and learner routes at 320x640 | T76 asserts every interactive control's bounding box is at least 24x24 CSS px; 44x44 counts are printed only. | | |
| 3.2.2 On Input | `/player` | T76 Tab reaches the sunElevationDeg slider and shows its focus ring; existing player state tests prove the write; context-change review remains human. | | |
| 3.3.1 Error Identification | `/player` | Existing player error-text test plus T76 text contrast evidence; wording review remains human. | | |
| T53 focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | `/start` | T76 focus outline on every start control; normal-text minimum 6.78:1, disabled Start session composite 3.00:1 at opacity 0.6. | | |
| T53 error identification wording (3.3.1) | `/start` | Existing jsdom alert tests cover the codes; T76 does not render the alert state; wording review remains human. | | |
| T54A focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | `/sessions/[sessionId]` | T76 focus outline on every session control; normal-text minimum 6.65:1, disabled Ask composite 4.53:1 at opacity 0.6. | | |
| T54A error identification wording (3.3.1) | `/sessions/[sessionId]` | Existing jsdom alert tests cover the codes; T76 does not render the alert state; wording review remains human. | | |
| T54B focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | `/notes/[noteId]` | T76 focus outline on the source link; normal-text minimum 7.32:1 on the loaded note; share error/loading alerts remain existing tests. | | |
| T54B error identification wording (3.3.1) | `/notes/[noteId]` | Existing share alert tests cover the codes; T76 does not render the error state; wording review remains human. | | |
| T59 new-state contrast (disabled submit, status/alert) | `/start` | T76 disabled submit composite 3.00:1 at opacity 0.6 and normal-text minimum 6.78:1; status/alert visual distinction remains human. | | |
| T60 new-state contrast (transcript entry, note document block, moderation state) | `/sessions/[sessionId]` | T76 contrast evidence includes transcript entry and note document text (normal minimum 6.65:1); rendered visual distinction remains human. | | |
| T61 new-state contrast (loading state, error alert) | `/notes/[noteId]` | T76 loaded-note normal-text minimum 7.32:1; loading and error alert states remain in existing note-layout tests; visual distinction remains human. | | |
| T55 focus visible and contrast (2.4.7, 1.4.3, 1.4.11) | `/sessions/[sessionId]` | T76 focus outline on Report text, Report, Pause lesson and Resume lesson; normal-text minimum 6.65:1. | | |
| T55 error identification wording (3.3.1) | `/sessions/[sessionId]` | Existing jsdom alert tests cover the codes; T76 does not render the alert state; wording review remains human. | | |

## 20  Security posture

| **Threat** | **Control** |
| --- | --- |
| Injection via retrieved content | evidence is a data block; tools are allowlisted; no instruction interpolation |
| Model output as executable | primitives only; no HTML, ever |
| SSRF on search/fetch | live platform boundary test forbids raw fetch-family calls (`fetch(`, node-fetch, https.request, http.request, axios) outside the platform module; tested but unwired guard in `apps/server/src/platform/http/allowlist.ts` and `apps/server/src/platform/http/guarded-fetch.ts` (https-only scheme, explicit deny-by-default host allowlist, private/loopback/link-local/reserved IPv4 and IPv6 ranges plus unwrapped IPv4-mapped IPv6 blocked, manual redirects re-validated hop by hop for at most 3 hops, one 10 000 ms default timeout via AbortSignal with the fetch implementation injected) has no production caller until the first real provider adapter (ADR 0020) |
| Secret exposure | server-side only; no NEXT_PUBLIC_*_API_KEY; one logger correlation id with method/route/status/duration only; source allowlist scan for `*_API_KEY` and `NEXT_PUBLIC_*_API_KEY` in the test job (no `.next` exists there, so no built-bundle grep) proves absence only while no provider adapter exists (ADR 0020) |
| Cost exhaustion | $0.75 per-session ceiling across all artefact kinds; shared pre-provider-call guard with `COST_CEILING_REACHED` refusal; rate limits (60 GET/min, 10 POST/min per route per IP); hard stops; ledger (ADR 0020) |
| Cross-session access | no authentication, no accounts and no cross-session ownership: UUIDs are bearer capabilities; rate limits are availability and cost protection, not authorization (P6-no-auth, ADR 0020) |
| Oversized or slow requests | 64 KiB body limit (`PAYLOAD_TOO_LARGE`, 413); 15 s request and handler timeout (`REQUEST_TIMEOUT`, 408); 10 s connection timeout; SSE build-events route exempt from request, handler and connection timeouts but bounded by its 5-minute stream deadline (ADR 0020) |
| Request flood | per-route and per-IP in-memory rate limit: 60 GET/min and 10 POST/min (`RATE_LIMITED`, 429); `Retry-After` and the standard API envelope (ADR 0020) |
| Moderation false positives | ladder, reversibility, sensitivity profile, human-only permanent removal |
| Supply chain | pinned deps, lockfile, advisory checks, dependency budget |

**P6 hardening boundary (P6-no-auth, P6-boundary, ADR 0020).** P6 is a no-authentication phase: it claims no authentication, no accounts and no cross-session ownership. Session and note UUIDs are bearer capabilities; rate limits are availability and cost protection, not authorization. The earlier `unguessable ids; ownership check on every read and write` claim is withdrawn: no ownership check exists to claim. A future auth decision belongs to P7 or a separately signed phase and would touch every route and UI. P6 is controls, measurements and records, not new product capability: the edge behaviours it changes are 413 over-size, 429 over-rate, request timeout, cost-ceiling refusal, expired-session 404 and purge deletion.

**HTTP limits and rate-limit shape (P6-limits).** Fastify gets explicit limits with production defaults in code: body limit 64 KiB (`PAYLOAD_TOO_LARGE`, 413), request and handler timeout 15 s (`REQUEST_TIMEOUT`, 408), and connection timeout 10 s. The SSE build-events route is exempt from the request, handler and idle connection timeouts (Node's socket idle timer is disarmed on that connection only) but bounded by its own 5-minute `sseMaxMs` stream deadline, which ends the hijacked connection and aborts the poll loop without writing a synthetic build-event frame. Rate limits are per route and per IP in memory: 60 GET/min and 10 POST/min (`RATE_LIMITED`, 429), returning `Retry-After` and the standard API envelope. Fastify's own `FST_ERR_*` bodies are never surfaced: one shared error handler maps thrown Fastify or plugin errors to `{ error: { code, message, requestId, retryable } }`, with the three codes above added without a contract change (the error-code schema is pattern-only); an unknown route keeps Fastify's default 404 body and is outside these limit codes. `@fastify/rate-limit` is the implementation — the same first-party family as `@fastify/cors` — and is configured per route. The limit configuration is injected into `buildApp` so tests pass generous limits rather than switching the check off, and at least one test exercises the production defaults; no environment variable changes or disables a limit. `trustProxy` stays off until P7 configures the edge; P7 must add edge enforcement too, with the in-app values as the contract. In-memory-per-process rate limiting is a recorded limitation for any future multi-instance deployment: buckets reset on restart and are not shared between instances.

**Log policy (P6-log).** Fastify keeps `logger: false`; a hand-rolled `apps/server/src/logging.ts` writes one newline-terminated JSON object per call. The factory takes `sink` and `now` as constructor parameters, defaulting to `process.stdout.write` and `() => new Date()`; there is no `LOG_LEVEL` or other environment variable, and no new dependency. A request line has exactly eight keys — `level`, `msg`, `time`, `requestId`, `method`, `route`, `status`, `durationMs` — and nothing else is accepted by the logger's type. `route` is `request.routeOptions.url`, the pattern, never `request.url`, because a query string can carry anything; an unmatched 404 logs an empty route and still carries all eight keys. `requestId` is `request.id`, the same value the API error envelope carries as `error.requestId`, proved by a test asserting equality for the same failing request. Learner text, topic text, generated content, a 400 body's echoed text, query strings, headers and any key never appear in a log, proved by sentinel tests through the real logger and the `onResponse` hook. No `console.*` call remains in `apps/server/src` non-test code; the two startup messages in `index.ts` go through the logger, and source scans with positive controls enforce this, forbid server key literals, provider-key reads and `sk-` literals, and restrict web non-test environment reads to `NEXT_PUBLIC_API_BASE_URL`. With no provider adapter, the key scan proves absence in source only — a live control today, not evidence about a future adapter or a built bundle (the test job has no `.next`).

**SSRF split (P6-ssrf).** The outbound guard is two modules inside the platform module: the pure validator `apps/server/src/platform/http/allowlist.ts` (`validateOutboundUrl` and `validateResolvedAddresses`; https only with every other scheme named, an explicit deny-by-default host allowlist matched case-insensitively and exactly with no suffix or wildcard matching, literal IP hosts range-checked directly, ten IPv4 ranges and five IPv6 ranges blocked with IPv4-mapped IPv6 unwrapped and checked as IPv4, hand-written IPv6 parsing because `node:net` is forbidden under `platform/`) and `apps/server/src/platform/http/guarded-fetch.ts` (`guardedFetch` calls an injected fetch with `redirect: 'manual'`, resolves each 3xx `Location` against the current URL and re-validates it hop by hop, follows at most 3 redirects and refuses a longer chain naming the count or a failing hop naming its index, and applies one outbound timeout, 10 000 ms by default, via an AbortSignal returned as a typed timeout refusal). The platform boundary test is extended so the raw-fetch rule catches fetch-family calls (`fetch(`, node-fetch, https.request, http.request, axios) in non-test source outside `platform/`, with a positive control, while the existing forbidden `node:net`, `node:http`, `node:https` and `node:fs` import rule under `platform/` is unchanged. The guard is tested but has no production caller until the first real provider adapter: an unwired pin test asserts nothing under `apps/server/src` outside `platform/` imports either module, the recorded deferral of DoD item 2 met as a live boundary control plus a tested but unwired guard (ADR 0020).

### 20.1  Moderation contract vocabulary (T41, ADR 0019)

The closed kind set `profanity`, `harassment`, `sexual_content`, `self_harm`, `off_topic` and severity set `low`, `medium`, `high` are **adopted by instruction**: §20 and ADR 0011 named no signal kinds or severity levels. Levels are `clear`, `warned`, `muted`, `paused`; actions are `none`, `warn`, `mute`, `pause` — no `remove` action and no `removed` level, because permanent removal remains human-only and unavailable in the contract (AGENTS.md §1.2 invariant 11, ADR 0011). The detector emits only `kind`, `severity` and `detectorVersion` in a strict object: no media, audio, video, frames, image, dataUrl, base64, url, transcript, text or rawText field exists, and `detectorVersion` matches `^[A-Za-z0-9._-]{1,32}$` so it cannot carry a data URL or prose. `reversible` is the literal `true`, so an autonomous irreversible decision is unrepresentable. No severity ordering lives in the contract; the ladder (T50) owns transitions and any ordering rule. The ladder table, sensitivity rule, two kind rules and runtime export `decide` are recorded in §14.

## 21  Deployment evolution

| **Stage** | **Shape** |
| --- | --- |
| Development | local: web, server, Postgres in Docker, Cloudflare Tunnel for sharing |
| First public release | free-tier container host + free-tier managed Postgres + CDN |
| First real users | paid containers, object storage, monitoring |
| Growth | queue service, object store, managed media, possible render workers |

Kubernetes, multi-region, and self-hosted models are **not** on the roadmap. They are options if measured need appears, behind an ADR.

## 22  ADR index

| **#** | **Decision** |
| --- | --- |
| 0001 | Open-source licence (Apache-2.0) |
| 0002 | Modular monolith over microservices |
| 0003 | The timeline resolver is a pure function with an injected clock |
| 0004 | Lesson is data: versioned cue sheets, not runtime improvisation |
| 0005 | Authoring-time grounding via immutable evidence packets |
| 0006 | Closed primitive registry with per-primitive validators |
| 0007 | Coordinate and unit convention (metres, right-handed, +Y up, −Z forward, quaternion [x,y,z,w]) |
| 0008 | Provider-neutral ports with mandatory mocks |
| 0009 | TypeScript application, Python evaluation harness |
| 0010 | 16+ age gate with audience profile as a first-class parameter |
| 0011 | Moderation ladder: autonomous warn/mute, human-only removal |
| 0012 | No video export; notes are the shareable artefact |
| 0013 | Character policy: public domain, historical, original only |
| 0014 | PostgreSQL as the single durable store; pgvector in V2 |
| 0015 | SceneObject and LightSpec carry identity only in P1 |
| 0016 | Cue params are a discriminated union keyed on the primitive id |
| 0018 | SceneBrief carries the words the teacher says |
| 0019 | P4 contract set |
| 0020 | P6 hardening boundary |
| 0021 | Real provider seam |
| 0022 | Sequenced lesson time |

## 23  Change control

Any change to the following requires this document and an ADR in the same pull request:

- module boundaries or the pipeline order

- a public contract (EvidencePacket, LessonPlan, CueSheet, PrimitiveId, HTTP shapes)

- the coordinate convention or units

- provider topology (direct provider call vs proxied)

- retention, privacy, or moderation autonomy

- an evaluation gate or its threshold

- a new primitive, persona model, or venue model

Stale architecture documentation is a defect, not backlog.

# 0019 — P4 contract set

- **Status:** Accepted
- **Date:** 2026-12-16
- **Supersedes:** —

## Context

[ROADMAP.md](../ROADMAP.md) P4's frozen decision `P4-contracts` requires one contract ADR covering eight schemas — `TeacherView`, `AgeGateAcceptance`, `ConsentView`, `TutorQuestion`, `TutorAnswer`, `NoteArtifact`, `ModerationSignal` and `ModerationDecision` — with no change to any P1, P2 or P3 shape. The P4 phase completes the learner loop after playback: grounded questions, source-cited notes, audience-aware content, reversible moderation and the 16+ gate ([ROADMAP.md](../ROADMAP.md) P4).

The sources fix parts of the set before any schema is written:

- [TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) §13 defines the `teachers` row as `id, display_name, archetype, voice_id, register_by_age jsonb, style, avatar_ref`, and the `consents` row as `id, subject_id, purpose, version, granted_at, withdrawn_at`.
- §7 defines `AudienceProfile` with the single closed band `ageBand: "16+"` ([ADR 0010](0010-age-gate-and-audience-profile.md)); `P4-personas` resolves OPEN-3 to three original personas (`teacher.maya`, `teacher.sol`, `teacher.nia`) and keeps `voiceId` a logical label with no real TTS voice in P4.
- `P4-dod-5` makes the gate server-authoritative on the entry route, requires an explicit `ageGateAccepted: true` and states that this is an attestation gate, not age verification.
- `P4-transport` defines `TutorQuestion` as `{ text, atMs }` on one HTTPS JSON turn; `P4-dod-1` and `P4-dod-2` require a non-empty `groundedClaimIds` list whose ids resolve in the lesson's packet, a typed refusal otherwise, and a resume directive `{ atMs }` bounded to `[0, lessonDurationMs]`. `P4-tables` records that the learner's question text is not persisted.
- `P4-dod-3` and `P4-notes` require `NoteArtifact` to carry structured sections, claims and sources copied from the packet, rendered to deterministic Markdown with `rendered_format`, immutable, with an unresolved citation writing zero note rows.
- `P4-dod-6` and [ADR 0011](0011-moderation-ladder.md) define the moderation ladder as a pure table over state, signal and sensitivity with the closed actions none, warn, mute and pause, every autonomous decision reversible, and no remove action anywhere; permanent removal needs an authenticated human and P4 has no auth.
- `AGENTS.md` §1.2 invariants 1 (model output is intent, not timestamps or code), 5 and 6 (grounding and citation resolution), 10 (no media upload) and 11 (no autonomous permanent punishment); §1.11 (validate at every trust boundary); `P4-prompt-injection` (learner text is data, never instructions).

## Options considered

- **Eight separate ADRs** — rejected. `P4-contracts` says one ADR for the set, the schemas share one trust-boundary rule (all untrusted input and model output parsed by zod at the edge), and splitting them would repeat the same strictness and citation-resolution rationale eight times.
- **Fold the new contracts into the existing §7/§13 schemas** — rejected. `P4-contracts` forbids changing any P1, P2 or P3 shape, and the new views are distinct boundaries: a persona is not an audience profile, and a consent row is not a session view.
- **Non-strict schemas for forward compatibility** — rejected. Every untrusted boundary in this repository is parsed with zod ([AGENTS.md](../../AGENTS.md) §1.11); a loose schema lets an unknown field reach the renderer or a stored row. All eight schemas are strict.
- **A boolean-coerced age gate (`z.boolean()`, `z.coerce.boolean()`, truthiness)** — rejected. `P4-dod-5` requires an explicit `ageGateAccepted: true`; truthiness would let `"false"` or `1` satisfy a gate that is deliberate.
- **Model a `remove` moderation action for completeness** — rejected. `AGENTS.md` §1.2 invariant 11 and `P4-dod-6` forbid autonomous permanent removal, and with no auth in P4 no human path exists either; an action in the contract that no route can honour is a hole waiting to be called.
- **Treat the age gate as verified age or a stored date of birth** — rejected. `P4-dod-5` calls it an attestation; no source asks for identity documents or a birthday.

## Decision

One strict zod schema per view in `packages/contracts`, with all eight named below. None is nested into an existing P1, P2 or P3 schema, and no existing schema is changed.

| Schema | For | Anchored in |
| --- | --- | --- |
| `TeacherView` | The API view of a `teachers` row: `id`, `displayName`, `archetype`, `voiceId`, `registerByAge` keyed by the closed `"16+"` band, `style`, `avatarRef`. Strict at both levels. `voiceId` is a logical label in P4. Distinct from `AudienceProfile` (who performs the lesson vs. who it is for). | §7, §13, `P4-personas`, `P4-teacher-id` |
| `AgeGateAcceptance` | The request attestation: exactly `{ ageGateAccepted: true }`. `z.literal(true)`, strict: `false`, `"true"`, `1`, a missing key and an unknown key all fail. It is an attestation, not age verification. | `P4-dod-5` |
| `ConsentView` | The `consents` row view: `subjectId` uuid, `purpose: 'age_gate'`, `version: '1'`, `grantedAt` ISO datetime. Strict. | §13, `P4-dod-5` |
| `TutorQuestion` | The learner's question turn: `{ text, atMs }`, with `text` untrusted data and never instructions; the question text is not persisted. Strict. | `P4-transport`, `P4-tables`, `P4-prompt-injection`, `AGENTS.md` §1.2 invariant 10 |
| `TutorAnswer` | The grounded answer: a typed refusal or an answer carrying a non-empty `groundedClaimIds` list, every id resolving in the lesson's packet, plus a resume directive `{ atMs }` bounded to `[0, lessonDurationMs]`; the server echoes and validates the client's paused instant. Strict. | `P4-dod-1`, `P4-dod-2`, `P4-transport` |
| `NoteArtifact` | The end artefact: structured sections, claims and cited sources copied from the packet, rendered to deterministic Markdown with `rendered_format`, immutable; an unresolved citation writes zero note rows and zero ledger rows; model text escaped by the renderer. Strict. | `P4-dod-3`, `P4-notes`, `AGENTS.md` §1.2 invariant 7 |
| `ModerationSignal` | The signal the server accepts, with no media field or upload: the client sends a signal, never media. Strict. | `P4-dod-6`, `AGENTS.md` §1.2 invariant 10, §13 `moderation_events` |
| `ModerationDecision` | The ladder's output: the closed actions `none`, `warn`, `mute`, `pause`, always `reversible: true`, and **no `remove` action**; permanent removal is human-only and out of scope until auth exists. Strict. | `P4-dod-6`, [ADR 0011](0011-moderation-ladder.md), `AGENTS.md` §1.2 invariant 11 |

All eight schemas are strict. Model output and request bodies are parsed at the boundary; a shape that fails parse is refused, never patched.

**T39 ships the first three schemas** — `TeacherViewSchema` in `packages/contracts/src/teacher.ts` and `AgeGateAcceptanceSchema` plus `ConsentViewSchema` in `packages/contracts/src/consent.ts`, re-exported from `packages/contracts/src/index.ts`. `TutorQuestion`, `TutorAnswer`, `NoteArtifact`, `ModerationSignal` and `ModerationDecision` are added under this ADR by T40 and T41. No migration, route, seed or dependency is part of T39: the `teachers` and `consents` tables arrive with the P4 migration (T42), `teachers` is seeded in T44, and the gate is enforced on the entry route in T45.

No P1, P2 or P3 shape changes: `LessonPlan`, `AudienceProfile`, `SceneBrief`, `SceneSpec`, `CueSheet`, `LessonView`, `SessionView` and `BuildEventView` are untouched.

## Consequences

### Positive

- The age gate cannot be satisfied by a truthy value, and the consent row's purpose and version are literals rather than free strings.
- A teacher persona's register is closed to the 16+ band in the contract, matching §7's single closed band.
- The moderation contract cannot express an autonomous removal, so the ladder route cannot be wired to one by accident.
- One ADR names all eight shapes, so T40/T41 implement against a recorded decision rather than re-deriving it.
- No existing schema changes, so no fixture, migration or stored row is disturbed.

### Negative

- The `teachers` schema keeps `archetype` and `style` as non-empty strings, so the schema cannot enforce the three-persona set or tone rules; validation of those values belongs to the seeds and the review that approves the register paragraphs.
- `ConsentView` omits `withdrawn_at` even though the `consents` table has the column; withdrawal is not a P4 flow.
- `registerByAge` is a keyed object of one band today, which is slightly more ceremony than a single string; it follows §13's `register_by_age jsonb` column so the persisted and API shapes do not diverge.
- Five of the eight schemas exist only as this decision until T40/T41, so a reader of the code before then finds three of the eight.

## Open questions

- **Archetype taxonomy.** Whether `archetype` should be a closed enum of the three `P4-personas` values is not specified by any source; T39 keeps it a non-empty string.
- **Persona register wording and tone rules.** `P4-personas` says the register paragraphs and tone rules are drafted in T44 and need TJ's approval on that pull request; agents may draft but not finalise. The wording is therefore open.
- **Teacher id format.** `P4-personas` names `teacher.maya`, `teacher.sol` and `teacher.nia`, but no source states whether the id shape is schema-enforced; T39 requires a non-empty string only.
- **Tutor answer length bounds.** No source fixes a maximum or minimum length for `TutorAnswer` text or a `TutorQuestion` text limit; T40 must decide or record it.
- **Note section shape.** `P4-dod-3` requires structured sections, claims and sources, but no source names the section kinds, count or field names.
- **Moderation severity scale and signal fields.** `P4-dod-6` names state, signal and sensitivity as inputs and the closed action set, but no source fixes the signal categories or a severity/level scale; `moderation_events.level` exists in §13 without a vocabulary.
- **Consent withdrawal.** The `consents` table carries `withdrawn_at` but no P4 decision describes a withdrawal flow or whether `ConsentView` should expose it.
- **Exact field set of the five deferred schemas.** This ADR records their purpose and constraints from the frozen decisions; T40/T41 will pin the fields against §13's columns and the frozen decisions, and must record any gap as an open question rather than inventing one.

## Revisit if

Any of the three shipped schemas needs a new band, an archetype enum or a purpose beyond `age_gate`; a real TTS voice vendor is signed and `voiceId` stops being a logical label; P4 gains auth and a human-only removal path exists; or T40/T41 finds a frozen decision that contradicts a shape recorded here.

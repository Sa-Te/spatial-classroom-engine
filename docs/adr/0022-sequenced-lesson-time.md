# 0022 — Sequenced lesson time

- **Status:** Accepted
- **Date:** 2027-01-01
- **Supersedes:** —

## Context

`P4-tutor-duration` ([ROADMAP.md](../ROADMAP.md), P4 frozen decisions, human 2026-12-16) froze `lessonDurationMs` — the bound `runTutor` and the question route apply to a resume instant — as the **maximum, over the lesson's scenes, of that scene's resolved `timeline.durationMs`**. Its own reasoning says why: "a resume instant belongs to one scene's timeline; summing scenes would invent a sequential-timeline model that nothing implements." At P4 that was true. Nothing in P4 placed scenes on one axis: the browser played one stored cue sheet at a time, and no consumer needed a lesson-global instant.

P6W (`P6W-atms`, [ROADMAP.md](../ROADMAP.md) P6W frozen decisions, human 2027-01-01) signs a learner flow in the browser whose objective includes playing a stored lesson **scene by scene** and asking a grounded question at the paused instant. A sequenced player has one lesson clock and one global instant: scene 2 starts where scene 1 ends. The moment a learner pauses in a later scene and asks, that instant is larger than the maximum of the per-scene durations and is inside the sum of them. Under the P4 bound the question is refused `TUTOR_RESUME_OUT_OF_RANGE` ([TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) §7, `P4-tutor-codes`) — a correct refusal produced by a bound that no longer describes playback.

The gap is not a validator defect, so it cannot be fixed by loosening a check. It is a decision P4 explicitly deferred: whether lesson time is sequential. P6W implements it, so P6W amends the frozen P4 row rather than discovering a bug in it.

[ADR 0004](0004-lesson-is-data.md) is the constraint underneath: the lesson is a versioned, replayable artefact. Whatever lesson time is, replays of a stored lesson must resolve identically from stored data alone. The governing invariants in [AGENTS.md](../../AGENTS.md) §1.2 are unchanged: the AI composes and does not perform (1), the lesson is data (2), and the timeline resolver is pure with the clock injected (3). The sequenced playlist at T80 is pure for the same reason: the resolver and the player hold no clock of their own.

## Options considered

- **Global sequenced lesson time — the sum of the scene durations.** One lesson axis: each scene's resolved `timeline.durationMs` is its own length, scenes are laid end to end in stored order, so the global instant is the sum and a scene starts at the cumulative offset of the scenes before it. Chosen.
- **Scene-local time, with scene identity added to the tutor contract.** Ask, resume and refusals would carry `{ sceneId, atMs }` — the instant within one scene — and the bound would stay per-scene. Rejected: it changes a public contract (`TutorQuestion`, `TutorAnswer.resume` and the question route body) for a property the product does not want. A learner who resumes a lesson resumes the lesson, not a scene, so a scene-local resume instant is a shape the UI would have to re-aggregate into a lesson instant at every call site. `P4-contracts` forbids P1–P3 shape changes, and P4's own contracts would change too; this ADR exists so no contract changes at all.
- **Keep the maximum and cap the learner's pause at the first scene's end.** Rejected: a paused instant at minute 6 of a seven-scene lesson is a legal learner state, and refusing the question there is the defect this ADR removes, not a workaround for it.

`P6W-geometry` and `P6W-playlist` record the same phase's layout and playlist decisions and are not re-decided here.

## Decision

Lesson time is sequenced. The **global lesson instant** of a stored lesson is the **sum, in stored scene order, of each scene's resolved `timeline.durationMs`**: every scene is resolved by the one resolver [ADR 0003](0003-pure-timeline-resolver.md) signed, each scene starts at `0` in its own timeline, and the lesson places the scenes end to end at cumulative offsets. No scene's duration is re-derived from `LessonPlan.durationTargetSec`, which stays a target and never a truth (`P4-tutor-duration`).

- **`P4-tutor-duration` is superseded** by this decision and the amendment is recorded in place in [ROADMAP.md](../ROADMAP.md): the P6W amendment text was appended to the frozen row at line-level rather than the row being rewritten, so the P4 reasoning stands in the record and the superseding decision stands beside it.
- **The server's tutor bound changes to the sum** (`T81`): the question route derives `lessonDurationMs` as the sum of the per-scene resolved `timeline.durationMs` and the `[0, lessonDurationMs]` check in `runTutor` keeps its rule — refused, never clamped (`P4-tutor-codes`). The server's bound and the client's playlist agree on that same sum, and `P6W-atms` requires that agreement: a client that plays a global instant the server refuses is exactly the failure this decision prevents.
- **No contract shape changes.** `TutorQuestion`, `TutorAnswer`, `LessonPlan`, `SceneSpec` and `CueSheet` are untouched. The change is the number the route supplies to an existing bound.
- **T81 implements it; this ADR does not claim it done.** T80 (the stored-lesson read and the pure playlist in `packages/timeline`) and T81 (the sequenced tutor bound) are tasks of P6W and land as their own changes. Until T81 lands, the shipped route still computes the maximum and this ADR records the agreed target, not a shipped fact.
- **The playlist is pure.** `buildLessonPlaylist(lesson)` and `locateLessonInstant(playlist, atMs)` (`P6W-playlist`) map each scene's utterances to `UtteranceMeasurement` records (text dropped, keyed by `utteranceId`), resolve each cue sheet, and carry `startMs`, `endMs` and `durationMs` per scene with cumulative offsets. A resolve failure is a named error naming the scene, never a skipped scene: a lesson whose later scene silently vanished would shift every later instant and make the sequenced axis a lie.

## Consequences

### Positive

- One lesson axis matches what a learner experiences: a stored lesson plays from the start to the end, so one global instant identifies a position in the lesson, and the pause, the question, the resume link and the player clock all speak the same number.
- The tutor bound no longer refuses a legal paused instant in a later scene, which was the concrete failure `P6W-atms` names (`TUTOR_RESUME_OUT_OF_RANGE`).
- No public contract change: the fix is a number, not a shape, so `P4-contracts` stays intact and no client re-aggregation is needed.
- The sequenced sum is computed from stored data by the same pure resolver the player uses, so server and client agree by construction rather than by two formulas staying in step.
- A replay of an old lesson keeps its total: the total is derived from the stored scenes by the pure resolver [ADR 0003](0003-pure-timeline-resolver.md), which reads no clock and no randomness, and a stored lesson is immutable [ADR 0004](0004-lesson-is-data.md), so replaying an old stored lesson yields the same sum and the same global instants for every one of its scenes — no re-authoring and no re-measurement can shift a recorded lesson's instants.

### Negative

- A frozen P4 decision is amended. `P4-tutor-duration` said summing scenes "would invent a sequential-timeline model that nothing implements"; it is now implemented, and the row carries the supersession rather than the P4 text being quietly rewritten. Readers of P4 must reach the amendment to know the bound in force.
- The client playlist and the server route now each compute a sum and must agree on it (`P6W-atms`, `T81`). Until both are sequenced — T81 for the server, T80 for the playlist — the two disagree in exactly the window this ADR describes.
- A lesson's length now depends on all its scenes resolving. One unresolvable scene is a named error for the whole playlist rather than one missing scene, so a partially broken lesson cannot be played at all; that is intended and is a stricter failure than a per-scene duration would be.

### Revisit if

- A resume or question payload is ever required to identify a scene, which would reopen the rejected scene-local option and its contract change.
- A stored lesson gains a scene order that is not the stored array order (for example a reordering UI), because the sum-of-durations decision assumes stored order is playback order.
- A lesson's total is ever stored rather than computed, because `P4-tutor-duration`'s reasoning — a bound that drifts from playback — would become live again.
- `T81` finds the sum and the client playlist cannot be made to agree on one computation, which would mean the playlist belongs in `packages/contracts` or the bound belongs in a single shared function instead.
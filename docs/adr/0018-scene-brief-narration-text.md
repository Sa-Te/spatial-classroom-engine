# 0018 — SceneBrief carries the words the teacher says

- **Status:** Accepted
- **Date:** 2026-12-05
- **Supersedes:** —

## Context

[TECHNICAL_DESIGN.md](../TECHNICAL_DESIGN.md) §7 defines `SceneBrief` as authoring intent — one idea, the evidence that grounds it, an optional participation mode and a duration target — and carries no field for the words the teacher actually says. T23 must hand the composer enough to describe a scene, and T23B must anchor cues to spoken words; both need the narration at brief level, before a cue sheet exists. §7 has no narration field, so this record is the decision that adds one.

The field is **adopted by instruction**: the human directing T23 required it, and this ADR records the change rather than reconstructing a §7 that never had the field.

## Options considered

- **Derive the narration from `idea`** — rejected. `idea` is a learning objective ("Closer to the Sun does not mean warmer"), not prose a narrator can read; using it as speech would produce a lecture title, not a lesson.
- **Add narration at cue-sheet authoring time (T23B)** — rejected. The director needs the words to anchor each cue to a word index, and a scene must be describable before it has cues. Putting the words on the cue sheet would also blur the boundary between "what the scene is" and "when each cue lands".
- **Add `narrationText` as an optional field** — rejected. A scene with no words cannot be performed, so optionality would move a required fact into a runtime fallback and invite silent scenes.
- **Add `narrationText: z.string().min(1)` as a required field** — chosen.

## Decision

`SceneBriefSchema` gains `narrationText: z.string().min(1)`. Every scene brief carries the prose the teacher speaks; an empty string and a missing field are both rejected at parse. The composer passes the text in its request, and T23B anchors cues to the words it contains.

`LessonPlanSchema.schemaVersion` stays `1`. No plan is persisted yet — `lessons.plan` is written by the lesson builder at T25 — so no stored plan can exist in the old shape and no migration is owed today.

## Consequences

### Positive

- A brief is complete enough to compose and to direct: the idea, the evidence, the participation and the spoken words travel together.
- The narration is authored at the same time as the idea, so a scene cannot be planned without prose.
- The rule is enforced at the trust boundary: model output missing or emptying the field fails `LessonPlanSchema` before any scene is composed.

### Negative

- The planner now writes and returns more text per brief, so the plan response is larger.
- `idea` and `narrationText` can drift — a model can state one idea and narrate another — and no schema can detect that. The director must anchor to the words actually stored; a semantic check, if wanted, is a validator question.
- The plan fixture in `plan.test.ts` had to change, which is the disclosed cost of a required field.
- The field is adopted by instruction, not derived from a design decision recorded earlier, so this ADR is the only record of why §7 changed.

### Open questions

- Whether `narrationText` should later move to `UtteranceScript.text`, and whether a brief legitimately carries more than one utterance, is a T23B/P3 decision. Today one brief carries one narration string.

### Revisit if

A persisted `LessonPlan` exists and the field changes shape, or a lesson is composed without narration because the teaching mode stops requiring speech.

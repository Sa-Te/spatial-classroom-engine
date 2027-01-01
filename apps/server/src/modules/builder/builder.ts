import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { AudienceProfileSchema, type CueSheet, type SceneSpec } from '@sce/contracts';
import { buildSceneGraph } from '@sce/scene/graph';

import * as schema from '../../db/schema.js';
import { runComposer, type ComposerLlm } from '../composer/compose.js';
import { checkSessionBudget, PER_SESSION_COST_CEILING_USD } from '../cost/budget.js';
import { recordCost } from '../cost/ledger.js';
import {
  runDirector,
  type DirectorLlm,
  type DirectorTts,
  type DirectorUtterance,
} from '../director/direct.js';
import { runPlanner, type PlannerLlm } from '../planner/plan.js';
import { runResearch, type ResearchLlm } from '../research/research.js';
import type { NotesLlm } from '../notes/notes.js';
import type { TutorLlm } from '../tutor/tutor.js';
import { validateScene } from '../validator/validate.js';

type Database = NodePgDatabase<typeof schema>;

export interface BuildDeps {
  readonly db: Database;
  /** The four authoring stages' shared seam plus the tutor and notes routes', passed from app.ts. */
  readonly llm: ResearchLlm & PlannerLlm & ComposerLlm & DirectorLlm & TutorLlm & NotesLlm;
  readonly tts: DirectorTts;
  /** The provider label the composition root selected; every stage carries it to provenance. */
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly voiceId: string;
  readonly now?: () => Date;
}

/** §15's order, with the copy each transition writes. The keys are the states. */
const STAGE_MESSAGES = {
  queued: 'Queued',
  researching: 'Researching sources…',
  planning: 'Building your lesson…',
  composing: 'Designing the scenes…',
  directing: 'Animating the teacher…',
  validating: 'Checking every cue…',
  ready: 'Lesson ready',
} as const;
type BuildState = keyof typeof STAGE_MESSAGES | 'failed';

/** Closed: no provider code may enter the build vocabulary or an event payload. */
type BuildFailureCode =
  | 'RESEARCH_FAILED'
  | 'PLAN_FAILED'
  | 'COMPOSE_FAILED'
  | 'DIRECT_FAILED'
  | 'VALIDATION_FAILED'
  | 'COST_CEILING_REACHED';

interface BuildFailurePayload {
  readonly code: BuildFailureCode;
  readonly message: string;
  readonly sceneId?: string;
  readonly cueId?: string;
  readonly rule?: string;
}

export type BuildResult =
  | { readonly ok: true; readonly lessonId: string; readonly sceneIds: readonly string[] }
  | { readonly ok: false; readonly code: BuildFailureCode; readonly payload: BuildFailurePayload };

interface SceneWork {
  readonly id: string;
  readonly spec: SceneSpec;
  readonly narrationText: string;
}
interface DirectedScene extends SceneWork {
  readonly cueSheet: CueSheet;
  readonly utterance: DirectorUtterance;
  /** The first director call's cost; a repair call's cost is summed onto it. */
  readonly cueSheetCost: string;
}

// Drives queued → ready; the current stage is the unit of failure, so a throw or
// a typed refusal stops the pipeline under that stage's one closed code.
export async function runBuild(sessionId: string, deps: BuildDeps): Promise<BuildResult> {
  const { db, llm, tts, provider, model, promptVersion, voiceId } = deps;
  const clock = deps.now ?? (() => new Date());
  const [row] = await db
    .select({ session: schema.sessions, topic: schema.topics })
    .from(schema.sessions)
    .innerJoin(schema.topics, eq(schema.topics.sessionId, schema.sessions.id))
    .where(eq(schema.sessions.id, sessionId));
  if (row === undefined) throw new Error(`session ${sessionId} has no topic row`);
  // jsonb is `unknown`; a corrupt row throws here, before any stage, not as a fake stage code.
  const audience = AudienceProfileSchema.parse(row.session.audienceProfile);
  const topic = { id: row.topic.id, rawText: row.topic.rawText };

  let stage: BuildFailureCode = 'RESEARCH_FAILED';
  try {
    await recordBuildEvent(db, sessionId, 'queued');
    await recordBuildEvent(db, sessionId, 'researching');
    const researchBudget = await refuseIfOverBudget(db, sessionId);
    if (researchBudget !== null) return researchBudget;
    const research = await runResearch(topic, {
      llm,
      db,
      provider,
      model,
      promptVersion,
      now: clock,
    });
    // The packet row exists, so its id is a real artefact_id; the ledger never
    // invents an id and never prices a call.
    await recordCost(db, {
      sessionId,
      artefactKind: 'evidence_packet',
      artefactId: research.evidencePacketId,
      ...research.provenance,
    });

    stage = 'PLAN_FAILED';
    await recordBuildEvent(db, sessionId, 'planning');
    const planBudget = await refuseIfOverBudget(db, sessionId);
    if (planBudget !== null) return planBudget;
    const planned = await runPlanner(research.packet, audience, {
      llm,
      provider,
      model,
      promptVersion,
    });
    if (!planned.ok) return fail(db, sessionId, stage, planned.refusal.message);
    const [lesson] = await db
      .insert(schema.lessons)
      .values({
        sessionId,
        evidencePacketId: research.evidencePacketId,
        plan: planned.plan,
        status: 'building', // ready_at stays null until validating passes
        durationMs: 0,
        version: sql<number>`(select coalesce(max(${schema.lessons.version}), 0) + 1 from ${schema.lessons} where ${schema.lessons.sessionId} = ${sessionId})`,
      })
      .returning({ id: schema.lessons.id });
    if (lesson === undefined) throw new Error('insert into lessons returned no row');
    // The lesson artefact is the plan the planner produced; bill it only now.
    await recordCost(db, {
      sessionId,
      artefactKind: 'lesson',
      artefactId: lesson.id,
      ...planned.provenance,
    });

    stage = 'COMPOSE_FAILED';
    await recordBuildEvent(db, sessionId, 'composing');
    const composeBudget = await refuseIfOverBudget(db, sessionId);
    if (composeBudget !== null) return composeBudget;
    // runComposer calls the provider once per scene brief, so the stage-entry
    // check alone leaves every brief after the first unchecked. The wrapper
    // re-checks before each brief and throws a private refusal to stop compose.
    const composeProvider: ComposerLlm = llm;
    const checkedComposeLlm: ComposerLlm = {
      async complete(request, schema) {
        const budget = await checkSessionBudget(db, sessionId);
        if (!budget.ok) throw new BudgetRefusal(budget.spentUsd);
        return composeProvider.complete(request, schema);
      },
    };
    const composed = await runComposer(planned.plan, audience, {
      llm: checkedComposeLlm,
      provider,
      model,
      promptVersion,
    });
    if (!composed.ok) return fail(db, sessionId, stage, composed.refusal.message);
    const scenes: SceneWork[] = [];
    for (const [index, spec] of composed.scenes.entries()) {
      const brief = planned.plan.scenes[index];
      if (brief === undefined) throw new Error(`the composer returned scene ${index} unasked`);
      // Each brief's own call cost; the stage total would overcount every row.
      const briefCost = composed.briefCosts[index];
      if (briefCost === undefined)
        throw new Error(`the composer returned no cost for brief ${index}`);
      const [scene] = await db
        .insert(schema.scenes)
        .values({ lessonId: lesson.id, index, idea: brief.idea, cueSheet: null, sceneSpec: spec })
        .returning({ id: schema.scenes.id });
      if (scene === undefined) throw new Error('insert into scenes returned no row');
      scenes.push({ id: scene.id, spec, narrationText: brief.narrationText });
      // One call produced this scene, so its row carries units 1 and that
      // call's own estimatedCost; the rows sum to composed.provenance.
      await recordCost(db, {
        sessionId,
        artefactKind: 'scene_spec',
        artefactId: scene.id,
        provider: composed.provenance.provider,
        model: composed.provenance.model,
        promptVersion: composed.provenance.promptVersion,
        units: 1,
        estimatedCost: briefCost,
      });
    }

    stage = 'DIRECT_FAILED';
    await recordBuildEvent(db, sessionId, 'directing');
    const directed: DirectedScene[] = [];
    for (const scene of scenes) {
      const directBudget = await refuseIfOverBudget(db, sessionId);
      if (directBudget !== null) return directBudget;
      const result = await runDirector(
        { sceneSpec: scene.spec, narrationText: scene.narrationText },
        { llm, tts, provider, model, promptVersion, voiceId },
      );
      if (!result.ok) return fail(db, sessionId, stage, result.refusal.message);
      await db
        .update(schema.scenes)
        .set({ cueSheet: result.cueSheet })
        .where(eq(schema.scenes.id, scene.id));
      await db.insert(schema.utterances).values({
        sceneId: scene.id,
        text: scene.narrationText,
        voiceId,
        // The director's id, so the stored sheet's atWord cues resolve to this row.
        utteranceKey: result.utterance.utteranceId,
        startMs: result.utterance.startMs,
        durationMs: result.utterance.durationMs,
        wordTimings: result.utterance.wordTimings,
      });
      directed.push({
        ...scene,
        cueSheet: result.cueSheet,
        utterance: result.utterance,
        cueSheetCost: result.provenance.estimatedCost,
      });
      // The scene row now carries the sheet, so the cue_sheet artefact exists.
      // TTS wrote an utterance but no ledger row (§13.1, OPEN-1).
      await recordCost(db, {
        sessionId,
        artefactKind: 'cue_sheet',
        artefactId: scene.id,
        ...result.provenance,
      });
    }

    stage = 'VALIDATION_FAILED';
    await recordBuildEvent(db, sessionId, 'validating');
    let durationMs = 0;
    for (const scene of directed) {
      const built = buildSceneGraph(scene.spec);
      if (!built.ok) {
        const rule = built.problems[0]?.code ?? 'SCENE_GRAPH_INVALID';
        const message = `scene '${scene.id}' declares a graph that cannot load`;
        return fail(db, sessionId, stage, message, { sceneId: scene.id, rule });
      }
      const validate = (cueSheet: CueSheet, utterance: DirectorUtterance) =>
        validateScene({
          cueSheet,
          utterances: { [utterance.utteranceId]: utterance },
          graph: built.graph,
          sceneSpec: scene.spec,
          sceneId: scene.id,
        });
      const verdict = validate(scene.cueSheet, scene.utterance);
      let accepted = scene;
      if (!verdict.ok) {
        // One repair for this scene only (`P6V-validate-repair`): the refused
        // sheet and every problem go back to the director verbatim, and the
        // other scenes keep their sheets.
        const repaired = await runDirector(
          {
            sceneSpec: scene.spec,
            narrationText: scene.narrationText,
            repair: {
              refusedCueSheet: scene.cueSheet,
              problems: verdict.refusal.problems.map((problem) => ({
                cueId: problem.cueId,
                rule: problem.rule ?? problem.code,
                message: problem.detail,
              })),
            },
          },
          { llm, tts, provider, model, promptVersion, voiceId },
        );
        if (!repaired.ok) return fail(db, sessionId, stage, repaired.refusal.message);
        // Both calls produced this scene's sheet, so its one cue_sheet row
        // reports two units and the summed cost. Recorded before re-validation:
        // a second refusal still spent the call (`P6V-validate-repair-accounting`).
        await db
          .update(schema.costEntries)
          .set({
            units: 2,
            estimatedCost: sumCostStrings(scene.cueSheetCost, repaired.provenance.estimatedCost),
          })
          .where(
            and(
              eq(schema.costEntries.sessionId, sessionId),
              eq(schema.costEntries.artefactKind, 'cue_sheet'),
              eq(schema.costEntries.artefactId, scene.id),
            ),
          );
        const second = validate(repaired.cueSheet, repaired.utterance);
        if (!second.ok) {
          const [problem] = second.refusal.problems;
          if (problem === undefined) throw new Error('validator refused without a problem');
          return fail(db, sessionId, stage, problem.detail, {
            sceneId: problem.sceneId,
            cueId: problem.cueId,
            // Ordering problems name a rule; the other passes' code is the identifier.
            rule: problem.rule ?? problem.code,
          });
        }
        // Only now is the corrected sheet the accepted one: the refused sheet
        // is overwritten, never persisted as accepted.
        await db
          .update(schema.scenes)
          .set({ cueSheet: repaired.cueSheet })
          .where(eq(schema.scenes.id, scene.id));
        await db
          .update(schema.utterances)
          .set({
            startMs: repaired.utterance.startMs,
            durationMs: repaired.utterance.durationMs,
            wordTimings: repaired.utterance.wordTimings,
          })
          .where(eq(schema.utterances.sceneId, scene.id));
        accepted = { ...scene, cueSheet: repaired.cueSheet, utterance: repaired.utterance };
      }
      // Utterances only: a future silent beat would need the resolved timeline.
      durationMs += accepted.utterance.durationMs;
    }

    // ready_at is set only here, after every scene validated.
    await db
      .update(schema.lessons)
      .set({ status: 'ready', durationMs, readyAt: clock() })
      .where(eq(schema.lessons.id, lesson.id));
    await recordBuildEvent(db, sessionId, 'ready');
    return { ok: true, lessonId: lesson.id, sceneIds: scenes.map((scene) => scene.id) };
  } catch (error) {
    if (error instanceof BudgetRefusal) {
      return fail(db, sessionId, 'COST_CEILING_REACHED', ceilingMessage(sessionId, error.spentUsd));
    }
    return fail(db, sessionId, stage, `the ${stage} stage failed`); // never error.message
  }
}

// Appends one ordered event: max(seq) + 1 and the session row lock share the
// transaction that inserts it, so two writers cannot read the same maximum.
export async function recordBuildEvent(
  db: Database,
  sessionId: string,
  state: BuildState,
  payload?: Readonly<Record<string, unknown>>,
): Promise<number> {
  const body = payload ?? { message: state === 'failed' ? 'Build failed' : STAGE_MESSAGES[state] };
  return db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId))
      .for('update');
    if (locked.length === 0) throw new Error(`session ${sessionId} does not exist`);
    const [row] = await tx
      .select({ maxSeq: sql<number>`coalesce(max(${schema.buildEvents.seq}), 0)` })
      .from(schema.buildEvents)
      .where(eq(schema.buildEvents.sessionId, sessionId));
    const seq = Number(row?.maxSeq ?? 0) + 1;
    await tx.insert(schema.buildEvents).values({ sessionId, seq, state, payload: body });
    return seq;
  });
}

async function fail(
  db: Database,
  sessionId: string,
  code: BuildFailureCode,
  message: string,
  detail: Omit<BuildFailurePayload, 'code' | 'message'> = {},
): Promise<BuildResult> {
  const payload: BuildFailurePayload = { code, message, ...detail };
  await recordBuildEvent(db, sessionId, 'failed', { ...payload });
  return { ok: false, code, payload };
}

/**
 * Sums two six-decimal cost strings in integer micro-dollars, so the repaired
 * scene's one cue_sheet row carries both calls' cost exactly. A malformed
 * string throws rather than entering the ledger as NaN.
 */
function sumCostStrings(first: string, second: string): string {
  const totalMicros = costMicros(first) + costMicros(second);
  const whole = Math.floor(totalMicros / 1_000_000);
  const fraction = String(totalMicros % 1_000_000).padStart(6, '0');
  return `${whole}.${fraction}`;
}

function costMicros(estimatedCost: string): number {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(estimatedCost);
  if (match === null) {
    throw new Error(`cost "${estimatedCost}" is not a decimal cost string`);
  }
  return Number(match[1] ?? '0') * 1_000_000 + Number((match[2] ?? '').padEnd(6, '0'));
}

/**
 * A private refusal thrown by the compose wrapper to abort runComposer between
 * briefs. runComposer rethrows it unchanged; runBuild's catch turns it into the
 * typed COST_CEILING_REACHED failure rather than the generic stage copy.
 */
class BudgetRefusal extends Error {
  readonly spentUsd: string;

  constructor(spentUsd: string) {
    super(`session spend $${spentUsd} reached the cost ceiling`);
    this.name = 'BudgetRefusal';
    this.spentUsd = spentUsd;
  }
}

function ceilingMessage(sessionId: string, spentUsd: string): string {
  return (
    `Session \`${sessionId}\` has spent $${spentUsd}, meeting the ` +
    `$${PER_SESSION_COST_CEILING_USD} per-session cost ceiling.`
  );
}

/**
 * The shared pre-provider-call guard (§17): at or above the ceiling the build
 * stops with the typed refusal and no provider call happens for this stage.
 */
async function refuseIfOverBudget(db: Database, sessionId: string): Promise<BuildResult | null> {
  const budget = await checkSessionBudget(db, sessionId);
  if (budget.ok) {
    return null;
  }
  return fail(db, sessionId, 'COST_CEILING_REACHED', ceilingMessage(sessionId, budget.spentUsd));
}

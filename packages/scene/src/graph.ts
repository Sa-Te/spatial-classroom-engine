import type { SceneSpec } from '@sce/contracts';

/**
 * One named point a cue may address (AGENTS.md §1.7.3). Name-only: there is no
 * position, no transform and no default here. Transforms arrive in P3 with the
 * glTF asset (docs/TECHNICAL_DESIGN.md §11).
 */
export interface AnchorRef {
  name: string;
}

/**
 * The anchor index and nothing else. The object and manipulable indexes in
 * docs/TECHNICAL_DESIGN.md §8.1 arrive with their first consumer — T15's
 * validator and P3's renderer — not before (AGENTS.md §1.6).
 */
export interface SceneGraph {
  anchors: ReadonlyMap<string, AnchorRef>;
}

/**
 * Every way a pure pass over a scene spec or a cue sheet can refuse authored
 * data. The names live here rather than in packages/contracts because they
 * describe this package's behaviour, not a stored shape.
 */
export type SceneProblem =
  | { code: 'DUPLICATE_ANCHOR'; anchorName: string }
  | { code: 'ANCHOR_NOT_FOUND'; anchorName: string }
  // Below: cue-level refusals (T15, validate.ts). Each names the cue, so a
  // rejected sheet lists every offending cue rather than only the first.
  | { code: 'ANCHOR_NOT_IN_GRAPH'; cueId: string; anchorName: string }
  | { code: 'PARAMETER_NOT_DECLARED'; cueId: string; parameter: string }
  | { code: 'OBJECT_NOT_IN_SCENE'; cueId: string; objectId: string }
  | {
      code: 'PARAMETER_OUT_OF_RANGE';
      cueId: string;
      parameter: string;
      value: number;
      min: number;
      max: number;
    }
  | { code: 'UNKNOWN_PRIMITIVE'; cueId: string; primitive: string };

/**
 * The one return shape for a pure pass over a scene spec: the pass's own
 * payload on success, or every problem found. Never a throw and never
 * undefined. Mirrors packages/timeline/src/result.ts, restated rather than
 * imported because packages/scene must not depend on packages/timeline.
 */
export type SceneResult<T> =
  ({ ok: true } & T) | { ok: false; problems: ReadonlyArray<SceneProblem> };

/**
 * Indexes the anchors a spec declares. Never throws on authored data: a spec
 * that repeats a name is a refusal that names the duplicate, because a graph
 * cannot serve two refs under one name and picking one silently would make a
 * cue's target depend on declaration order.
 */
export function buildSceneGraph(spec: SceneSpec): SceneResult<{ graph: SceneGraph }> {
  const anchors = new Map<string, AnchorRef>();
  const duplicateNames = new Set<string>();
  for (const name of spec.anchors) {
    if (anchors.has(name)) {
      duplicateNames.add(name);
      continue;
    }
    anchors.set(name, { name });
  }

  // Reported by walking the declaration, so a duplicated name is named once and
  // in the order its first occurrence appears rather than in Map insertion
  // order (identical today, not guaranteed to stay so).
  const problems: SceneProblem[] = [];
  const named = new Set<string>();
  for (const name of spec.anchors) {
    if (!duplicateNames.has(name) || named.has(name)) {
      continue;
    }
    named.add(name);
    problems.push({ code: 'DUPLICATE_ANCHOR', anchorName: name });
  }
  if (problems.length > 0) {
    return { ok: false, problems };
  }
  return { ok: true, graph: { anchors } };
}

/**
 * The anchor a name refers to. An unknown name is a typed refusal that carries
 * the name asked for; there is no fallback entry, no zero vector and no
 * undefined (TECHNICAL_DESIGN §11, AGENTS.md §1.7.3).
 */
export function resolveAnchor(graph: SceneGraph, name: string): SceneResult<{ anchor: AnchorRef }> {
  const anchor = graph.anchors.get(name);
  if (anchor === undefined) {
    return { ok: false, problems: [{ code: 'ANCHOR_NOT_FOUND', anchorName: name }] };
  }
  return { ok: true, anchor };
}

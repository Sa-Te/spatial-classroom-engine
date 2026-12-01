import { lookupPrimitive, type CueSheet, type Manipulable, type SceneSpec } from '@sce/contracts';
import type { SceneGraph, SceneProblem, SceneResult } from './graph.js';

// The scene-aware half of cue validation (docs/TECHNICAL_DESIGN.md §9, T15). The
// schemas in packages/contracts already prove a cue's params match its primitive;
// what a schema cannot see is the scene. This pass checks the three names a cue
// may address — an anchor, a scene object, a manipulable parameter — and the range
// the declared parameter carries.
//
// Not here: cue-track agreement and §10.4's five ordering rules. Those need the
// resolved timeline rather than the scene, and they are T12's checkOrdering.
export function validateCues(
  cueSheet: CueSheet,
  graph: SceneGraph,
  sceneSpec: SceneSpec,
): SceneResult<{ cueSheet: CueSheet }> {
  // One declaration per parameter, read from the spec so that no range limit is
  // written down here. A spec that declares a parameter twice is a spec defect no
  // validator in this phase reports; the last declaration wins, and nothing below
  // depends on which one a sound spec offers.
  const declaredParameters = new Map<string, Manipulable>();
  for (const manipulable of sceneSpec.manipulables) {
    declaredParameters.set(manipulable.parameter, manipulable);
  }
  const objectIds = new Set(sceneSpec.objects.map((object) => object.id));

  // Appended while walking the sheet, so the list follows the cues as authored and
  // never a Map's key order. Within one cue the checks run in a fixed sequence. A
  // CueSheet carries `at`, not `atMs` (§8.2), and validation runs before
  // resolution, so there is no instant to order by; ordering a resolved timeline
  // by atMs is §10.4's.
  const problems: SceneProblem[] = [];

  for (const cue of cueSheet.cues) {
    // The registry is consulted first: a cue whose primitive is unknown carries
    // params of no known shape, so nothing below may read them.
    if (!lookupPrimitive(cue.primitive).ok) {
      problems.push({ code: 'UNKNOWN_PRIMITIVE', cueId: cue.id, primitive: cue.primitive });
      continue;
    }

    switch (cue.primitive) {
      case 'teacher.lookAt':
      case 'teacher.point':
        if (!graph.anchors.has(cue.params.target)) {
          problems.push({
            code: 'ANCHOR_NOT_IN_GRAPH',
            cueId: cue.id,
            anchorName: cue.params.target,
          });
        }
        break;

      case 'scene.setParam': {
        const declaration = declaredParameters.get(cue.params.parameter);
        if (declaration === undefined) {
          problems.push({
            code: 'PARAMETER_NOT_DECLARED',
            cueId: cue.id,
            parameter: cue.params.parameter,
          });
        } else if (!isWithinRange(cue.params.value, declaration)) {
          problems.push(outOfRange(cue.id, declaration, cue.params.value));
        }
        break;
      }

      case 'scene.animateParam': {
        const declaration = declaredParameters.get(cue.params.parameter);
        if (declaration === undefined) {
          problems.push({
            code: 'PARAMETER_NOT_DECLARED',
            cueId: cue.id,
            parameter: cue.params.parameter,
          });
        } else {
          // From before to: an interpolation is read start to end, so its problems
          // are reported in that order too.
          if (!isWithinRange(cue.params.from, declaration)) {
            problems.push(outOfRange(cue.id, declaration, cue.params.from));
          }
          if (!isWithinRange(cue.params.to, declaration)) {
            problems.push(outOfRange(cue.id, declaration, cue.params.to));
          }
        }
        break;
      }

      case 'learner.enableGrab':
        // Object first, then parameter: a grab of something not in the scene is a
        // different defect from a parameter this spec never declared, and both are
        // named when both are wrong.
        if (!objectIds.has(cue.params.objectId)) {
          problems.push({
            code: 'OBJECT_NOT_IN_SCENE',
            cueId: cue.id,
            objectId: cue.params.objectId,
          });
        }
        if (!declaredParameters.has(cue.params.parameter)) {
          problems.push({
            code: 'PARAMETER_NOT_DECLARED',
            cueId: cue.id,
            parameter: cue.params.parameter,
          });
        }
        break;

      default:
        // The other four primitives address nothing in the scene: the camera and
        // light cues carry their own framing or elevation, and holdSilence carries
        // its own length.
        break;
    }
  }

  if (problems.length > 0) {
    return { ok: false, problems };
  }
  return { ok: true, cueSheet };
}

function isWithinRange(value: number, declaration: Manipulable): boolean {
  return value >= declaration.min && value <= declaration.max;
}

function outOfRange(cueId: string, declaration: Manipulable, value: number): SceneProblem {
  return {
    code: 'PARAMETER_OUT_OF_RANGE',
    cueId,
    parameter: declaration.parameter,
    value,
    min: declaration.min,
    max: declaration.max,
  };
}

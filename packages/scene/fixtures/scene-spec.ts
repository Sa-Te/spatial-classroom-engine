import type { SceneSpec } from '@sce/contracts';

// One concrete spec of the kind the pipeline emits: a burning-hot-July frame,
// the running example in docs/TECHNICAL_DESIGN.md §8.3. Anchor names are drawn
// from the signed ten in §11 — seven here, because a fixture need not declare
// all ten; the graph indexes what a spec declares, and checking a name against
// the ten is T15's job, not this fixture's.
//
// `satisfies` proves the shape at compile time; graph.test.ts parses it with
// SceneSpecSchema so the fixture cannot drift from the contract at runtime.
export const sceneSpecFixture = {
  schemaVersion: 1,
  sceneId: 'hot-in-july/s4',
  anchors: [
    'sun',
    'earth',
    'earth.axis',
    'earth.patch',
    'teacher.root',
    'teacher.hand.right',
    'learner.camera',
  ],
  objects: [
    { id: 'earth', kind: 'sphere' },
    { id: 'patch', kind: 'label' },
  ],
  lights: [{ id: 'sun', kind: 'sun' }],
  manipulables: [
    {
      parameter: 'sunElevationDeg',
      min: 0,
      max: 90,
      default: 60,
      unit: 'deg',
      affordance: 'slider',
    },
  ],
} satisfies SceneSpec;

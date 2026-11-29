import { describe, expect, it } from 'vitest';
import { SceneSpecSchema, type SceneSpec } from '@sce/contracts';
import { sceneSpecFixture } from '../fixtures/scene-spec.js';
import { buildSceneGraph, resolveAnchor, type SceneGraph } from './graph.js';

// Parsed, not cast: a fixture that does not satisfy the contract is not a spec,
// and the schema is the only place the shape is stated.
const fixtureSpec = SceneSpecSchema.parse(sceneSpecFixture);

function specWithAnchors(anchors: readonly string[]): SceneSpec {
  return SceneSpecSchema.parse({ ...sceneSpecFixture, anchors });
}

/** The success arm of buildSceneGraph; a refusal here is the fixture's fault. */
function graphOf(spec: SceneSpec): SceneGraph {
  const result = buildSceneGraph(spec);
  if (!result.ok) {
    throw new Error(`buildSceneGraph refused the fixture: ${JSON.stringify(result.problems)}`);
  }
  return result.graph;
}

describe('buildSceneGraph', () => {
  it('indexes every anchor the spec declares', () => {
    const graph = graphOf(fixtureSpec);

    expect([...graph.anchors.keys()].sort()).toEqual([...fixtureSpec.anchors].sort());
    // Names come from the spec and nowhere else: no placeholder anchor is added.
    expect(graph.anchors.size).toBe(fixtureSpec.anchors.length);
    expect(graph.anchors.get('earth.patch')).toEqual({ name: 'earth.patch' });
  });

  it('refuses a duplicate anchor name, naming it', () => {
    const result = buildSceneGraph(specWithAnchors(['earth', 'sun', 'sun', 'sun', 'earth']));

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('a spec with duplicate anchor names must not build');
    }
    // One problem per duplicated name. Order follows the spec's declaration, so
    // `earth` comes before `sun` even though `sun` repeats first: a pass that
    // reported at the second sighting would name `sun` first and `sun` twice.
    expect(result.problems).toEqual([
      { code: 'DUPLICATE_ANCHOR', anchorName: 'earth' },
      { code: 'DUPLICATE_ANCHOR', anchorName: 'sun' },
    ]);
  });
});

describe('resolveAnchor', () => {
  it('resolves a known anchor to its name', () => {
    const graph = graphOf(fixtureSpec);

    const result = resolveAnchor(graph, 'earth.patch');

    expect(result).toEqual({ ok: true, anchor: { name: 'earth.patch' } });
  });

  it('refuses an unknown anchor, naming the name asked for', () => {
    const graph = graphOf(fixtureSpec);

    const result = resolveAnchor(graph, 'earth.moon');

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('an anchor the spec never declared must not resolve');
    }
    // Behaviour rather than a source grep, chosen because a grep proves only
    // that today's text lacks a fallback and would not notice one added by an
    // import or a helper. The refusal carries no anchor key at all, so no
    // caller can read a default entry or a zero transform out of it:
    // Object.keys pins the whole shape, and `in` catches a future edit that
    // adds the key holding undefined.
    expect(Object.keys(result).sort()).toEqual(['ok', 'problems']);
    expect('anchor' in result).toBe(false);
    expect(result.problems).toEqual([{ code: 'ANCHOR_NOT_FOUND', anchorName: 'earth.moon' }]);
  });

  it('pins AnchorRef to the name alone', () => {
    const graph = graphOf(fixtureSpec);
    const result = resolveAnchor(graph, 'sun');
    if (!result.ok) {
      throw new Error('sun is an anchor of the fixture spec');
    }
    const anchor = result.anchor;

    expect(Object.keys(anchor)).toEqual(['name']);
    // @ts-expect-error AnchorRef is name-only (T14): no Vec3, no position, no
    // transform. An unused directive fails `pnpm typecheck`, so this line turns
    // red the moment a position field is added to AnchorRef.
    expect(anchor.position).toBeUndefined();
  });
});

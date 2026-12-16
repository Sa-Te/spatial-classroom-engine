import { describe, expect, it } from 'vitest';
import { REFERENCE_OBJECT_HEIGHT_M, shadowLengthM } from './physics.js';

// The shadow is a physical consequence, not an authored number (AGENTS.md
// §1.7.5, docs/TECHNICAL_DESIGN.md §12.1). Expectations are literals so a
// formula change cannot pass by agreeing with itself.

describe('shadowLengthM', () => {
  it('derives the length of a 1 m upright at 30 and 60 degrees', () => {
    expect(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 30)).toBeCloseTo(1.732, 3);
    expect(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 60)).toBeCloseTo(0.577, 3);
  });

  it('scales with object height, so a taller object casts a longer shadow', () => {
    expect(shadowLengthM(2 * REFERENCE_OBJECT_HEIGHT_M, 30)).toBeCloseTo(3.464, 3);
    expect(shadowLengthM(2 * REFERENCE_OBJECT_HEIGHT_M, 30)).toBeCloseTo(
      2 * shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 30),
      6,
    );
  });

  it('returns exactly 0 at zenith, never a tangent artefact', () => {
    expect(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 90)).toBe(0);
  });

  it('clamps an elevation above 90 to 90, so 95 is also exactly 0', () => {
    expect(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 95)).toBe(0);
  });

  it('clamps an elevation below 1 to 1, including a negative elevation', () => {
    expect(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 0)).toBe(
      shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 1),
    );
    expect(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, -20)).toBe(
      shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 1),
    );
  });

  it('stays finite at the clamp, growing toward the horizon instead of exploding', () => {
    const atClampM = shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 1);

    expect(Number.isFinite(atClampM)).toBe(true);
    expect(atClampM).toBeCloseTo(57.29, 2);
    expect(atClampM).toBeGreaterThan(shadowLengthM(REFERENCE_OBJECT_HEIGHT_M, 5));
  });
});

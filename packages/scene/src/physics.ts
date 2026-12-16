// Derive shadow length from the key light's elevation
// (docs/TECHNICAL_DESIGN.md §12.1, AGENTS.md §1.7.5). The shadow is a physical
// consequence of the light the lesson declares, never an authored number.
//
// Pure by construction: no clock, no I/O, no randomness, and no asset. The
// elevation arrives as an argument, so a node test can assert the geometry
// without a renderer.

/** Height of the upright the reference scene measures against, in metres. */
export const REFERENCE_OBJECT_HEIGHT_M = 1;

// The sun is authored between 1 and 90 degrees (§8.1's cue schema). Below 1 the
// length grows toward infinity (tan → 0), so the clamp is the ceiling on the
// number rather than a physical claim: at 1° a 1 m upright casts ≈57.3 m. At and
// above 90 the upright casts no shadow at all.
const MIN_ELEVATION_DEG = 1;
const MAX_ELEVATION_DEG = 90;

/**
 * Length of a `heightM` upright's shadow on the ground, in metres, at a sun
 * elevation of `sunElevationDeg`. Clamped to `[1, 90]` degrees: above 90 is 90,
 * below 1 is 1, and 90 returns exactly `0` — `Math.tan(π/2)` is finite
 * (~1.6e16), so the zenith case is special-cased rather than divided.
 */
export function shadowLengthM(heightM: number, sunElevationDeg: number): number {
  const clampedDeg = Math.min(MAX_ELEVATION_DEG, Math.max(MIN_ELEVATION_DEG, sunElevationDeg));
  if (clampedDeg >= MAX_ELEVATION_DEG) {
    return 0;
  }
  const elevationRad = (clampedDeg * Math.PI) / 180;
  return heightM / Math.tan(elevationRad);
}

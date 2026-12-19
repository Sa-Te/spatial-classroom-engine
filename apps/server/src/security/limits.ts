/**
 * Explicit HTTP limits and rate-limit numbers for the server (docs/TECHNICAL_DESIGN.md
 * §20, P6-limits). Plain data in code: no environment variable can change or
 * disable a value, so tests exercise the real check with injected numbers.
 */
export interface RateLimitLimits {
  /** Window length shared by every route bucket. */
  readonly windowMs: number;
  /** Requests allowed per GET route per IP per window. */
  readonly GET: number;
  /** Requests allowed per POST route per IP per window. */
  readonly POST: number;
}

export interface RequestLimits {
  readonly bodyLimitBytes: number;
  readonly requestTimeoutMs: number;
  readonly handlerTimeoutMs: number;
  readonly connectionTimeoutMs: number;
  readonly sseMaxMs: number;
  readonly rateLimit: RateLimitLimits;
}

export const PRODUCTION_LIMITS: RequestLimits = Object.freeze({
  bodyLimitBytes: 65_536,
  requestTimeoutMs: 15_000,
  handlerTimeoutMs: 15_000,
  connectionTimeoutMs: 10_000,
  sseMaxMs: 300_000,
  rateLimit: Object.freeze({
    windowMs: 60_000,
    GET: 60,
    POST: 10,
  }),
});

/** Named route whose hijacked stream is bounded by `sseMaxMs`, not `handlerTimeoutMs`. */
export const BUILD_EVENTS_ROUTE = '/api/v1/sessions/:id/build/events';

/** The per-route bucket configuration for one HTTP method, if the method is limited. */
export function rateLimitConfigFor(
  method: string,
  limits: RequestLimits,
): { readonly max: number; readonly timeWindow: number } | undefined {
  if (method === 'POST') {
    return { max: limits.rateLimit.POST, timeWindow: limits.rateLimit.windowMs };
  }
  if (method === 'GET' || method === 'HEAD') {
    return { max: limits.rateLimit.GET, timeWindow: limits.rateLimit.windowMs };
  }
  return undefined;
}

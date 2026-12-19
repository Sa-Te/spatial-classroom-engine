import { PRODUCTION_LIMITS, type RequestLimits } from '../security/limits.js';

/**
 * The one shared generous-limit set every server test passes to `buildApp`
 * (P6-limit-config). Every value is positive: no test disables a limit or sets
 * it to zero; only `app.limits.test.ts` exercises `PRODUCTION_LIMITS` directly.
 */
export const GENEROUS_TEST_LIMITS: RequestLimits = {
  ...PRODUCTION_LIMITS,
  bodyLimitBytes: 4 * 1024 * 1024,
  requestTimeoutMs: 60_000,
  handlerTimeoutMs: 60_000,
  connectionTimeoutMs: 60_000,
  sseMaxMs: 300_000,
  rateLimit: {
    windowMs: 60_000,
    GET: 100_000,
    POST: 100_000,
  },
};

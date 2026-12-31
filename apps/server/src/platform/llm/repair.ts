/**
 * The repair retry bound (docs/TECHNICAL_DESIGN.md §17; frozen decisions
 * P6-repair and P6-repair-contract): call the provider once, repair one
 * PROVIDER_SCHEMA_MISMATCH with a single second call, then stop.
 *
 * The wrapper bounds attempts only. Stripping markdown fences (GOTCHAS §5.5)
 * belongs to the adapter; this module passes the caller's output type straight
 * through and writes no accounting row. `attempts` and `units` are the call
 * count (1 or 2), returned so the caller can record both calls.
 */
import type { ZodType } from '@sce/contracts';
import {
  ProviderError,
  type LlmProvider,
  type LlmRequest,
  type ProviderErrorCode,
} from './provider.js';

export const REPAIR_FAILURE_SUMMARY_MAX_CHARS = 400;

const REPAIR_PROMPT_PREFIX =
  'Your previous reply did not match the required output format. Return only a corrected reply. Failure: ';

export type RepairAttempts = 1 | 2;

export interface RepairSuccess<T> {
  readonly ok: true;
  readonly value: T;
  readonly attempts: RepairAttempts;
  readonly units: RepairAttempts;
}

export interface RepairRefusal {
  readonly code: 'REPAIR_EXHAUSTED';
  readonly attempts: 2;
  readonly providerCode: ProviderErrorCode;
  readonly message: string;
}

export type RepairResult<T> =
  RepairSuccess<T> | { readonly ok: false; readonly refusal: RepairRefusal };

function boundedFailureSummary(message: string): string {
  return message.slice(0, REPAIR_FAILURE_SUMMARY_MAX_CHARS);
}

function repairRequestFor(request: LlmRequest, failure: ProviderError): LlmRequest {
  return {
    ...request,
    promptVersion: `${request.promptVersion}:repair`,
    user: `${request.user}\n\n${REPAIR_PROMPT_PREFIX}${boundedFailureSummary(failure.message)}`,
  };
}

function isRepairable(error: unknown): error is ProviderError {
  return error instanceof ProviderError && error.code === 'PROVIDER_SCHEMA_MISMATCH';
}

async function repairAfterMismatch<T>(
  provider: LlmProvider,
  request: LlmRequest,
  outputSchema: ZodType<T>,
  firstFailure: ProviderError,
): Promise<RepairResult<T>> {
  try {
    // T77 keeps the public RepairResult shape unchanged: the wrapper unwraps
    // `value` only. Usage threading through a repair is T78's adapter work.
    const { value } = await provider.complete(
      repairRequestFor(request, firstFailure),
      outputSchema,
    );
    return { ok: true, value, attempts: 2, units: 2 };
  } catch (error: unknown) {
    if (!isRepairable(error)) throw error;
    return {
      ok: false,
      refusal: {
        code: 'REPAIR_EXHAUSTED',
        attempts: 2,
        providerCode: error.code,
        message: `repair exhausted after 2 attempts: ${error.code}`,
      },
    };
  }
}

/**
 * Returns a typed result for a mismatched reply and never throws for one: a
 * second mismatch is the REPAIR_EXHAUSTED refusal. PROVIDER_ABORTED,
 * PROVIDER_NO_FIXTURE and any non-provider error are rethrown unchanged and
 * never repaired — an abort is the caller's signal, not a model mistake.
 */
export async function completeWithRepair<T>(
  provider: LlmProvider,
  request: LlmRequest,
  outputSchema: ZodType<T>,
): Promise<RepairResult<T>> {
  try {
    const { value } = await provider.complete(request, outputSchema);
    return { ok: true, value, attempts: 1, units: 1 };
  } catch (error: unknown) {
    if (!isRepairable(error)) throw error;
    return repairAfterMismatch(provider, request, outputSchema, error);
  }
}

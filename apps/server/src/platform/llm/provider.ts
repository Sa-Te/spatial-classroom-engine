/**
 * The text-generation port (docs/TECHNICAL_DESIGN.md §5). Domain and application
 * code depend on this interface, never on an SDK: the real adapter is a P2+
 * concern, the mock is what every test and every mock-provider run uses.
 *
 * `LlmTaskKind` is closed on purpose. A model call's kind selects its prompt
 * version and its fixture; a new kind is a schema change, not a string.
 */
import type { ZodType } from '@sce/contracts';

export type LlmTaskKind = 'research' | 'plan' | 'compose' | 'direct' | 'tutor' | 'notes';

export interface LlmRequest {
  readonly kind: LlmTaskKind;
  /** The prompt revision this call belongs to, recorded with the artefact for provenance. */
  readonly promptVersion: string;
  readonly system?: string;
  readonly user: string;
}

/**
 * What one provider call cost, as the adapter measured it (P6V `P6V-port-usage`).
 * The ledger never prices: the adapter computes `estimatedCost` in integer
 * arithmetic at pinned rates and returns it as a six-decimal numeric string,
 * and the stages carry it into provenance unchanged.
 */
export interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCost: string;
}

/** One call's parsed value paired with what the call cost. */
export interface LlmCallResult<T> {
  readonly value: T;
  readonly usage: LlmUsage;
}

/**
 * The one method of zod's `ZodType<T>` the port needs is declared structurally
 * nowhere: the port names `ZodType<T>` itself, re-exported as a type by
 * `@sce/contracts`. That indirection is what lets `apps/server` type the port
 * without depending on `zod` directly — pnpm's strict layout refuses a package
 * it does not declare, and adding zod would move a lockfile importer the frozen
 * `P2-build` decision does not allow. Any real zod schema satisfies the type, so
 * the caller passes `ClaimSchema` and gets a `Claim`.
 *
 * Model output is untrusted input (AGENTS.md §1.11): the schema the caller hands
 * in is the boundary, and the port never returns unparsed data.
 */
export interface LlmProvider {
  complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>>;
}

/**
 * Every way a provider refuses. Closed: a caller switches on these four and
 * nothing else, and each one is a failure — never "empty output" or "still
 * loading". Aborting is an error rather than a quiet empty result, because a
 * cancelled stage must not be mistaken for a stage that produced nothing.
 * `PROVIDER_UNAVAILABLE` is internal to the server (P6V-errors): non-2xx or
 * transport failure from the outbound guard, never a silent fallback.
 */
export type ProviderErrorCode =
  'PROVIDER_NO_FIXTURE' | 'PROVIDER_SCHEMA_MISMATCH' | 'PROVIDER_ABORTED' | 'PROVIDER_UNAVAILABLE';

/**
 * The single error type every provider port throws, so a caller catches one
 * class and reads one field. Declared here rather than in a shared module
 * because `llm` is the first port and T18's file list has no `platform/errors.ts`;
 * `tts/mock.ts` imports this class for `PROVIDER_ABORTED`.
 *
 * `usage` is optional and set only by an adapter that measured a reply before
 * refusing it (a schema mismatch still consumed tokens); the repair wrapper
 * sums it so attempts 2 bills both calls (P6V-usage).
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly usage?: LlmUsage;

  constructor(code: ProviderErrorCode, message: string, usage?: LlmUsage) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.usage = usage;
  }
}

import type { ZodType } from '@sce/contracts';
import {
  ProviderError,
  type LlmCallResult,
  type LlmProvider,
  type LlmRequest,
  type LlmTaskKind,
  type LlmUsage,
} from './provider.js';

/** The mock bills nothing; the zeros live here, so no stage writes a cost constant. */
const MOCK_USAGE: LlmUsage = {
  inputTokens: 0,
  outputTokens: 0,
  estimatedCost: '0.000000',
};

/** One kind's recorded answer: the data, and the schema name it is expected to satisfy. */
export interface LlmFixtureEntry {
  readonly fixture: unknown;
  readonly schemaName: string;
}

/**
 * What the mock may answer, per kind. Partial on purpose: a kind with no entry
 * is a refusal (`PROVIDER_NO_FIXTURE`), never a default. The mock ships no
 * fixtures of its own (frozen decision `P2-mock-fixtures`), so no product data
 * can leak into the repository from here.
 */
export type LlmFixtureRegistry = Partial<Record<LlmTaskKind, LlmFixtureEntry>>;

/**
 * One model call, as it happened. `calls` is that record's 1-based ordinal, so
 * "the mock was called once per stage" is checkable without a separate counter.
 */
export interface LlmCallRecord {
  readonly kind: LlmTaskKind;
  readonly promptVersion: string;
  readonly schemaName: string;
  readonly calls: number;
}

/**
 * The deterministic stand-in for a real model adapter. It answers from a registry,
 * parses the answer against the caller's schema, and records every call, so a
 * pipeline test can run with no key, no network and no invented product data.
 *
 * It performs no I/O and reads no clock, which is why a test can assert its call
 * log exactly.
 */
export class MockLlmProvider implements LlmProvider {
  private readonly registry: LlmFixtureRegistry;
  private readonly records: LlmCallRecord[] = [];

  constructor(registry: LlmFixtureRegistry) {
    this.registry = registry;
  }

  get calls(): ReadonlyArray<LlmCallRecord> {
    return this.records;
  }

  get callCount(): number {
    return this.records.length;
  }

  async complete<T>(
    request: LlmRequest,
    schema: ZodType<T>,
    signal?: AbortSignal,
  ): Promise<LlmCallResult<T>> {
    // Checked before any work, so an aborted stage leaves no call record behind:
    // a cancelled stage must not look like a stage that ran.
    this.throwIfAborted(request, signal);

    const entry = this.registry[request.kind];
    if (entry === undefined) {
      throw new ProviderError(
        'PROVIDER_NO_FIXTURE',
        `no fixture registered for kind '${request.kind}'`,
      );
    }

    this.records.push({
      kind: request.kind,
      promptVersion: request.promptVersion,
      schemaName: entry.schemaName,
      calls: this.records.length + 1,
    });

    // A second check after the work, for an adapter that awaits between reading
    // the fixture and answering. This mock never awaits, so no test can reach
    // this line; it stays because the port's contract is about the adapter, not
    // about how quick this stand-in happens to be.
    this.throwIfAborted(request, signal);

    // Model output is untrusted, so the fixture is parsed by the caller's schema
    // and never returned raw. `safeParse`, not `parse`: a refusal has to carry
    // this port's own code and name the stage, which zod's throw does not.
    const parsed = schema.safeParse(entry.fixture);
    if (!parsed.success) {
      throw new ProviderError(
        'PROVIDER_SCHEMA_MISMATCH',
        `fixture for kind '${request.kind}' does not satisfy schema '${entry.schemaName}'`,
      );
    }

    return { value: parsed.data, usage: MOCK_USAGE };
  }

  private throwIfAborted(request: LlmRequest, signal: AbortSignal | undefined): void {
    if (signal?.aborted === true) {
      throw new ProviderError(
        'PROVIDER_ABORTED',
        `llm call for kind '${request.kind}' was aborted before it answered`,
      );
    }
  }
}

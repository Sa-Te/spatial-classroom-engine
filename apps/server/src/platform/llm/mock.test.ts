import { describe, expect, expectTypeOf, it } from 'vitest';
import { SourceSchema, type Source } from '@sce/contracts';
import { MockLlmProvider, type LlmCallRecord } from './mock.js';
import {
  ProviderError,
  type LlmProvider,
  type LlmRequest,
  type LlmTaskKind,
  type ProviderErrorCode,
} from './provider.js';

// Test-local data only. No product fixture ships with the mock (frozen decision
// `P2-mock-fixtures`), so every value below exists in this file and nowhere else.
const aSource: Source = {
  id: 'src-1',
  url: 'https://example.org/axial-tilt',
  title: 'Axial tilt',
  publisher: 'Example Observatory',
  retrievedAt: '2026-12-01T00:00:00.000Z',
  excerpt: 'Earth rotates on an axis tilted 23.4 degrees from its orbital plane.',
};

function request(kind: LlmTaskKind, promptVersion = `${kind}-v1`): LlmRequest {
  return { kind, promptVersion, user: `produce the ${kind} artefact` };
}

/** The code of a refusal, or `undefined` when the promise resolved (which is the bug). */
async function codeOfRefusal(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof ProviderError ? error.code : `not a ProviderError: ${String(error)}`;
  }
}

describe('LlmProvider port', () => {
  it('is implemented by the mock, with the documented signature', () => {
    expectTypeOf<MockLlmProvider>().toMatchTypeOf<LlmProvider>();
    expectTypeOf<LlmTaskKind>().toEqualTypeOf<
      'research' | 'plan' | 'compose' | 'direct' | 'tutor' | 'notes'
    >();
    expectTypeOf<ProviderErrorCode>().toEqualTypeOf<
      | 'PROVIDER_NO_FIXTURE'
      | 'PROVIDER_SCHEMA_MISMATCH'
      | 'PROVIDER_ABORTED'
      | 'PROVIDER_UNAVAILABLE'
    >();
    // The schema argument is what decides the return type: a caller names the
    // schema once and the promise is typed by it, with no cast.
    expectTypeOf<LlmProvider['complete']>().parameter(1).toHaveProperty('safeParse');
  });
});

describe('MockLlmProvider', () => {
  it('returns the fixture parsed by the schema the caller passed, with zero usage', async () => {
    const provider = new MockLlmProvider({
      research: { fixture: aSource, schemaName: 'SourceSchema' },
    });

    const result = await provider.complete(request('research'), SourceSchema);

    expect(result.value).toEqual(aSource);
    // Parsed, not passed through: parsing produces a new value, so an identical
    // object identity would prove the fixture escaped the schema boundary.
    expect(result.value).not.toBe(aSource);
    // The mock bills nothing; the zeros live here, so no stage writes a cost constant.
    expect(result.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      estimatedCost: '0.000000',
    });
  });

  it('refuses a kind it has no fixture for, without inventing one', async () => {
    const provider = new MockLlmProvider({});

    expect(await codeOfRefusal(provider.complete(request('plan'), SourceSchema))).toBe(
      'PROVIDER_NO_FIXTURE',
    );
    expect(provider.callCount).toBe(0);
  });

  it('refuses a fixture that fails the caller schema, naming the kind', async () => {
    // Omits both `url` and `retrievedAt`: required fields the real schema
    // refuses to default, so the caller's parse is what rejects it.
    const provider = new MockLlmProvider({
      plan: { fixture: { id: 'src-1', title: 'Axial tilt' }, schemaName: 'SourceSchema' },
    });

    const error = await provider
      .complete(request('plan'), SourceSchema)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ProviderError);
    if (!(error instanceof ProviderError)) throw error;
    expect(error.code).toBe('PROVIDER_SCHEMA_MISMATCH');
    // The kind has to be in the message: a mismatch is useless without knowing
    // which stage produced the bad fixture.
    expect(error.message).toContain('plan');
  });

  it('records every call with its kind, prompt version, schema name and 1-based ordinal', async () => {
    const provider = new MockLlmProvider({
      research: { fixture: aSource, schemaName: 'SourceSchema' },
      direct: { fixture: aSource, schemaName: 'SourceSchema' },
    });

    await provider.complete(request('research', 'research-v3'), SourceSchema);
    await provider.complete(request('direct', 'direct-v2'), SourceSchema);

    const expected: LlmCallRecord[] = [
      { kind: 'research', promptVersion: 'research-v3', schemaName: 'SourceSchema', calls: 1 },
      { kind: 'direct', promptVersion: 'direct-v2', schemaName: 'SourceSchema', calls: 2 },
    ];
    expect(provider.calls).toEqual(expected);
    expect(provider.callCount).toBe(2);
  });

  it('rejects an already-aborted signal before doing any work', async () => {
    const provider = new MockLlmProvider({
      compose: { fixture: aSource, schemaName: 'SourceSchema' },
    });
    const controller = new AbortController();
    controller.abort();

    expect(
      await codeOfRefusal(provider.complete(request('compose'), SourceSchema, controller.signal)),
    ).toBe('PROVIDER_ABORTED');
    expect(provider.callCount).toBe(0);
  });
});

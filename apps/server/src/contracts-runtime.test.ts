import { describe, expect, it } from 'vitest';
import { ApiErrorSchema } from '@sce/contracts';

// The server is the runtime witness for the packages (T17). `@sce/contracts` is
// imported as a value here, never `import type`, so this test resolves the package
// the same way the built server does: through its package.json `exports` to `dist`.
// If the export map ever points at source, the process fails before a single assertion.
describe('@sce/contracts at runtime', () => {
  it('parses a valid API error envelope and exposes the parsed code', () => {
    const parsed = ApiErrorSchema.parse({
      error: {
        code: 'EVIDENCE_UNRESOLVED',
        message: 'Two claims could not be verified.',
        requestId: 'req-1',
        retryable: false,
      },
    });

    expect(parsed.error.code).toBe('EVIDENCE_UNRESOLVED');
  });

  it('rejects an envelope whose error omits retryable', () => {
    const result = ApiErrorSchema.safeParse({
      error: {
        code: 'EVIDENCE_UNRESOLVED',
        message: 'Two claims could not be verified.',
        requestId: 'req-1',
      },
    });

    expect(result.success).toBe(false);
  });
});

import type { ZodType } from 'zod';

// Shared by the contract tests only. Lives outside `src/` so
// `tsconfig.build.json` (include `src/**/*.ts`, exclude `src/**/*.test.ts`)
// never emits it into `dist`, and production code cannot import it by accident.

export function issuePaths(schema: ZodType, payload: unknown): string[] {
  const result = schema.safeParse(payload);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

export function unrecognizedKeys(schema: ZodType, payload: unknown): string[] {
  const result = schema.safeParse(payload);
  return result.success
    ? []
    : result.error.issues.flatMap((issue) =>
        issue.code === 'unrecognized_keys' ? issue.keys : [],
      );
}

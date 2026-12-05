import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // `schema.test.ts` and `session.test.ts` each reset and re-migrate `sce_test`
    // through `prepareTestDatabase()`. In parallel one file's `drop schema if
    // exists public cascade` can land between the other's insert and select, so
    // files run one at a time. They still share nothing but that database.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});

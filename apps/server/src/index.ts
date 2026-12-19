import 'dotenv/config';

import { buildApp } from './app.js';
import { createDb, pingDatabase } from './db/client.js';
import { createLogger } from './logging.js';
import type { BuildDeps } from './modules/builder/builder.js';
import { DEV_LLM_FIXTURES } from './platform/llm/dev-fixtures.js';
import { MockLlmProvider } from './platform/llm/mock.js';
import { MockTtsProvider } from './platform/tts/mock.js';

const logger = createLogger();
const port = Number(process.env.PORT ?? 8081);
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  logger.warn({ msg: 'DATABASE_URL is not set; readiness will report the database as down.' });
}

const { db, pool } = createDb(
  connectionString ?? 'postgres://sce:sce_dev_password@localhost:5432/sce_dev',
);

/**
 * P2/P4 have no real provider adapter. The dev composition root supplies
 * deterministic fixtures for all six LLM kinds (`DEV_LLM_FIXTURES`), so a local
 * build reaches `ready` and the tutor and notes routes answer; `MockLlmProvider`
 * itself still ships no defaults (`P2-mock-fixtures`), and real adapters arrive
 * with their phases.
 */
const buildDeps: BuildDeps = {
  db,
  llm: new MockLlmProvider(DEV_LLM_FIXTURES),
  tts: new MockTtsProvider('withWordTimings'),
  model: 'mock-llm-v1',
  promptVersion: 'build-v1',
  voiceId: 'teacher.maya',
};

const app = buildApp({ isReady: () => pingDatabase(pool), db, buildDeps });

async function shutdown(): Promise<void> {
  await app.close();
  await pool.end();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch {
  logger.error({ msg: 'The server failed to listen; exiting.' });
  await pool.end();
  process.exit(1);
}

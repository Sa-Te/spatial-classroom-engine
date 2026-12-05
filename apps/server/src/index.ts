import 'dotenv/config';

import { buildApp } from './app.js';
import { createDb, pingDatabase } from './db/client.js';
import type { BuildDeps } from './modules/builder/builder.js';
import { MockLlmProvider } from './platform/llm/mock.js';
import { MockTtsProvider } from './platform/tts/mock.js';

const port = Number(process.env.PORT ?? 8081);
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.warn('DATABASE_URL is not set; readiness will report the database as down.');
}

const { db, pool } = createDb(
  connectionString ?? 'postgres://sce:sce_dev_password@localhost:5432/sce_dev',
);

/**
 * P2 has no real provider adapter. The empty fixture registry makes a server
 * build fail honestly at research with `RESEARCH_FAILED` rather than inventing
 * product data (`P2-mock-fixtures`); real adapters arrive with their phases.
 */
const buildDeps: BuildDeps = {
  db,
  llm: new MockLlmProvider({}),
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
} catch (error) {
  app.log.error(error);
  await pool.end();
  process.exit(1);
}

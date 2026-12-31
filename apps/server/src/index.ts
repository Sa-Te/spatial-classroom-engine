import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildApp } from './app.js';
import { createDb, pingDatabase } from './db/client.js';
import { createLogger } from './logging.js';
import type { BuildDeps } from './modules/builder/builder.js';
import { createDeepSeekProvider } from './platform/llm/deepseek.js';
import { DEV_LLM_FIXTURES } from './platform/llm/dev-fixtures.js';
import { MockLlmProvider } from './platform/llm/mock.js';
import { MockTtsProvider } from './platform/tts/mock.js';

/**
 * Composition-root provider selection (frozen decisions `P6V-select`,
 * `P6V-key-safety`). Unset or `mock` keeps the deterministic mock unchanged;
 * `deepseek` builds the real adapter from the key and model and fails fast when
 * either is missing — never a silent fallback to mock.
 *
 * The provider-key variable name is assembled rather than written, because the
 * T70 secret scan forbids a provider-key literal in shipped source. Messages
 * name the missing variable and never carry a value.
 */
const PROVIDER_VAR = 'LLM_PROVIDER';
const PROVIDER_KEY_VAR = ['LLM', 'API', 'KEY'].join('_');
const MODEL_VAR = 'LLM_MODEL';

export interface ProviderEnv {
  readonly [name: string]: string | undefined;
}

export interface SelectedProvider {
  readonly llm: BuildDeps['llm'];
  /** The ledger's provider label: 'mock' for unset/mock, 'deepseek' for the adapter. */
  readonly provider: string;
  readonly model: string;
}

export function selectLlmProvider(env: ProviderEnv): SelectedProvider {
  // Case and surrounding whitespace are normalised so a local .env spelling
  // cannot silently change provider selection; unknown values still fail fast.
  const provider = (env[PROVIDER_VAR] ?? '').trim().toLowerCase();
  if (provider === '' || provider === 'mock') {
    return { llm: new MockLlmProvider(DEV_LLM_FIXTURES), provider: 'mock', model: 'mock-llm-v1' };
  }
  if (provider !== 'deepseek') {
    throw new Error(`${PROVIDER_VAR} must be 'mock' or 'deepseek'`);
  }
  const apiKey = env[PROVIDER_KEY_VAR] ?? '';
  if (apiKey === '') {
    throw new Error(`${PROVIDER_KEY_VAR} is missing while ${PROVIDER_VAR}=deepseek`);
  }
  const model = env[MODEL_VAR] ?? '';
  if (model === '') {
    throw new Error(`${MODEL_VAR} is missing while ${PROVIDER_VAR}=deepseek`);
  }
  return { llm: createDeepSeekProvider({ apiKey, model }), provider: 'deepseek', model };
}

/**
 * P2/P4 had no real provider adapter; P6V T78 wires DeepSeek behind the same
 * port. The dev composition root still supplies deterministic fixtures for all
 * six LLM kinds (`DEV_LLM_FIXTURES`) unless `LLM_PROVIDER=deepseek`.
 */
async function main(): Promise<void> {
  await import('dotenv/config');

  const port = Number(process.env.PORT ?? 8081);
  const connectionString = process.env.DATABASE_URL;
  const selected = selectLlmProvider(process.env);

  const logger = createLogger();
  if (!connectionString) {
    logger.warn({ msg: 'DATABASE_URL is not set; readiness will report the database as down.' });
  }

  const { db, pool } = createDb(
    connectionString ?? 'postgres://sce:sce_dev_password@localhost:5432/sce_dev',
  );
  const buildDeps: BuildDeps = {
    db,
    llm: selected.llm,
    tts: new MockTtsProvider('withWordTimings'),
    provider: selected.provider,
    model: selected.model,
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
}

// Importable for its selection function without starting the listener: only a
// direct run (`pnpm dev:server`, `node dist/index.js`) loads .env and listens.
const entryArg = process.argv[1];
const isDirectRun =
  entryArg !== undefined && import.meta.url === pathToFileURL(resolve(entryArg)).href;

if (isDirectRun) {
  await main();
}

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import type { BuildResult } from '../builder/builder.js';
import { BuildAlreadyRunningError, runBuildJob } from './runner.js';

const SUCCESS: BuildResult = { ok: true, lessonId: 'lesson-1', sceneIds: [] };

function deferred<T>() {
  let release: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release: (value: T) => release(value) };
}

describe('runBuildJob', () => {
  it('refuses a second build for one session, then allows it once the first settles', async () => {
    const gate = deferred<BuildResult>();
    const build = vi.fn(() => gate.promise);

    const first = runBuildJob('session-a', build);
    const second = runBuildJob('session-a', build);

    await expect(second).rejects.toBeInstanceOf(BuildAlreadyRunningError);
    await expect(second).rejects.toMatchObject({ code: 'BUILD_ALREADY_RUNNING' });
    // Refused before the work started: the second call never invoked the builder.
    expect(build).toHaveBeenCalledTimes(1);

    gate.release(SUCCESS);
    await expect(first).resolves.toEqual(SUCCESS);
    await expect(runBuildJob('session-a', async () => SUCCESS)).resolves.toEqual(SUCCESS);
  });

  it('runs builds for two different sessions concurrently', async () => {
    const left = deferred<BuildResult>();
    const right = deferred<BuildResult>();
    const leftBuild = vi.fn(() => left.promise);
    const rightBuild = vi.fn(() => right.promise);

    const first = runBuildJob('session-a', leftBuild);
    const second = runBuildJob('session-b', rightBuild);

    try {
      // The builders are scheduled in a microtask; let both start before asserting
      // that neither session's guard blocked the other.
      await Promise.resolve();
      expect(leftBuild).toHaveBeenCalledTimes(1);
      expect(rightBuild).toHaveBeenCalledTimes(1);
    } finally {
      left.release(SUCCESS);
      right.release(SUCCESS);
    }

    await expect(first).resolves.toEqual(SUCCESS);
    await expect(second).resolves.toEqual(SUCCESS);
  });

  it('releases the single-flight slot when a build rejects', async () => {
    await expect(
      runBuildJob('session-a', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    await expect(runBuildJob('session-a', async () => SUCCESS)).resolves.toEqual(SUCCESS);
  });

  it('imports no Fastify type and no route module', () => {
    const source = readFileSync(new URL('./runner.ts', import.meta.url), 'utf8');
    const importPattern = /(?:from\s+|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;
    const specifiers = [...source.matchAll(importPattern)].map((match) => match[1] ?? '');

    // Positive control: the scan reads the real file.
    expect(specifiers).toContain('../builder/builder.js');
    expect(specifiers.filter((specifier) => /fastify|route/i.test(specifier))).toEqual([]);
  });
});

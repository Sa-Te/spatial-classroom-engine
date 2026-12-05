import type { BuildResult } from '../builder/builder.js';

/** A second build for one session is a refusal, not a queue entry. */
export class BuildAlreadyRunningError extends Error {
  readonly code = 'BUILD_ALREADY_RUNNING' as const;
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(`a build is already running for session ${sessionId}`);
    this.name = 'BuildAlreadyRunningError';
    this.sessionId = sessionId;
  }
}
export type BuildJob = () => Promise<BuildResult>;

/** Single-flight per session: one process for P2, a real queue for a cluster (P7, §15). */
const inFlight = new Map<string, Promise<BuildResult>>();

export function runBuildJob(sessionId: string, build: BuildJob): Promise<BuildResult> {
  if (inFlight.has(sessionId)) return Promise.reject(new BuildAlreadyRunningError(sessionId));
  // Registered before the first await, so a second call in the same tick sees it.
  const running = Promise.resolve()
    .then(build)
    .finally(() => inFlight.delete(sessionId));
  inFlight.set(sessionId, running);
  return running;
}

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

export type StartBuildResult =
  | { readonly started: true; readonly done: Promise<BuildResult> }
  | { readonly started: false; readonly code: 'BUILD_ALREADY_RUNNING' };

/** Single-flight per session: one process for P2, a real queue for a cluster (P7, §15). */
const inFlight = new Map<string, Promise<BuildResult>>();

/**
 * Claims the slot synchronously, so a route can answer 202 or 409 without
 * racing the build. The caller owns `done`'s rejection: the failure is already
 * in `build_events`, and an unhandled rejection would be the only symptom here.
 */
export function startBuildJob(sessionId: string, build: BuildJob): StartBuildResult {
  if (inFlight.has(sessionId)) return { started: false, code: 'BUILD_ALREADY_RUNNING' };
  // Registered before the first await, so a second call in the same tick sees it.
  const running = Promise.resolve()
    .then(build)
    .finally(() => inFlight.delete(sessionId));
  inFlight.set(sessionId, running);
  return { started: true, done: running };
}

export function runBuildJob(sessionId: string, build: BuildJob): Promise<BuildResult> {
  const started = startBuildJob(sessionId, build);
  return started.started ? started.done : Promise.reject(new BuildAlreadyRunningError(sessionId));
}

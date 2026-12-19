/**
 * The outbound fetch guard (docs/ROADMAP.md frozen decisions `P6-ssrf`,
 * `P6-ssrf-redirects`, `P6-ssrf-timeout`, `P6-ssrf-fetch-injection`).
 *
 * Every URL and every redirect hop is validated by the pure allowlist before
 * the injected fetch sees it. Redirects are never followed automatically: the
 * fetch is called with `redirect: 'manual'`, each 3xx Location is resolved
 * against the current URL and re-validated, at most three redirects are
 * followed, and one timeout covers the whole call. The fetch implementation is
 * injected so tests run with a fake and no network.
 */
import { validateOutboundUrl, type OutboundRefusalCode } from './allowlist.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export interface FetchInit {
  readonly redirect: 'manual';
  readonly signal: AbortSignal;
}

export type GuardedFetchImpl = (url: string, init: FetchInit) => Promise<Response>;

export interface GuardedFetchOptions {
  readonly allowedHosts?: readonly string[];
  readonly fetchImpl: GuardedFetchImpl;
  /** Defaults to 10 000 ms; must be a positive finite number. */
  readonly timeoutMs?: number;
}

export type GuardedFetchRefusalCode =
  OutboundRefusalCode | 'TOO_MANY_REDIRECTS' | 'TIMEOUT' | 'INVALID_TIMEOUT' | 'FETCH_FAILED';

export interface GuardedFetchAllow {
  readonly ok: true;
  readonly url: string;
  readonly response: Response;
}

export interface GuardedFetchRefusal {
  readonly ok: false;
  readonly code: GuardedFetchRefusalCode;
  readonly offendingValue: string;
  readonly rule: string;
  /** 0 is the initial URL; each followed redirect increments it by one. */
  readonly hopIndex: number;
  /** Present on TOO_MANY_REDIRECTS: the redirect count the chain demanded. */
  readonly hopCount?: number;
}

export type GuardedFetchResult = GuardedFetchAllow | GuardedFetchRefusal;

function timeoutRefusal(timeoutMs: number, hopIndex: number): GuardedFetchRefusal {
  return {
    ok: false,
    code: 'TIMEOUT',
    offendingValue: `${timeoutMs}ms`,
    rule: 'outbound-timeout',
    hopIndex,
  };
}

async function followHops(
  rawUrl: string,
  options: GuardedFetchOptions,
  signal: AbortSignal,
  onHop: (hopIndex: number) => void,
): Promise<GuardedFetchResult> {
  let currentUrl = rawUrl;

  for (let hopIndex = 0; ; hopIndex += 1) {
    onHop(hopIndex);

    const validation = validateOutboundUrl(currentUrl, { allowedHosts: options.allowedHosts });
    if (!validation.ok) {
      return { ...validation, hopIndex };
    }

    let response: Response;
    try {
      response = await options.fetchImpl(validation.url.href, { redirect: 'manual', signal });
    } catch {
      return {
        ok: false,
        code: 'FETCH_FAILED',
        offendingValue: validation.url.href,
        rule: 'fetch-rejected',
        hopIndex,
      };
    }

    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || location === null) {
      return { ok: true, url: validation.url.href, response };
    }

    if (hopIndex >= MAX_REDIRECTS) {
      const redirectCount = hopIndex + 1;
      return {
        ok: false,
        code: 'TOO_MANY_REDIRECTS',
        offendingValue: String(redirectCount),
        rule: 'max-3-redirects',
        hopIndex,
        hopCount: redirectCount,
      };
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(location, validation.url);
    } catch {
      return {
        ok: false,
        code: 'MALFORMED_URL',
        offendingValue: location,
        rule: 'absolute-url',
        hopIndex: hopIndex + 1,
      };
    }
    currentUrl = nextUrl.href;
  }
}

/**
 * Fetches a URL through the injected fetch implementation under the allowlist
 * rules. Resolves to a typed result in every case — validation refusal, too
 * many redirects, timeout or fetch rejection are values, not thrown errors.
 */
export async function guardedFetch(
  rawUrl: string,
  options: GuardedFetchOptions,
): Promise<GuardedFetchResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return {
      ok: false,
      code: 'INVALID_TIMEOUT',
      offendingValue: String(timeoutMs),
      rule: 'positive-finite-ms',
      hopIndex: 0,
    };
  }

  const controller = new AbortController();
  let currentHopIndex = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<GuardedFetchResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(timeoutRefusal(timeoutMs, currentHopIndex));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      followHops(rawUrl, options, controller.signal, (hopIndex) => {
        currentHopIndex = hopIndex;
      }),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

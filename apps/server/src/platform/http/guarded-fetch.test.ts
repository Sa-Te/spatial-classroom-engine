import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  guardedFetch,
  type FetchInit,
  type GuardedFetchImpl,
  type GuardedFetchResult,
} from './guarded-fetch.js';

// Every test injects a fake fetch and asserts it was the only fetch touched:
// no server is listening, the global fetch is spied to throw, and the fake
// never sees the planted real-looking URL. The guard's timeout tests use small
// injected values (never the 10 s default except one fake-timer boundary test).

const PLANTED_REAL_URL = 'https://93.184.216.34/sentinel';

interface RecordedCall {
  readonly url: string;
  readonly init: FetchInit;
}

function recordingFake(handler: (url: string) => Response | Promise<Response>): {
  readonly impl: GuardedFetchImpl;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const impl: GuardedFetchImpl = async (url, init) => {
    calls.push({ url, init });
    return await handler(url);
  };
  return { impl, calls };
}

function refusalOf(result: GuardedFetchResult) {
  if (result.ok) throw new Error(`expected a refusal, got allow for ${result.url}`);
  return result;
}

describe('guardedFetch — injected fetch and manual redirects', () => {
  it('calls the injected fetch with redirect manual and returns the response', async () => {
    const fake = recordingFake(() => new Response('ok', { status: 200 }));

    const result = await guardedFetch('https://example.com/lesson', {
      allowedHosts: ['example.com'],
      fetchImpl: fake.impl,
      timeoutMs: 100,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected allow');
    expect(result.url).toBe('https://example.com/lesson');
    expect(result.response.status).toBe(200);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe('https://example.com/lesson');
    expect(fake.calls[0]?.init.redirect).toBe('manual');
    expect(fake.calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('never touches the global fetch and never reaches the planted real URL', async () => {
    const networkSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('global fetch was called');
    });
    const seen: string[] = [];
    const fake = recordingFake((url) => {
      seen.push(url);
      if (url === PLANTED_REAL_URL) throw new Error('planted real URL was reached');
      return new Response('ok', { status: 200 });
    });

    try {
      const result = await guardedFetch('https://example.com/public', {
        allowedHosts: ['example.com'],
        fetchImpl: fake.impl,
        timeoutMs: 100,
      });

      expect(result.ok).toBe(true);
      expect(networkSpy).not.toHaveBeenCalled();
      expect(seen).toEqual(['https://example.com/public']);
      expect(seen).not.toContain(PLANTED_REAL_URL);
    } finally {
      networkSpy.mockRestore();
    }
  });

  it.each([
    { url: 'not a url', allowedHosts: ['example.com'], code: 'MALFORMED_URL' },
    { url: 'http://example.com/', allowedHosts: ['example.com'], code: 'SCHEME_NOT_ALLOWED' },
    { url: 'https://example.com/', allowedHosts: [], code: 'HOST_NOT_ALLOWED' },
    { url: 'https://127.0.0.1/', allowedHosts: ['127.0.0.1'], code: 'ADDRESS_BLOCKED' },
  ])(
    'refuses $url as $code at hop 0 before calling fetchImpl',
    async ({ url, allowedHosts, code }) => {
      const fake = recordingFake(() => new Response('ok', { status: 200 }));

      const result = refusalOf(
        await guardedFetch(url, { allowedHosts, fetchImpl: fake.impl, timeoutMs: 100 }),
      );

      expect(result.code).toBe(code);
      expect(result.hopIndex).toBe(0);
      expect(fake.calls).toEqual([]);
    },
  );
});

describe('guardedFetch — redirect re-validation', () => {
  it('refuses a 302 to a private address, naming hop index 1, without fetching it', async () => {
    const fake = recordingFake((url) =>
      url === 'https://example.com/start'
        ? new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/secret' } })
        : new Response('secret', { status: 200 }),
    );

    const result = refusalOf(
      await guardedFetch('https://example.com/start', {
        // Allowlisting the private IP proves the address rule itself fired.
        allowedHosts: ['example.com', '127.0.0.1'],
        fetchImpl: fake.impl,
        timeoutMs: 100,
      }),
    );

    expect(result.code).toBe('ADDRESS_BLOCKED');
    expect(result.hopIndex).toBe(1);
    expect(result.offendingValue).toBe('127.0.0.1');
    expect(result.rule).toBe('127.0.0.0/8');
    expect(fake.calls.map((call) => call.url)).toEqual(['https://example.com/start']);
  });

  it('refuses a 302 that changes scheme with SCHEME_NOT_ALLOWED at hop index 1', async () => {
    const fake = recordingFake(
      () =>
        new Response(null, { status: 302, headers: { location: 'http://example.com/downgrade' } }),
    );

    const result = refusalOf(
      await guardedFetch('https://example.com/start', {
        allowedHosts: ['example.com'],
        fetchImpl: fake.impl,
        timeoutMs: 100,
      }),
    );

    expect(result.code).toBe('SCHEME_NOT_ALLOWED');
    expect(result.hopIndex).toBe(1);
    expect(result.offendingValue).toBe('http');
    expect(result.rule).toBe('https-only');
    expect(fake.calls).toHaveLength(1);
  });

  it('refuses a 302 to an un-allowlisted host at hop index 1', async () => {
    const fake = recordingFake(
      () =>
        new Response(null, { status: 302, headers: { location: 'https://evil-example.com/x' } }),
    );

    const result = refusalOf(
      await guardedFetch('https://example.com/start', {
        allowedHosts: ['example.com'],
        fetchImpl: fake.impl,
        timeoutMs: 100,
      }),
    );

    expect(result.code).toBe('HOST_NOT_ALLOWED');
    expect(result.hopIndex).toBe(1);
    expect(result.offendingValue).toBe('evil-example.com');
  });

  it('refuses a protocol-relative Location to loopback at hop index 1', async () => {
    const fake = recordingFake(
      () => new Response(null, { status: 302, headers: { location: '//127.0.0.1/secret' } }),
    );

    const result = refusalOf(
      await guardedFetch('https://example.com/start', {
        allowedHosts: ['example.com', '127.0.0.1'],
        fetchImpl: fake.impl,
        timeoutMs: 100,
      }),
    );

    expect(result.code).toBe('ADDRESS_BLOCKED');
    expect(result.hopIndex).toBe(1);
    expect(fake.calls).toHaveLength(1);
  });

  it('follows a 302 to another allowlisted public host with manual mode on both hops', async () => {
    const fake = recordingFake((url) =>
      url === 'https://example.com/start'
        ? new Response(null, {
            status: 302,
            headers: { location: 'https://cdn.example.org/lesson' },
          })
        : new Response('ok', { status: 200 }),
    );

    const result = await guardedFetch('https://example.com/start', {
      allowedHosts: ['example.com', 'cdn.example.org'],
      fetchImpl: fake.impl,
      timeoutMs: 100,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected redirect to be allowed');
    expect(result.url).toBe('https://cdn.example.org/lesson');
    expect(result.response.status).toBe(200);
    expect(fake.calls.map((call) => call.url)).toEqual([
      'https://example.com/start',
      'https://cdn.example.org/lesson',
    ]);
    expect(fake.calls.every((call) => call.init.redirect === 'manual')).toBe(true);
  });

  it('resolves a relative Location against the current URL before validating', async () => {
    const fake = recordingFake((url) =>
      url === 'https://example.com/start'
        ? new Response(null, { status: 302, headers: { location: '/next' } })
        : new Response('ok', { status: 200 }),
    );

    const result = await guardedFetch('https://example.com/start', {
      allowedHosts: ['example.com'],
      fetchImpl: fake.impl,
      timeoutMs: 100,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected relative redirect to be allowed');
    expect(result.url).toBe('https://example.com/next');
    expect(fake.calls.map((call) => call.url)).toEqual([
      'https://example.com/start',
      'https://example.com/next',
    ]);
  });

  it('refuses a malformed Location at hop index 1 as MALFORMED_URL', async () => {
    const fake = recordingFake(
      () => new Response(null, { status: 302, headers: { location: 'https://[bad' } }),
    );

    const result = refusalOf(
      await guardedFetch('https://example.com/start', {
        allowedHosts: ['example.com'],
        fetchImpl: fake.impl,
        timeoutMs: 100,
      }),
    );

    expect(result.code).toBe('MALFORMED_URL');
    expect(result.hopIndex).toBe(1);
    expect(result.offendingValue).toBe('https://[bad');
  });

  it('returns a 3xx response without a Location header instead of following it', async () => {
    const fake = recordingFake(() => new Response(null, { status: 304 }));

    const result = await guardedFetch('https://example.com/start', {
      allowedHosts: ['example.com'],
      fetchImpl: fake.impl,
      timeoutMs: 100,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected 304 to be returned as a response');
    expect(result.response.status).toBe(304);
    expect(fake.calls).toHaveLength(1);
  });

  it('allows exactly three redirects', async () => {
    let remaining = 3;
    const fake = recordingFake(() => {
      if (remaining > 0) {
        remaining -= 1;
        return new Response(null, { status: 302, headers: { location: '/next' } });
      }
      return new Response('done', { status: 200 });
    });

    const result = await guardedFetch('https://example.com/hop0', {
      allowedHosts: ['example.com'],
      fetchImpl: fake.impl,
      timeoutMs: 100,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected three redirects to be allowed');
    expect(result.response.status).toBe(200);
    expect(fake.calls.map((call) => call.url)).toEqual([
      'https://example.com/hop0',
      'https://example.com/next',
      'https://example.com/next',
      'https://example.com/next',
    ]);
  });

  it('refuses a chain of four redirects for exceeding three hops and names the count', async () => {
    const fake = recordingFake(
      (url) => new Response(null, { status: 302, headers: { location: `${url}/next` } }),
    );

    const result = refusalOf(
      await guardedFetch('https://example.com/hop0', {
        allowedHosts: ['example.com'],
        fetchImpl: fake.impl,
        timeoutMs: 100,
      }),
    );

    expect(result.code).toBe('TOO_MANY_REDIRECTS');
    expect(result.hopCount).toBe(4);
    expect(result.hopIndex).toBe(3);
    expect(fake.calls.map((call) => call.url)).toEqual([
      'https://example.com/hop0',
      'https://example.com/hop0/next',
      'https://example.com/hop0/next/next',
      'https://example.com/hop0/next/next/next',
    ]);
  });
});

describe('guardedFetch — timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns a typed TIMEOUT refusal when a small injected timeout expires on a pending fetch', async () => {
    let capturedSignal: AbortSignal | undefined;
    const impl: GuardedFetchImpl = (_url, init) => {
      capturedSignal = init.signal;
      return new Promise<Response>(() => {});
    };

    const result = refusalOf(
      await guardedFetch('https://example.com/slow', {
        allowedHosts: ['example.com'],
        fetchImpl: impl,
        timeoutMs: 20,
      }),
    );

    expect(result.code).toBe('TIMEOUT');
    expect(result.rule).toBe('outbound-timeout');
    expect(result.offendingValue).toBe('20ms');
    expect(result.hopIndex).toBe(0);
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('turns an AbortError caused by the timeout into a TIMEOUT refusal, not a rejection', async () => {
    const impl: GuardedFetchImpl = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });

    const result = refusalOf(
      await guardedFetch('https://example.com/slow', {
        allowedHosts: ['example.com'],
        fetchImpl: impl,
        timeoutMs: 15,
      }),
    );

    expect(result.code).toBe('TIMEOUT');
    expect(result.offendingValue).toBe('15ms');
  });

  it('defaults to a 10 000 ms timeout', async () => {
    vi.useFakeTimers();
    const impl: GuardedFetchImpl = () => new Promise<Response>(() => {});
    let settled = false;
    const promise = guardedFetch('https://example.com/slow', {
      allowedHosts: ['example.com'],
      fetchImpl: impl,
    });
    void promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const result = refusalOf(await promise);
    expect(result.code).toBe('TIMEOUT');
    expect(result.offendingValue).toBe('10000ms');
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses invalid timeoutMs %p as INVALID_TIMEOUT without calling fetchImpl',
    async (timeoutMs) => {
      const fake = recordingFake(() => new Response('ok', { status: 200 }));

      const result = refusalOf(
        await guardedFetch('https://example.com/lesson', {
          allowedHosts: ['example.com'],
          fetchImpl: fake.impl,
          timeoutMs,
        }),
      );

      expect(result.code).toBe('INVALID_TIMEOUT');
      expect(result.rule).toBe('positive-finite-ms');
      expect(fake.calls).toEqual([]);
    },
  );
});

describe('guardedFetch — fetch rejection', () => {
  it('returns a typed FETCH_FAILED refusal when the injected fetch rejects', async () => {
    const impl: GuardedFetchImpl = () => Promise.reject(new Error('socket hang up'));

    const result = refusalOf(
      await guardedFetch('https://example.com/lesson', {
        allowedHosts: ['example.com'],
        fetchImpl: impl,
        timeoutMs: 100,
      }),
    );

    expect(result.code).toBe('FETCH_FAILED');
    expect(result.rule).toBe('fetch-rejected');
    expect(result.hopIndex).toBe(0);
    expect(result.offendingValue).toBe('https://example.com/lesson');
  });
});

// Wiring pin (frozen decisions `P6-ssrf-allowlist`, `P6V-wiring`,
// `P6V-pins-updated`; amends `P6-ssrf-unwired-pin`): nothing under
// apps/server/src outside platform/ imports the guard, and the DeepSeek adapter
// (platform/llm/deepseek.ts) is the production caller that imports
// `guardedFetch` with api.deepseek.com allowlisted. A planted import outside
// platform/ still fails this scan.
const SRC_DIR = fileURLToPath(new URL('../../', import.meta.url));
const PLATFORM_DIR = join(SRC_DIR, 'platform');
const DEEPSEEK_FILE = 'platform/llm/deepseek.ts';

interface ScannedSource {
  /** Relative to apps/server/src, so a failure names the file a reader knows. */
  readonly path: string;
  readonly source: string;
}

interface GuardImport {
  readonly file: string;
  readonly specifier: string;
}

function collectNonTestSources(directory: string, root: string): ScannedSource[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectNonTestSources(fullPath, root);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    const path = fullPath.slice(root.length).replaceAll('\\', '/');
    return [{ path, source: readFileSync(fullPath, 'utf8') }];
  });
}

const SPECIFIER_PATTERN = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;

function specifiersIn(source: string): string[] {
  return [...source.matchAll(SPECIFIER_PATTERN)].map((match) => match[1] ?? '');
}

function isGuardSpecifier(specifier: string): boolean {
  return /(?:^|\/)(?:allowlist|guarded-fetch)(?:\.js)?$/.test(specifier);
}

function guardImportOffenders(files: readonly ScannedSource[]): GuardImport[] {
  return files
    .filter((file) => !file.path.startsWith('platform/'))
    .flatMap((file) =>
      specifiersIn(file.source)
        .filter(isGuardSpecifier)
        .map((specifier) => ({ file: file.path, specifier })),
    );
}

describe('wiring pin', () => {
  it('is imported by no file under apps/server/src outside platform/', () => {
    const files = collectNonTestSources(SRC_DIR, SRC_DIR);
    // A scan over zero files would satisfy the pin for the wrong reason.
    expect(files.length).toBeGreaterThan(0);
    expect(files.some((file) => file.path === 'platform/boundary.test.ts')).toBe(false);
    const offenders = guardImportOffenders(files);
    expect(offenders.map((offender) => `${offender.file} imports ${offender.specifier}`)).toEqual(
      [],
    );
  });

  it('deepseek.ts is the production caller and imports guardedFetch with api.deepseek.com allowlisted', () => {
    const files = collectNonTestSources(SRC_DIR, SRC_DIR);
    const adapter = files.find((file) => file.path === DEEPSEEK_FILE);
    if (adapter === undefined) throw new Error(`expected ${DEEPSEEK_FILE} in the scan`);
    expect(specifiersIn(adapter.source).filter(isGuardSpecifier)).toEqual([
      '../http/guarded-fetch.js',
    ]);
    expect(adapter.source).toContain('https://api.deepseek.com/chat/completions');
    expect(adapter.source).toMatch(/allowedHosts:\s*\['api\.deepseek\.com'\]/);
  });

  it('detects a planted import of either guard module outside platform/', () => {
    const planted: ScannedSource[] = [
      {
        path: 'modules/leak.ts',
        source: "import { guardedFetch } from '../platform/http/guarded-fetch.js';",
      },
      {
        path: 'modules/allowlist-leak.ts',
        source: "import { validateOutboundUrl } from '../platform/http/allowlist.js';",
      },
      {
        path: 'platform/http/some-adapter.ts',
        source: "import { guardedFetch } from './guarded-fetch.js';",
      },
    ];

    expect(guardImportOffenders(planted)).toEqual([
      { file: 'modules/leak.ts', specifier: '../platform/http/guarded-fetch.js' },
      { file: 'modules/allowlist-leak.ts', specifier: '../platform/http/allowlist.js' },
    ]);
  });

  it('scans the tree that contains the guard modules', () => {
    const files = collectNonTestSources(SRC_DIR, SRC_DIR);
    expect(files.map((file) => file.path)).toContain('platform/http/allowlist.ts');
    expect(files.map((file) => file.path)).toContain('platform/http/guarded-fetch.ts');
    expect(PLATFORM_DIR.endsWith('platform')).toBe(true);
  });
});

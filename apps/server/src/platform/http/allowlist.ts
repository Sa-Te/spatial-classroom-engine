/**
 * Pure outbound URL rules for the SSRF guard (docs/ROADMAP.md frozen decisions
 * `P6-ssrf-scheme`, `P6-ssrf-allowlist`, `P6-ssrf-addresses`).
 *
 * No I/O, no clock, no DNS: a hostname is allowed only by exact allowlist match
 * here, and the addresses it resolves to are checked by the second function
 * `validateResolvedAddresses`. The platform boundary test forbids node:net
 * under `platform/`, so IPv4/IPv6 parsing is hand-written.
 */

export type OutboundRefusalCode =
  'SCHEME_NOT_ALLOWED' | 'HOST_NOT_ALLOWED' | 'ADDRESS_BLOCKED' | 'MALFORMED_URL';

export interface OutboundRefusal {
  readonly ok: false;
  readonly code: OutboundRefusalCode;
  /** The value that offended, e.g. the scheme, the host or the raw URL. */
  readonly offendingValue: string;
  /** The rule that fired, e.g. a CIDR range or `host-allowlist`. */
  readonly rule: string;
}

export interface AllowedOutboundUrl {
  readonly ok: true;
  readonly url: URL;
  /** Lowercase hostname without IPv6 brackets. */
  readonly host: string;
}

export type OutboundUrlResult = AllowedOutboundUrl | OutboundRefusal;

export interface BlockedAddress {
  readonly address: string;
  readonly rule: string;
}

const ALLOWED_SCHEME = 'https:';
const UNPARSEABLE_ADDRESS_RULE = 'unparseable-address';

type Ipv4 = readonly [number, number, number, number];
type Ipv6 = readonly [number, number, number, number, number, number, number, number];

function strictOctet(part: string): boolean {
  // Leading zeros are refused so `010.0.0.1` cannot be read as octal by a
  // different parser than this one.
  return /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255;
}

function parseIpv4(raw: string): Ipv4 | null {
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  if (!parts.every(strictOctet)) return null;
  const [a, b, c, d] = parts.map(Number);
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
  return [a, b, c, d];
}

function toIpv6(groups: readonly number[]): Ipv6 | null {
  if (groups.length !== 8) return null;
  const [a, b, c, d, e, f, g, h] = groups;
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined ||
    e === undefined ||
    f === undefined ||
    g === undefined ||
    h === undefined
  ) {
    return null;
  }
  return [a, b, c, d, e, f, g, h];
}

function parseHextets(part: string): number[] | null {
  if (part === '') return [];
  const groups: number[] = [];
  for (const group of part.split(':')) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    groups.push(Number.parseInt(group, 16));
  }
  return groups;
}

/**
 * Hand-written IPv6 parser: lowercase, one optional `::` compression, and an
 * embedded dotted IPv4 tail (`::ffff:127.0.0.1`). Any other shape is null.
 */
function parseIpv6(raw: string): Ipv6 | null {
  if (raw.length === 0 || raw.length > 45) return null;
  let text = raw.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(text)) return null;

  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':');
    if (lastColon < 0) return null;
    const embedded = parseIpv4(text.slice(lastColon + 1));
    if (embedded === null) return null;
    const high = ((embedded[0] << 8) | embedded[1]).toString(16);
    const low = ((embedded[2] << 8) | embedded[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  if (halves.length === 2) {
    const left = parseHextets(halves[0] ?? '');
    const right = parseHextets(halves[1] ?? '');
    if (left === null || right === null) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    return toIpv6([...left, ...Array<number>(missing).fill(0), ...right]);
  }
  const groups = parseHextets(text);
  if (groups === null || groups.length !== 8) return null;
  return toIpv6(groups);
}

function blockedIpv4Rule([a, b]: Ipv4): string | null {
  if (a === 0) return '0.0.0.0/8';
  if (a === 10) return '10.0.0.0/8';
  if (a === 100 && b >= 64 && b <= 127) return '100.64.0.0/10';
  if (a === 127) return '127.0.0.0/8';
  if (a === 169 && b === 254) return '169.254.0.0/16';
  if (a === 172 && b >= 16 && b <= 31) return '172.16.0.0/12';
  if (a === 192 && b === 168) return '192.168.0.0/16';
  if (a === 198 && (b === 18 || b === 19)) return '198.18.0.0/15';
  if (a >= 224 && a <= 239) return '224.0.0.0/4';
  if (a >= 240) return '240.0.0.0/4';
  return null;
}

function blockedIpv6Rule([h0, h1, h2, h3, h4, h5, h6, h7]: Ipv6): string | null {
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0 &&
    h6 === 0 &&
    h7 === 0
  ) {
    return '::/128';
  }
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0 &&
    h6 === 0 &&
    h7 === 1
  ) {
    return '::1/128';
  }
  // IPv4-mapped ::ffff:0:0/96 carries an IPv4 address in the last 32 bits; the
  // reported rule is the IPv4 range that blocked the unwrapped address.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return blockedIpv4Rule([h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff]);
  }
  if ((h0 & 0xfe00) === 0xfc00) return 'fc00::/7';
  if ((h0 & 0xffc0) === 0xfe80) return 'fe80::/10';
  if (h0 === 0x2001 && h1 === 0x0db8) return '2001:db8::/32';
  return null;
}

/** Returns the blocking rule, or `undefined` when the address is not blocked. */
function blockedAddressRule(address: string): string | undefined {
  const v4 = parseIpv4(address);
  if (v4 !== null) return blockedIpv4Rule(v4) ?? undefined;
  if (address.includes(':')) {
    const v6 = parseIpv6(address);
    if (v6 === null) return UNPARSEABLE_ADDRESS_RULE;
    return blockedIpv6Rule(v6) ?? undefined;
  }
  return UNPARSEABLE_ADDRESS_RULE;
}

function normaliseHost(rawHost: string): string {
  const lower = rawHost.toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

/**
 * Blocks a host that is an IP literal. Returns `undefined` for a hostname or an
 * allowed IP literal.
 */
function blockedLiteralHostRule(host: string): string | undefined {
  const v4 = parseIpv4(host);
  if (v4 !== null) return blockedIpv4Rule(v4) ?? undefined;
  if (host.includes(':')) {
    const v6 = parseIpv6(host);
    if (v6 === null) return UNPARSEABLE_ADDRESS_RULE;
    return blockedIpv6Rule(v6) ?? undefined;
  }
  return undefined;
}

/**
 * Validates one outbound URL: https only, host exactly on the explicit
 * allowlist (deny by default), and a literal IP host range-checked directly.
 * Never throws and never returns undefined; every refusal names the offending
 * value and the rule that fired.
 */
export function validateOutboundUrl(
  rawUrl: string,
  options: { readonly allowedHosts?: readonly string[] } = {},
): OutboundUrlResult {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, code: 'MALFORMED_URL', offendingValue: rawUrl, rule: 'absolute-url' };
  }

  if (url.protocol !== ALLOWED_SCHEME) {
    return {
      ok: false,
      code: 'SCHEME_NOT_ALLOWED',
      offendingValue: url.protocol.slice(0, -1),
      rule: 'https-only',
    };
  }

  const host = normaliseHost(url.hostname);
  if (host.length === 0) {
    return { ok: false, code: 'MALFORMED_URL', offendingValue: rawUrl, rule: 'absolute-url' };
  }

  const allowedHosts = options.allowedHosts ?? [];
  const allowlisted = allowedHosts.some((entry) => normaliseHost(entry) === host);
  if (!allowlisted) {
    return { ok: false, code: 'HOST_NOT_ALLOWED', offendingValue: host, rule: 'host-allowlist' };
  }

  const blockedRule = blockedLiteralHostRule(host);
  if (blockedRule !== undefined) {
    return { ok: false, code: 'ADDRESS_BLOCKED', offendingValue: host, rule: blockedRule };
  }

  return { ok: true, url, host };
}

/**
 * Checks every resolved address and returns the blocked ones, preserving input
 * order. A malformed address is blocked (fail closed), never skipped.
 */
export function validateResolvedAddresses(addresses: readonly string[]): readonly BlockedAddress[] {
  const blocked: BlockedAddress[] = [];
  for (const address of addresses) {
    const rule = blockedAddressRule(address);
    if (rule !== undefined) blocked.push({ address, rule });
  }
  return blocked;
}

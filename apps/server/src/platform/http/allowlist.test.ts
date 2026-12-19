import { describe, expect, it } from 'vitest';
import {
  validateOutboundUrl,
  validateResolvedAddresses,
  type OutboundUrlResult,
} from './allowlist.js';

// The allowlist is the pure half of the SSRF guard (frozen decisions
// `P6-ssrf-scheme`, `P6-ssrf-allowlist`, `P6-ssrf-addresses`). Every case below
// is local data: no DNS, no clock, no network, no DOM.

const ALLOW_EXAMPLE = { allowedHosts: ['example.com'] } as const;

function refused(result: OutboundUrlResult) {
  if (result.ok) throw new Error(`expected a refusal, got allow for ${result.url.href}`);
  return result;
}

interface RangeCase {
  readonly rule: string;
  readonly inside: readonly string[];
  readonly outside: readonly string[];
}

// One row per frozen range, each with in-range cases (including the exact
// boundaries that make the CIDR mask easy to get wrong) and out-of-range
// neighbours that belong to no listed range.
const IPV4_RANGES: readonly RangeCase[] = [
  { rule: '0.0.0.0/8', inside: ['0.0.0.0', '0.255.255.255'], outside: ['1.0.0.0'] },
  {
    rule: '10.0.0.0/8',
    inside: ['10.0.0.0', '10.1.2.3', '10.255.255.255'],
    outside: ['9.255.255.255', '11.0.0.0'],
  },
  {
    rule: '100.64.0.0/10',
    inside: ['100.64.0.0', '100.127.255.255'],
    outside: ['100.63.255.255', '100.128.0.0'],
  },
  {
    rule: '127.0.0.0/8',
    inside: ['127.0.0.0', '127.0.0.1', '127.255.255.255'],
    outside: ['126.255.255.255', '128.0.0.0'],
  },
  {
    rule: '169.254.0.0/16',
    inside: ['169.254.0.0', '169.254.169.254', '169.254.255.255'],
    outside: ['169.253.255.255', '169.255.0.0'],
  },
  {
    rule: '172.16.0.0/12',
    inside: ['172.16.0.0', '172.31.255.255'],
    outside: ['172.15.255.255', '172.32.0.0'],
  },
  {
    rule: '192.168.0.0/16',
    inside: ['192.168.0.0', '192.168.1.1', '192.168.255.255'],
    outside: ['192.167.255.255', '192.169.0.0'],
  },
  {
    rule: '198.18.0.0/15',
    inside: ['198.18.0.0', '198.19.255.255'],
    outside: ['198.17.255.255', '198.20.0.0'],
  },
  {
    rule: '224.0.0.0/4',
    inside: ['224.0.0.0', '239.255.255.255'],
    outside: ['223.255.255.255', '8.8.8.8'],
  },
  {
    rule: '240.0.0.0/4',
    inside: ['240.0.0.0', '255.255.255.255'],
    outside: ['8.8.8.8', '192.0.2.1'],
  },
];

const IPV6_RANGES: readonly RangeCase[] = [
  { rule: '::/128', inside: ['::', '0:0:0:0:0:0:0:0'], outside: ['2606:4700:4700::1111'] },
  { rule: '::1/128', inside: ['::1', '0:0:0:0:0:0:0:1'], outside: ['::2', '2606:4700:4700::1111'] },
  {
    rule: 'fc00::/7',
    inside: ['fc00::', 'fd12:3456:789a::1'],
    outside: ['fbff:ffff::1', 'fe00::1'],
  },
  {
    rule: 'fe80::/10',
    inside: ['fe80::', 'fe80::1', 'febf:ffff::1'],
    outside: ['fe7f:ffff::1', 'fec0::1'],
  },
  {
    rule: '2001:db8::/32',
    inside: ['2001:db8::', '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff'],
    outside: ['2001:db7:ffff::1', '2001:db9::1'],
  },
];

describe('validateOutboundUrl — malformed input', () => {
  const malformed = [
    '',
    'not a url',
    'https://',
    'https://[::1',
    '//example.com/lesson',
    'https://exa mple.com/lesson',
  ];

  it.each(malformed)('refuses %j with MALFORMED_URL and never throws', (url) => {
    const result = refused(validateOutboundUrl(url, ALLOW_EXAMPLE));
    expect(result.code).toBe('MALFORMED_URL');
    expect(result.offendingValue).toBe(url);
    expect(result.rule).toBe('absolute-url');
  });

  it('returns a defined discriminated result for every input', () => {
    expect(validateOutboundUrl('https://example.com/', ALLOW_EXAMPLE)).toBeDefined();
    expect(validateOutboundUrl('http://example.com/', ALLOW_EXAMPLE)).toBeDefined();
    expect(validateOutboundUrl('', ALLOW_EXAMPLE)).toBeDefined();
  });
});

describe('validateOutboundUrl — scheme rule', () => {
  const refusedSchemes = [
    { scheme: 'http', url: 'http://example.com/lesson' },
    { scheme: 'file', url: 'file:///etc/passwd' },
    { scheme: 'ftp', url: 'ftp://example.com/lesson' },
    { scheme: 'data', url: 'data:text/plain,hello' },
    { scheme: 'javascript', url: 'javascript:alert(1)' },
    { scheme: 'ws', url: 'ws://example.com/socket' },
    { scheme: 'gopher', url: 'gopher://example.com/' },
  ];

  it.each(refusedSchemes)(
    'refuses $scheme with SCHEME_NOT_ALLOWED naming the scheme',
    ({ scheme, url }) => {
      const result = refused(validateOutboundUrl(url, ALLOW_EXAMPLE));
      expect(result.code).toBe('SCHEME_NOT_ALLOWED');
      expect(result.offendingValue).toBe(scheme);
      expect(result.rule).toBe('https-only');
    },
  );

  it('accepts https and matches scheme and host case-insensitively', () => {
    const result = validateOutboundUrl('HTTPS://EXAMPLE.COM/lesson', ALLOW_EXAMPLE);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected https url to be allowed');
    expect(result.url.href).toBe('https://example.com/lesson');
    expect(result.host).toBe('example.com');
  });
});

describe('validateOutboundUrl — host allowlist', () => {
  it('denies by default when allowedHosts is missing or empty', () => {
    for (const options of [{}, { allowedHosts: [] }] as const) {
      const result = refused(validateOutboundUrl('https://example.com/lesson', options));
      expect(result.code).toBe('HOST_NOT_ALLOWED');
      expect(result.offendingValue).toBe('example.com');
      expect(result.rule).toBe('host-allowlist');
    }
  });

  const denied = [
    { url: 'https://evil-example.com/', allowedHosts: ['example.com'] },
    { url: 'https://example.com.evil.com/', allowedHosts: ['example.com'] },
    { url: 'https://sub.example.com/', allowedHosts: ['example.com'] },
    { url: 'https://a.example.com/', allowedHosts: ['*.example.com'] },
    { url: 'https://example.com/', allowedHosts: ['example.org', 'example.net'] },
  ];

  it.each(denied)('refuses $url when the allowlist is $allowedHosts', ({ url, allowedHosts }) => {
    const result = refused(validateOutboundUrl(url, { allowedHosts }));
    expect(result.code).toBe('HOST_NOT_ALLOWED');
    expect(result.rule).toBe('host-allowlist');
  });

  it('matches the host exactly and ignores the port', () => {
    const result = validateOutboundUrl('https://example.com:8443/lesson', ALLOW_EXAMPLE);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected allowlisted host on a port to be allowed');
    expect(result.host).toBe('example.com');
  });
});

describe('validateOutboundUrl — literal address hosts', () => {
  it('allows a public literal IP host that is allowlisted', () => {
    const result = validateOutboundUrl('https://93.184.216.34/', {
      allowedHosts: ['93.184.216.34'],
    });
    expect(result.ok).toBe(true);
  });

  it('blocks loopback IPv4 even when it is allowlisted', () => {
    const result = refused(
      validateOutboundUrl('https://127.0.0.1/admin', { allowedHosts: ['127.0.0.1'] }),
    );
    expect(result.code).toBe('ADDRESS_BLOCKED');
    expect(result.offendingValue).toBe('127.0.0.1');
    expect(result.rule).toBe('127.0.0.0/8');
  });

  it('blocks bracketed IPv6 loopback even when it is allowlisted', () => {
    const result = refused(validateOutboundUrl('https://[::1]/admin', { allowedHosts: ['::1'] }));
    expect(result.code).toBe('ADDRESS_BLOCKED');
    expect(result.offendingValue).toBe('::1');
    expect(result.rule).toBe('::1/128');
  });

  it('blocks an IPv4-mapped IPv6 loopback literal in URL form', () => {
    const result = refused(
      validateOutboundUrl('https://[::ffff:127.0.0.1]/admin', {
        allowedHosts: ['::ffff:7f00:1'],
      }),
    );
    expect(result.code).toBe('ADDRESS_BLOCKED');
    expect(result.offendingValue).toBe('::ffff:7f00:1');
    expect(result.rule).toBe('127.0.0.0/8');
  });

  it('checks the scheme and allowlist before the address rule', () => {
    // A host that is not allowlisted is refused as a host, not as an address:
    // the address check is the second gate, not a substitute for the allowlist.
    const result = refused(validateOutboundUrl('https://127.0.0.1/', ALLOW_EXAMPLE));
    expect(result.code).toBe('HOST_NOT_ALLOWED');
  });
});

describe('validateResolvedAddresses — IPv4 ranges', () => {
  it.each(IPV4_RANGES)(
    'blocks $rule inside and allows out-of-range neighbours',
    ({ rule, inside, outside }) => {
      for (const address of inside) {
        expect(validateResolvedAddresses([address]), address).toEqual([{ address, rule }]);
      }
      for (const address of outside) {
        expect(validateResolvedAddresses([address]), address).toEqual([]);
      }
    },
  );
});

describe('validateResolvedAddresses — IPv6 ranges', () => {
  it.each(IPV6_RANGES)(
    'blocks $rule inside and allows out-of-range neighbours',
    ({ rule, inside, outside }) => {
      for (const address of inside) {
        expect(validateResolvedAddresses([address]), address).toEqual([{ address, rule }]);
      }
      for (const address of outside) {
        expect(validateResolvedAddresses([address]), address).toEqual([]);
      }
    },
  );

  it('parses compressed, uppercase and full eight-hextet forms', () => {
    expect(validateResolvedAddresses(['FE80::1'])).toEqual([
      { address: 'FE80::1', rule: 'fe80::/10' },
    ]);
    expect(validateResolvedAddresses(['2001:0DB8:0000:0000:0000:0000:0000:0001'])).toEqual([
      { address: '2001:0DB8:0000:0000:0000:0000:0000:0001', rule: '2001:db8::/32' },
    ]);
    expect(validateResolvedAddresses(['2606:4700:4700:0000:0000:0000:0000:1111'])).toEqual([]);
  });
});

describe('validateResolvedAddresses — IPv4-mapped IPv6', () => {
  it('unwraps the mapped addresses in both dotted and hex notation', () => {
    expect(validateResolvedAddresses(['::ffff:127.0.0.1'])).toEqual([
      { address: '::ffff:127.0.0.1', rule: '127.0.0.0/8' },
    ]);
    expect(validateResolvedAddresses(['::ffff:7f00:1'])).toEqual([
      { address: '::ffff:7f00:1', rule: '127.0.0.0/8' },
    ]);
    expect(validateResolvedAddresses(['::ffff:10.0.0.1'])).toEqual([
      { address: '::ffff:10.0.0.1', rule: '10.0.0.0/8' },
    ]);
    expect(validateResolvedAddresses(['::ffff:a00:1'])).toEqual([
      { address: '::ffff:a00:1', rule: '10.0.0.0/8' },
    ]);
  });

  it('proves the loopback/public pair in plain and mapped form', () => {
    expect(validateResolvedAddresses(['127.0.0.1'])).toHaveLength(1);
    expect(validateResolvedAddresses(['::ffff:127.0.0.1'])).toHaveLength(1);
    expect(validateResolvedAddresses(['93.184.216.34'])).toEqual([]);
    expect(validateResolvedAddresses(['::ffff:93.184.216.34'])).toEqual([]);
    expect(validateResolvedAddresses(['::ffff:5db8:d822'])).toEqual([]);
  });
});

describe('validateResolvedAddresses — every address and malformed input', () => {
  it('checks every resolved address and returns only the blocked ones in order', () => {
    expect(
      validateResolvedAddresses([
        '93.184.216.34',
        '10.0.0.1',
        '2606:4700:4700::1111',
        'fe80::1',
        'not-an-ip',
      ]),
    ).toEqual([
      { address: '10.0.0.1', rule: '10.0.0.0/8' },
      { address: 'fe80::1', rule: 'fe80::/10' },
      { address: 'not-an-ip', rule: 'unparseable-address' },
    ]);
  });

  it('fails closed on malformed IPv4 and IPv6 strings', () => {
    const malformed = [
      '',
      'not-an-ip',
      '127.0.0.256',
      '010.0.0.1',
      '127.0.0',
      '1:2:3:4:5:6:7:8:9',
      '1::2::3',
      '2001:db8::1%eth0',
      'fc00::g',
      '::ffff:999.1.1.1',
      ':::',
    ];
    for (const address of malformed) {
      expect(validateResolvedAddresses([address]), address).toEqual([
        { address, rule: 'unparseable-address' },
      ]);
    }
  });
});

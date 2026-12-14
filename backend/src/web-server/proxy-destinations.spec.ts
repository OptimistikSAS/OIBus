import assert from 'node:assert/strict';
import dns from 'node:dns';
import { afterEach, describe, it, mock } from 'node:test';

import {
  DestinationAllowList,
  isLoopbackHost,
  LoopbackDestinationError,
  normalizeHost,
  parseConnectTarget,
  parseHttpTarget,
  toGuardedLookup
} from './proxy-destinations';

const allowList = (...hosts: Array<string | { host: string; port: number | null }>) =>
  new DestinationAllowList(hosts.map(host => (typeof host === 'string' ? { host, port: null } : host)));

describe('proxy destinations', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('normalizes the hosts', () => {
    assert.strictEqual(normalizeHost('Example.COM.'), 'example.com');
    assert.strictEqual(normalizeHost('[::1]'), '::1');
  });

  it('tells the loopback hosts', () => {
    for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.1.2.3', '0.0.0.0', '::1', '::', '::ffff:127.0.0.1']) {
      assert.strictEqual(isLoopbackHost(host), true, host);
    }
    for (const host of ['example.com', '10.0.0.1', 'fe80::1', 'localhost.example.com', 'fe80::1%eth0']) {
      assert.strictEqual(isLoopbackHost(host), false, host);
    }
  });

  it('parses the targets of CONNECT requests', () => {
    assert.deepStrictEqual(parseConnectTarget('Example.com:443'), { host: 'example.com', port: 443 });
    assert.deepStrictEqual(parseConnectTarget('[2001:db8::1]:8443'), { host: '2001:db8::1', port: 8443 });
    for (const target of [undefined, '', 'example.com', 'example.com:0', 'example.com:65536', '2001:db8::1:443', 'a:b:443']) {
      assert.strictEqual(parseConnectTarget(target), null, target);
    }
  });

  it('parses the targets of http requests', () => {
    const target = parseHttpTarget('http://Example.com/path?token=secret');
    assert.deepStrictEqual({ host: target?.host, port: target?.port }, { host: 'example.com', port: 80 });
    assert.strictEqual(parseHttpTarget('https://example.com/')?.port, 443);
    assert.strictEqual(parseHttpTarget('http://[::1]:8080/')?.host, '::1');
    for (const url of [undefined, '/relative', 'ftp://example.com/', 'example.com']) {
      assert.strictEqual(parseHttpTarget(url), null, url);
    }
  });

  it('allows nothing without destination', () => {
    assert.strictEqual(allowList().allows('example.com', 443), false);
  });

  it('allows every host but the loopback ones with *', () => {
    const destinations = allowList('*');
    assert.strictEqual(destinations.allows('example.com', 443), true);
    assert.strictEqual(destinations.allows('10.0.0.1', 80), true);
    assert.strictEqual(destinations.allows('localhost', 2223), false);
    assert.strictEqual(destinations.allows('127.0.0.1', 2223), false);
    assert.strictEqual(destinations.allows('::1', 2223), false);
  });

  it('allows the subdomains of a wildcard, not the domain itself', () => {
    const destinations = allowList('*.Example.com');
    assert.strictEqual(destinations.allows('api.example.com', 443), true);
    assert.strictEqual(destinations.allows('a.b.example.com', 443), true);
    assert.strictEqual(destinations.allows('example.com', 443), false);
    assert.strictEqual(destinations.allows('badexample.com', 443), false);
    assert.strictEqual(allowList('*.localhost').allows('app.localhost', 80), false);
  });

  it('allows a host name, without case', () => {
    const destinations = allowList('Historian.plant.local');
    assert.strictEqual(destinations.allows('historian.plant.local', 443), true);
    assert.strictEqual(destinations.allows('other.plant.local', 443), false);
  });

  it('allows the addresses and ranges', () => {
    const destinations = allowList('10.0.0.0/8', '2001:db8::1');
    assert.strictEqual(destinations.allows('10.1.2.3', 502), true);
    assert.strictEqual(destinations.allows('::ffff:10.1.2.3', 502), true);
    assert.strictEqual(destinations.allows('2001:db8::1', 443), true);
    assert.strictEqual(destinations.allows('192.168.0.1', 502), false);
    // a host name is not resolved to be compared with a range
    assert.strictEqual(destinations.allows('ten.example.com', 502), false);
    assert.strictEqual(allowList('0.0.0.0/0').allows('127.0.0.1', 80), false);
  });

  it('allows the loopback hosts named', () => {
    assert.strictEqual(allowList('localhost').allows('localhost', 8080), true);
    assert.strictEqual(allowList('127.0.0.1').allows('127.0.0.1', 8080), true);
    assert.strictEqual(allowList('127.0.0.0/8').allows('127.0.0.2', 8080), true);
    assert.strictEqual(allowList('::1').allows('::1', 8080), true);
    assert.strictEqual(allowList('localhost').allows('127.0.0.1', 8080), false);
  });

  it('allows only the port of a destination', () => {
    const destinations = allowList({ host: 'example.com', port: 443 });
    assert.strictEqual(destinations.allows('example.com', 443), true);
    assert.strictEqual(destinations.allows('example.com', 80), false);
  });

  it('ignores the invalid destinations', () => {
    assert.strictEqual(allowList('10.0.0.0/99').allows('10.0.0.1', 80), false);
  });

  describe('guarded lookup', () => {
    const lookup = (destinations: DestinationAllowList, hostname: string, options: dns.LookupOptions) =>
      new Promise<{ error: NodeJS.ErrnoException | null; address: string | Array<dns.LookupAddress>; family?: number }>(resolve => {
        toGuardedLookup(destinations, 443)(hostname, options, (error, address, family) => resolve({ error, address, family }));
      });
    const mockLookup = (addresses: Array<dns.LookupAddress> | Error) =>
      mock.method(dns, 'lookup', (_hostname: string, _options: dns.LookupAllOptions, callback: (...args: Array<unknown>) => void) =>
        addresses instanceof Error ? callback(addresses, []) : callback(null, addresses)
      );

    it('resolves a host name to its addresses', async () => {
      const dnsLookup = mockLookup([
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800::1', family: 6 }
      ]);

      assert.deepStrictEqual(await lookup(allowList('*'), 'example.com', { all: true }), {
        error: null,
        address: [
          { address: '93.184.216.34', family: 4 },
          { address: '2606:2800::1', family: 6 }
        ],
        family: undefined
      });
      assert.deepStrictEqual(await lookup(allowList('*'), 'example.com', {}), { error: null, address: '93.184.216.34', family: 4 });
      assert.deepStrictEqual(dnsLookup.mock.calls[1].arguments.slice(0, 2), ['example.com', { all: true }]);
    });

    it('refuses a host name resolving to a loopback address not allowed', async () => {
      mockLookup([{ address: '127.0.0.1', family: 4 }]);

      const { error } = await lookup(allowList('*'), '127.0.0.1.nip.io', {});

      assert.ok(error instanceof LoopbackDestinationError);
      assert.strictEqual(
        error.message,
        '"127.0.0.1.nip.io" resolves to the loopback address 127.0.0.1, which is not an allowed destination'
      );
    });

    it('resolves a host name to a loopback address allowed', async () => {
      mockLookup([{ address: '127.0.0.1', family: 4 }]);

      assert.strictEqual((await lookup(allowList('*', '127.0.0.1'), 'loop.example.com', {})).address, '127.0.0.1');
      assert.strictEqual((await lookup(allowList('localhost'), 'localhost', {})).address, '127.0.0.1');
    });

    it('passes the resolution errors on', async () => {
      const failure = new Error('ENOTFOUND');
      mockLookup(failure);

      assert.strictEqual((await lookup(allowList('*'), 'unknown.example.com', {})).error, failure);
    });
  });
});

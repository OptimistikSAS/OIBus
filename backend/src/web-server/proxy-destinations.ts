import dns from 'node:dns';
import net, { BlockList } from 'node:net';

import type { AllowedDestination } from '../../shared/model/domain/engine.model';
import { ANY_DESTINATION_HOST, getAllowedAddressFamily } from '../../shared/model/domain/engine.model';

/** Where a client asks the proxy server to send its request: a host (an IP address without brackets) and a port */
export interface ProxyTarget {
  host: string;
  port: number;
}

/** The addresses reaching the host of OIBus itself: loopback, and the unspecified ones (`0.0.0.0`, `::`) */
const LOOPBACK_ADDRESSES = new BlockList();
LOOPBACK_ADDRESSES.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK_ADDRESSES.addSubnet('0.0.0.0', 8, 'ipv4');
LOOPBACK_ADDRESSES.addAddress('::1', 'ipv6');
LOOPBACK_ADDRESSES.addAddress('::', 'ipv6');

/** A host name, lower case and without the trailing dot of a fully qualified one, or an IP address without brackets */
export const normalizeHost = (host: string): string => {
  const unbracketed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  return unbracketed.toLowerCase().replace(/\.$/, '');
};

/** Whether `ip` is an address of the host of OIBus itself (its IPv4-mapped IPv6 form included) */
const isLoopbackAddress = (ip: string): boolean => {
  try {
    return LOOPBACK_ADDRESSES.check(ip, net.isIPv4(ip) ? 'ipv4' : 'ipv6');
  } catch {
    // Not an IP address (e.g. with an IPv6 zone index)
    return false;
  }
};

/** Whether a normalized host names the host of OIBus itself: `localhost`, a subdomain of it, or a loopback address */
export const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host.endsWith('.localhost') || (net.isIP(host) !== 0 && isLoopbackAddress(host));

/**
 * The target of a CONNECT request (`host:port`, or `[ipv6]:port`)
 * @returns null when the target is not a host and a port
 */
export const parseConnectTarget = (authority: string | undefined): ProxyTarget | null => {
  const match = /^(?:\[([^\]]+)\]|([^:[\]]+)):(\d{1,5})$/.exec(authority ?? '');
  if (!match) return null;
  const port = Number(match[3]);
  if (port < 1 || port > 65535) return null;
  return { host: normalizeHost(match[1] ?? match[2]), port };
};

/**
 * The target of an HTTP request sent to a proxy, with its absolute URL (`GET http://host/path`)
 * @returns null when the URL is not an absolute `http://` or `https://` one
 */
export const parseHttpTarget = (url: string | undefined): (ProxyTarget & { url: URL }) | null => {
  const target = URL.parse(url ?? '');
  if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:') || !target.hostname) {
    return null;
  }
  return { url: target, host: normalizeHost(target.hostname), port: Number(target.port || (target.protocol === 'https:' ? 443 : 80)) };
};

/** One allowed destination, ready to be matched */
interface DestinationMatcher {
  /** Whether the entry names the host of OIBus itself, the only entries matching a loopback host */
  loopback: boolean;
  port: number | null;
  matchesHost: (host: string) => boolean;
}

const toMatcher = (destination: Pick<AllowedDestination, 'host' | 'port'>): DestinationMatcher | null => {
  const host = normalizeHost(destination.host.trim());
  const port = destination.port ?? null;
  if (host === ANY_DESTINATION_HOST) {
    return { loopback: false, port, matchesHost: () => true };
  }
  if (host.startsWith('*.')) {
    const suffix = host.slice(1);
    return { loopback: false, port, matchesHost: target => target.endsWith(suffix) && !net.isIP(target) };
  }
  const family = getAllowedAddressFamily(host);
  if (family) {
    const [network, prefix] = host.split('/');
    const addresses = new BlockList();
    if (prefix === undefined) {
      addresses.addAddress(network, family);
    } else {
      addresses.addSubnet(network, Number(prefix), family);
    }
    // a range wider than the loopback ones (`0.0.0.0/0`) is no entry naming the host of OIBus itself
    const loopback = isLoopbackAddress(network) && (prefix === undefined || Number(prefix) >= (family === 'ipv4' ? 8 : 128));
    return {
      loopback,
      port,
      matchesHost: target => {
        try {
          return net.isIP(target) !== 0 && addresses.check(target, net.isIPv4(target) ? 'ipv4' : 'ipv6');
        } catch {
          return false;
        }
      }
    };
  }
  return { loopback: isLoopbackHost(host), port, matchesHost: target => target === host };
};

/**
 * The destinations the proxy server forwards requests to (see `AllowedDestination`). A loopback host only matches the
 * entries naming one: `*`, a wildcard or a range containing it does not, as a client reaching the host of OIBus through
 * its proxy server would be seen as local by its web server.
 */
export class DestinationAllowList {
  private readonly matchers: Array<DestinationMatcher>;

  constructor(destinations: Array<Pick<AllowedDestination, 'host' | 'port'>>) {
    // Invalid destinations are rejected when the settings are saved: one still there (edited in the database) allows nothing
    this.matchers = destinations.map(toMatcher).filter(matcher => matcher !== null);
  }

  /** Whether the proxy server forwards requests to `host` (normalized, see `normalizeHost`) on `port` */
  allows(host: string, port: number): boolean {
    const loopback = isLoopbackHost(host);
    return this.matchers.some(
      matcher => (!loopback || matcher.loopback) && (matcher.port === null || matcher.port === port) && matcher.matchesHost(host)
    );
  }
}

/** The error of a connection refused because the host name resolves to a loopback address that is not allowed */
export class LoopbackDestinationError extends Error {
  constructor(hostname: string, address: string) {
    super(`"${hostname}" resolves to the loopback address ${address}, which is not an allowed destination`);
  }
}

/**
 * Resolves host names as `dns.lookup`, refusing the names resolving to a loopback address the allowed destinations do not
 * name (`127.0.0.1.nip.io` for example): only the name was checked before connecting.
 */
export const toGuardedLookup =
  (allowList: DestinationAllowList, port: number): net.LookupFunction =>
  (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        callback(error, '');
        return;
      }
      // a loopback name (`localhost`) was only allowed by an entry naming it
      const refused = isLoopbackHost(normalizeHost(hostname))
        ? undefined
        : addresses.find(({ address }) => isLoopbackAddress(address) && !allowList.allows(address, port));
      if (refused) {
        callback(new LoopbackDestinationError(hostname, refused.address), '');
        return;
      }
      if (options.all) {
        callback(null, addresses);
        return;
      }
      callback(null, addresses[0].address, addresses[0].family);
    });
  };

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Duplex } from 'node:stream';
import tls from 'node:tls';

import type {
  ServerCertificateValidation,
  ServerIdentity,
  ServerIdentityTrustStatus,
  X509ServerIdentityDetails
} from '../../shared/model/domain/server-identity.model';

import { OIBusError } from '../model/engine.model';
import type { OutOfValidity, RevocationSource } from './utils-server-identity';
import {
  checkServerNotRevoked,
  describeOutOfValidity,
  isWithinValidity,
  toCertificateKeyFingerprint,
  toX509ServerIdentity,
  validateChain
} from './utils-server-identity';

/** The settings of a TLS connector telling how it validates the certificate of its server */
export interface TlsTrustSettings {
  certificateValidation: ServerCertificateValidation;
  trustedCertificateId?: string | null;
}

/**
 * The options of `tls.connect` validating the certificate of a server: the trusted certificate (none for the standard
 * validation), and the check refusing the certificates revoked in the store. Passed as they are to the TLS clients (undici,
 * mqtt.js, pg...), which give them to Node.js.
 */
export interface TlsTrust {
  ca?: Array<string>;
  allowPartialTrustChain?: boolean;
  checkServerIdentity?: (hostname: string, certificate: tls.PeerCertificate) => Error | undefined;
}

/** The code of the error of a server not presenting the trusted certificate */
export const CERTIFICATE_NOT_TRUSTED_ERROR_CODE = 'ERR_OIBUS_CERTIFICATE_NOT_TRUSTED';

/**
 * The certificates of the store a TLS client reads: the trusted certificate it selects, and the ones revoked, refused
 * whatever the validation. The `CertificateService` for the connectors; the OIAnalytics client, built before it, and the log
 * transport, in its own thread, read the store themselves.
 */
export interface TrustStore extends RevocationSource {
  /** The trusted certificate of the store, refused when it was revoked */
  getTrustedCertificate(certificateId: string): { certificate: string };
}

/** Where each `checkServerIdentity` of `toTlsTrust` reads the certificates revoked, and an id of each source */
const revocationSourceOfCheck = new WeakMap<object, RevocationSource>();
const revocationSourceIds = new WeakMap<RevocationSource, number>();
let lastRevocationSourceId = 0;

/**
 * An id of where the TLS options read the certificates revoked (see `toTlsTrust`), '' without: the clients keeping these
 * options (the HTTP agents of undici) are kept by source too, so that a client reads the certificates revoked from its own
 */
export const getRevocationSourceId = (trust: TlsTrust): string => {
  const source = trust.checkServerIdentity ? revocationSourceOfCheck.get(trust.checkServerIdentity) : undefined;
  if (!source) {
    return '';
  }
  if (!revocationSourceIds.has(source)) {
    revocationSourceIds.set(source, ++lastRevocationSourceId);
  }
  return String(revocationSourceIds.get(source));
};

/**
 * The fingerprints of the certificates a server presents, as Node.js gives them to `checkServerIdentity`: its certificate,
 * then the ones of its chain up to its root (each one being the issuer of the previous one)
 */
const toChainFingerprints = (presented: tls.PeerCertificate): Array<string> => {
  const fingerprints: Array<string> = [];
  let current: tls.PeerCertificate | undefined = presented;
  while (current?.fingerprint256 && !fingerprints.includes(current.fingerprint256)) {
    fingerprints.push(current.fingerprint256);
    current = (current as tls.DetailedPeerCertificate).issuerCertificate;
  }
  return fingerprints;
};

/** The certificates a server presents (DER), in the order of `toChainFingerprints` */
const toChain = (presented: tls.PeerCertificate): Array<Buffer> => {
  const chain = new Map<string, Buffer>();
  let current: tls.PeerCertificate | undefined = presented;
  while (current?.fingerprint256 && !chain.has(current.fingerprint256)) {
    chain.set(current.fingerprint256, current.raw);
    current = (current as tls.DetailedPeerCertificate).issuerCertificate;
  }
  return Array.from(chain.values());
};

/**
 * The fingerprint of the key of a certificate a server presents (see `toKeyFingerprint`), read from the certificate itself:
 * `pubkey` is the DER SubjectPublicKeyInfo of an RSA key only (the point of an EC key, absent for Ed25519)
 */
const toPresentedKeyFingerprint = (presented: tls.PeerCertificate): string | null => {
  try {
    return toCertificateKeyFingerprint(new crypto.X509Certificate(presented.raw));
  } catch {
    return null;
  }
};

/** The fingerprints of the keys of the certificates a server presents, in the order of `toChainFingerprints` */
const toChainKeyFingerprints = (presented: tls.PeerCertificate): Array<string | null> => {
  const keyFingerprints: Array<string | null> = [];
  const seen: Array<string> = [];
  let current: tls.PeerCertificate | undefined = presented;
  while (current?.fingerprint256 && !seen.includes(current.fingerprint256)) {
    seen.push(current.fingerprint256);
    keyFingerprints.push(toPresentedKeyFingerprint(current));
    current = (current as tls.DetailedPeerCertificate).issuerCertificate;
  }
  return keyFingerprints;
};

/** The servers kept by `recordReachedServer`, the oldest forgotten beyond */
const MAX_REACHED_SERVERS = 500;
/** By host name, the fingerprints (and the ones of their keys) of the certification authorities of its last chains */
const reachedServers = new Map<string, Set<string>>();
/** Told of each server reached (see `setReachedServerListener`) */
let reachedServerListener: ((hostname: string, authorities: Array<string>) => void) | null = null;

/**
 * Tells `listener` of each server whose certificate was validated, with the fingerprints (and the ones of their keys) of the
 * certification authorities of its chain: the registration keeps the ones of OIAnalytics across restarts
 */
export const setReachedServerListener = (listener: ((hostname: string, authorities: Array<string>) => void) | null): void => {
  reachedServerListener = listener;
};

/**
 * Records the certification authorities through which the certificate of a server was validated (see
 * `findServersReachedThrough`), in this thread
 */
const recordReachedServer = (hostname: string, fingerprints: Array<string>, keyFingerprints: Array<string | null>): void => {
  const authorities = new Set<string>();
  // the certification authorities only: the certificate of the server is the first one
  fingerprints.slice(1).forEach(fingerprint => authorities.add(fingerprint));
  keyFingerprints.slice(1).forEach(keyFingerprint => keyFingerprint && authorities.add(keyFingerprint));
  reachedServers.delete(hostname);
  reachedServers.set(hostname, authorities);
  if (reachedServers.size > MAX_REACHED_SERVERS) {
    reachedServers.delete(reachedServers.keys().next().value!);
  }
  reachedServerListener?.(hostname, Array.from(authorities));
};

/**
 * The host names of the servers whose certificate the last validation validated through a certification authority (by its
 * fingerprint or the one of its key), in this thread since OIBus started: the connectors, the registration, the proxy...
 */
export const findServersReachedThrough = (fingerprint: string, keyFingerprint: string | null): Array<string> =>
  Array.from(reachedServers.entries())
    .filter(([, authorities]) => authorities.has(fingerprint) || (!!keyFingerprint && authorities.has(keyFingerprint)))
    .map(([hostname]) => hostname)
    .sort();

/** The host name of a URL, as `findServersReachedThrough` records it, `null` for an invalid URL */
export const toHostName = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
  } catch {
    return null;
  }
};

/** Forgets the servers recorded by `recordReachedServer` (for the tests) */
export const clearReachedServers = (): void => reachedServers.clear();

/**
 * The TLS options validating the certificate of a server against a trusted certificate (PEM), or the standard validation
 * without one:
 * - a certification authority validates the certificates it issued, with the standard checks (host name included);
 * - another certificate is trusted as is: the server must present exactly this certificate, whatever its host name (it is
 *   given as the only authority, accepted although it is not a root, and its fingerprint is checked instead of the name).
 * Whatever the validation, a server presenting a certificate revoked in the store (its own, or one of its chain) is refused.
 */
export const toTlsTrust = (trustedCertificate: string | null, revocationSource: RevocationSource): TlsTrust => {
  const trust = toTrust(trustedCertificate, revocationSource);
  revocationSourceOfCheck.set(trust.checkServerIdentity!, revocationSource);
  return trust;
};

const toTrust = (trustedCertificate: string | null, revocationSource: RevocationSource): TlsTrust => {
  // the certificates revoked now, at each handshake (a certification authority by its key too)
  const checkNotRevoked = (presented: tls.PeerCertificate) =>
    checkServerNotRevoked(toChainFingerprints(presented), revocationSource.getRevocationList(), toChainKeyFingerprints(presented));
  // a server validated through certification authorities is recorded (see `findServersReachedThrough`)
  const checkAndRecord = (hostname: string, presented: tls.PeerCertificate): Error | undefined => {
    const error = checkNotRevoked(presented) ?? tls.checkServerIdentity(hostname, presented);
    if (!error) {
      recordReachedServer(hostname, toChainFingerprints(presented), toChainKeyFingerprints(presented));
    }
    return error;
  };
  if (!trustedCertificate) {
    return { checkServerIdentity: checkAndRecord };
  }
  const certificate = new crypto.X509Certificate(trustedCertificate);
  if (certificate.ca) {
    return { ca: [trustedCertificate], checkServerIdentity: checkAndRecord };
  }
  const fingerprint = certificate.fingerprint256;
  return {
    ca: [trustedCertificate],
    allowPartialTrustChain: true,
    checkServerIdentity: (hostname, presented) => {
      const revoked = checkNotRevoked(presented);
      if (revoked) {
        return revoked;
      }
      if (presented.fingerprint256 === fingerprint) {
        // the certification authorities of the chain it presents are refused once revoked too
        recordReachedServer(hostname, toChainFingerprints(presented), toChainKeyFingerprints(presented));
        return undefined;
      }
      return Object.assign(
        new Error(`The server presents the certificate ${presented.fingerprint256}, not the trusted one (${fingerprint})`),
        {
          code: CERTIFICATE_NOT_TRUSTED_ERROR_CODE
        }
      );
    }
  };
};

/**
 * The TLS options refusing every certificate: a connector validating the certificate of its server against a trusted
 * certificate it has not selected yet refuses its server, instead of falling back on the standard validation.
 */
export const REFUSE_EVERY_CERTIFICATE: TlsTrust = Object.freeze({ ca: [] }) as TlsTrust;

/**
 * The certificate a TLS connector trusts (PEM), from the identity trusted in the form of the connector (not saved yet), or
 * else from its settings, `null` for the standard validation. `undefined` when the settings ask for a trusted certificate
 * without selecting one.
 */
export const getTrustedCertificate = (
  settings: TlsTrustSettings,
  formIdentity: ServerIdentity | null,
  findCertificate: (certificateId: string) => { certificate: string }
): string | null | undefined => {
  const formCertificate = formIdentity?.type === 'x509' ? (formIdentity.details as X509ServerIdentityDetails).certificate : undefined;
  if (formCertificate) {
    return formCertificate;
  }
  if (settings.certificateValidation !== 'trusted') {
    return null;
  }
  return settings.trustedCertificateId ? findCertificate(settings.trustedCertificateId).certificate : undefined;
};

/** The TLS options of a TLS connector, from the certificate it trusts (see `getTrustedCertificate`) */
export const resolveTlsTrust = (trustedCertificate: string | null | undefined, revocationSource: RevocationSource): TlsTrust =>
  trustedCertificate === undefined ? REFUSE_EVERY_CERTIFICATE : toTlsTrust(trustedCertificate, revocationSource);

/**
 * How the certificate a server presents compares with the trust of the connector: trusted when it validates, otherwise
 * changed when the connector trusts a certificate, unknown when it trusts none (the standard validation failed)
 */
export const toTlsTrustStatus = (authorized: boolean, trustedCertificate: string | null | undefined): ServerIdentityTrustStatus => {
  if (authorized) {
    return 'trusted';
  }
  return trustedCertificate ? 'changed' : 'unknown';
};

/**
 * Runs `start`, a function of a database driver which opens the TLS connection to its server with `tls.connect` before it
 * returns, this connection validating the certificate of the server with the trust of the connector (`trust`) instead of the
 * secure context and the validation of the driver. For the drivers which pass neither `checkServerIdentity` nor
 * `allowPartialTrustChain` on to Node.js (mysql2, the thin mode of oracledb): they could neither trust a server certificate as
 * is, nor refuse the certificates revoked in the store. No TLS session is resumed, so that the certificate is validated at each
 * connection; `host` is the host the certificate is validated for when the driver gives no server name (an IP address).
 */
export const connectWithTlsTrust = <T>(trust: TlsTrust, host: string, start: () => T): T => {
  const connect = tls.connect;
  const connectWithTrust = (options: tls.ConnectionOptions, callback?: () => void): tls.TLSSocket =>
    connect({ ...options, secureContext: undefined, session: undefined, host, ...trust, rejectUnauthorized: true }, callback);
  Object.assign(tls, { connect: connectWithTrust });
  try {
    return start();
  } finally {
    Object.assign(tls, { connect });
  }
};

/** A proxy the connection to the server goes through, with its credentials */
export interface TlsProbeProxy {
  url: string;
  username?: string | null;
  password?: string | null;
  /** How the certificate of an `https://` proxy is validated (see `toProxyTlsTrust`): the standard validation when omitted */
  tls?: TlsTrust | null;
}

/**
 * A protocol negotiating TLS on its connection before the TLS handshake:
 * - `postgresql`: the client sends an SSL request, which the server accepts with `S`
 * - `ftp`: once the server welcomed it, the client sends `AUTH TLS` (explicit FTPS, RFC 4217), which the server accepts with
 *   `234`
 * - `mysql`: the server greets the client first, telling whether it accepts TLS, and the client sends an SSL request
 * - `tds`: the client of a Microsoft SQL Server sends a PRELOGIN message asking for encryption, and the TLS handshake then
 *   travels in PRELOGIN messages (TDS 7.x)
 */
export type TlsStartProtocol = 'postgresql' | 'ftp' | 'mysql' | 'tds';

/** The SSL request of the PostgreSQL protocol: its length, then its code */
const POSTGRESQL_SSL_REQUEST = Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]);

/** The code of the error of a server which does not accept TLS connections, read before the TLS handshake */
export const TLS_NOT_ACCEPTED_ERROR_CODE = 'ERR_OIBUS_TLS_NOT_ACCEPTED';

/** The capability of a MySQL server or client to switch to TLS (`CLIENT_SSL`) */
const MYSQL_CLIENT_SSL = 0x0800;

/**
 * The SSL request of the MySQL protocol, the second packet of the connection (its sequence id is 1): the capabilities of the
 * client (`CLIENT_LONG_PASSWORD`, `CLIENT_PROTOCOL_41`, `CLIENT_SSL` and `CLIENT_SECURE_CONNECTION`), the maximum packet
 * size, the character set (utf8, known to every version) and 23 reserved bytes
 */
const MYSQL_SSL_REQUEST = Buffer.concat([
  Buffer.from([32, 0, 0, 1]),
  Buffer.from([0x01, 0x8a, 0x00, 0x00]),
  Buffer.from([0x00, 0x00, 0x00, 0x01]),
  Buffer.from([0x21]),
  Buffer.alloc(23)
]);

/** What a TLS server presents (see `probeTlsServer`) */
export interface TlsProbeResult {
  identity: ServerIdentity;
  authorized: boolean;
  /** The code of the error of its certificate when it does not validate (`CERT_HAS_EXPIRED`...) */
  authorizationError: string | null;
  chain: Array<Buffer>;
  chainFingerprints: Array<string>;
}

/**
 * Connects to a TLS server without validating its certificate, only to read it and to tell whether it validates with these
 * options: nothing is sent to the server once the handshake is done, but what the protocol negotiating TLS needs before it
 * (`startTls`). Through the HTTP proxy the connector uses, when it uses one.
 */
export const probeTlsServer = async (
  url: string,
  defaultPort: number,
  trust: TlsTrust,
  proxy: TlsProbeProxy | null,
  timeoutMs: number,
  startTls: TlsStartProtocol | null = null
): Promise<TlsProbeResult> => {
  const target = new URL(url);
  const host = target.hostname.replace(/^\[(.*)\]$/, '$1');
  const port = target.port ? Number(target.port) : defaultPort;
  // the whole probe (proxy tunnel, negotiation of TLS and handshake) is given the timeout
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(deadline - Date.now(), 0);
  const tunnel = proxy ? await openProxyTunnel(proxy, host, port, remaining()) : null;
  const connection = () => tunnel ?? net.connect({ host, port });
  let socket: Duplex | null = tunnel;
  if (startTls === 'postgresql') {
    socket = await requestPostgreSQLTls(connection(), host, port, remaining(), timeoutMs);
  } else if (startTls === 'ftp') {
    socket = await requestFTPTls(connection(), host, port, remaining(), timeoutMs);
  } else if (startTls === 'mysql') {
    socket = await requestMySQLTls(connection(), host, port, remaining(), timeoutMs);
  } else if (startTls === 'tds') {
    socket = await requestTdsTls(connection(), host, port, remaining(), timeoutMs);
  }
  const handshakeTimeoutMs = remaining();
  return await new Promise((resolve, reject) => {
    const secureSocket = tls.connect({
      ...(socket ? { socket } : { host, port }),
      servername: net.isIP(host) ? undefined : host,
      ...trust,
      rejectUnauthorized: false
    });
    const timeout = setTimeout(() => {
      secureSocket.destroy();
      reject(new Error(`Connection timeout: no certificate received from ${host}:${port} after ${timeoutMs} ms`));
    }, handshakeTimeoutMs);
    secureSocket.once('secureConnect', () => {
      clearTimeout(timeout);
      const presented = secureSocket.getPeerCertificate(true);
      const authorized = secureSocket.authorized;
      // a string, whatever its typings tell
      const authorizationError = authorized ? null : String(secureSocket.authorizationError);
      secureSocket.end();
      if (!presented?.raw) {
        reject(new Error(`The server ${host}:${port} presented no certificate`));
        return;
      }
      resolve({
        identity: toX509ServerIdentity(presented.raw),
        authorized,
        authorizationError,
        chain: toChain(presented),
        chainFingerprints: toChainFingerprints(presented)
      });
    });
    secureSocket.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
  });
};

/**
 * Sends the SSL request of the PostgreSQL protocol on the connection: the TLS handshake follows when the server accepts it.
 * It waits `waitMs` (what is left of the connection timeout), and reports the whole `timeoutMs` when the server does not answer.
 */
const requestPostgreSQLTls = (socket: net.Socket, host: string, port: number, waitMs: number, timeoutMs: number): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Connection timeout: ${host}:${port} did not answer the SSL request after ${timeoutMs} ms`));
    }, waitMs);
    const send = () => socket.write(POSTGRESQL_SSL_REQUEST);
    socket.once('data', (answer: Buffer) => {
      clearTimeout(timeout);
      socket.removeListener('error', fail);
      if (answer[0] === 0x53) {
        resolve(socket);
      } else {
        socket.destroy();
        reject(new Error(`The server ${host}:${port} does not accept TLS connections`));
      }
    });
    const fail = (error: Error) => {
      clearTimeout(timeout);
      reject(error);
    };
    socket.once('error', fail);
    if (socket.connecting) {
      socket.once('connect', send);
    } else {
      send();
    }
  });

/**
 * The last line of a complete FTP reply received (its code and text), `null` while it is incomplete: a reply ends with a line
 * starting with its code and a space, the lines of a multi-line reply before it starting with its code and a dash
 */
const completeFTPReply = (received: string): string | null => {
  const lines = received.split(/\r?\n/).slice(0, -1);
  return lines.find(line => /^\d{3} /.test(line)) ?? null;
};

/**
 * Asks an FTP server to negotiate TLS on the connection (`AUTH TLS`, explicit FTPS), once it welcomed the client: the TLS
 * handshake follows when the server accepts it (`234`). It waits `waitMs` (what is left of the connection timeout), and reports
 * the whole `timeoutMs` when the server does not answer.
 */
const requestFTPTls = (socket: net.Socket, host: string, port: number, waitMs: number, timeoutMs: number): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    let received = '';
    let welcomed = false;
    const timeout = setTimeout(
      () => settle(new Error(`Connection timeout: ${host}:${port} did not answer the AUTH TLS command after ${timeoutMs} ms`)),
      waitMs
    );
    const settle = (error: Error | null) => {
      clearTimeout(timeout);
      socket.removeListener('data', read);
      socket.removeListener('error', settle);
      socket.removeListener('close', closed);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        resolve(socket);
      }
    };
    const read = (data: Buffer) => {
      received += data.toString('latin1');
      const reply = completeFTPReply(received);
      if (!reply) {
        return;
      }
      received = '';
      if (!welcomed) {
        if (!reply.startsWith('2')) {
          settle(new Error(`The FTP server ${host}:${port} refused the connection: ${reply}`));
          return;
        }
        welcomed = true;
        socket.write('AUTH TLS\r\n');
        return;
      }
      settle(reply.startsWith('234') ? null : new Error(`The server ${host}:${port} does not accept TLS connections: ${reply}`));
    };
    const closed = () => settle(new Error(`The FTP server ${host}:${port} closed the connection before negotiating TLS`));
    socket.on('data', read);
    socket.once('error', settle);
    socket.once('close', closed);
  });

/**
 * Reads the greeting of a MySQL server, the first packet it sends, and sends the SSL request of the MySQL protocol when the
 * server accepts TLS: the TLS handshake follows. It waits `waitMs` (what is left of the connection timeout), and reports the
 * whole `timeoutMs` when the server does not greet.
 */
const requestMySQLTls = (socket: net.Socket, host: string, port: number, waitMs: number, timeoutMs: number): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    const done = (error: Error | null) => {
      clearTimeout(timeout);
      socket.removeListener('data', read);
      socket.removeListener('error', fail);
      socket.removeListener('close', closed);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        socket.write(MYSQL_SSL_REQUEST);
        resolve(socket);
      }
    };
    const timeout = setTimeout(
      () => done(new Error(`Connection timeout: ${host}:${port} did not greet the client after ${timeoutMs} ms`)),
      waitMs
    );
    const read = (data: Buffer) => {
      received = Buffer.concat([received, data]);
      // the header of a packet: the length of its payload (3 bytes), then its sequence id
      if (received.length < 4 || received.length < 4 + received.readUIntLE(0, 3)) {
        return;
      }
      const greeting = received.subarray(4, 4 + received.readUIntLE(0, 3));
      done(readMySQLGreeting(greeting, host, port));
    };
    const fail = (error: Error) => done(error);
    const closed = () => done(new Error(`The server ${host}:${port} closed the connection before greeting the client`));
    socket.on('data', read);
    socket.once('error', fail);
    socket.once('close', closed);
  });

/** Whether the greeting of a MySQL server (the payload of its first packet) tells it accepts TLS: the error to report if not */
const readMySQLGreeting = (greeting: Buffer, host: string, port: number): Error | null => {
  if (greeting[0] === 0xff) {
    // an error packet (e.g. a host not allowed to connect): its code (2 bytes), its SQL state (# and 5 bytes), then its message
    const message = greeting.subarray(greeting[3] === 0x23 ? 9 : 3).toString('utf8');
    return new Error(`The server ${host}:${port} refused the connection: ${message}`);
  }
  // protocol version 10: its version (a string ending with a null byte), the id of the connection (4 bytes), 8 bytes of the
  // authentication data and a null byte, then the lower bytes of the capabilities of the server
  const versionEnd = greeting.indexOf(0, 1);
  const capabilitiesOffset = versionEnd + 1 + 4 + 8 + 1;
  if (greeting[0] !== 10 || versionEnd === -1 || greeting.length < capabilitiesOffset + 2) {
    return new Error(`The server ${host}:${port} is not a MySQL or MariaDB server`);
  }
  if ((greeting.readUInt16LE(capabilitiesOffset) & MYSQL_CLIENT_SSL) === 0) {
    return Object.assign(new Error(`The server ${host}:${port} does not accept TLS connections`), { code: TLS_NOT_ACCEPTED_ERROR_CODE });
  }
  return null;
};

/** The type of the TDS packets of a PRELOGIN message (MS-TDS 2.2.3.1.1), in which the TLS handshake of TDS 7.x travels too */
const TDS_PRELOGIN_PACKET = 0x12;
/** The length of the header of a TDS packet: type, status, length (big-endian), SPID, packet id and window */
const TDS_HEADER_LENGTH = 8;
/** The status of the last packet of a message */
const TDS_END_OF_MESSAGE = 0x01;
/** The largest TDS packet before the login (4096 bytes, its header included) */
const TDS_MAX_PACKET_LENGTH = 4096;
/** The token of the ENCRYPTION option of a PRELOGIN message, and of the end of its options */
const TDS_ENCRYPTION_OPTION = 0x01;
const TDS_OPTIONS_END = 0xff;
/** The encryption a server answers when it negotiates TLS: ON, or REQ (it requires it) */
const TDS_ENCRYPTION_NEGOTIATED = [0x01, 0x03];
/**
 * The payload of the PRELOGIN message of the client: the VERSION option (6 bytes, at offset 11) and the ENCRYPTION option
 * (1 byte, at offset 17), then their values: version 0, and ENCRYPT_ON
 */
const TDS_PRELOGIN_PAYLOAD = Buffer.from([0x00, 0x00, 0x0b, 0x00, 0x06, 0x01, 0x00, 0x11, 0x00, 0x01, 0xff, 0, 0, 0, 0, 0, 0, 0x01]);

/** A message of TDS, split into packets of `type` (MS-TDS 2.2.3) */
const toTdsPackets = (type: number, payload: Buffer, nextPacketId: () => number): Buffer => {
  const packets: Array<Buffer> = [];
  let offset = 0;
  do {
    const chunk = payload.subarray(offset, offset + TDS_MAX_PACKET_LENGTH - TDS_HEADER_LENGTH);
    offset += chunk.length;
    const header = Buffer.alloc(TDS_HEADER_LENGTH);
    header.writeUInt8(type, 0);
    header.writeUInt8(offset >= payload.length ? TDS_END_OF_MESSAGE : 0, 1);
    header.writeUInt16BE(TDS_HEADER_LENGTH + chunk.length, 2);
    header.writeUInt8(nextPacketId(), 6);
    packets.push(header, chunk);
  } while (offset < payload.length);
  return Buffer.concat(packets);
};

/** The encryption a server answers in the payload of its PRELOGIN message, `null` without the ENCRYPTION option */
const readTdsEncryption = (payload: Buffer): number | null => {
  for (let offset = 0; offset + 5 <= payload.length && payload[offset] !== TDS_OPTIONS_END; offset += 5) {
    if (payload[offset] === TDS_ENCRYPTION_OPTION) {
      const valueOffset = payload.readUInt16BE(offset + 1);
      return valueOffset < payload.length ? payload[valueOffset] : null;
    }
  }
  return null;
};

/**
 * Sends the PRELOGIN message of TDS 7.x asking for encryption, and returns the connection the TLS handshake then goes
 * through: the TLS records are sent and received in the payload of PRELOGIN packets. It waits `waitMs` (what is left of the
 * connection timeout), and reports the whole `timeoutMs` when the server does not answer.
 */
const requestTdsTls = (socket: net.Socket, host: string, port: number, waitMs: number, timeoutMs: number): Promise<Duplex> =>
  new Promise((resolve, reject) => {
    let packetId = 0;
    const nextPacketId = () => (packetId = (packetId + 1) % 256);
    let received = Buffer.alloc(0);
    // the payloads of the packets of the PRELOGIN answer, until its last one
    let answer = Buffer.alloc(0);
    const done = (error: Error | null) => {
      clearTimeout(timeout);
      socket.removeListener('data', readAnswer);
      socket.removeListener('error', done);
      socket.removeListener('close', closed);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        resolve(toTdsTlsTunnel(socket, received, nextPacketId, host, port));
      }
    };
    const timeout = setTimeout(
      () => done(new Error(`Connection timeout: ${host}:${port} did not answer the PRELOGIN message after ${timeoutMs} ms`)),
      waitMs
    );
    const readAnswer = (data: Buffer) => {
      received = Buffer.concat([received, data]);
      while (received.length >= TDS_HEADER_LENGTH) {
        const length = received.readUInt16BE(2);
        if (length < TDS_HEADER_LENGTH) {
          done(notTdsServerError(host, port));
          return;
        }
        if (received.length < length) {
          return;
        }
        const lastPacket = (received[1] & TDS_END_OF_MESSAGE) !== 0;
        answer = Buffer.concat([answer, received.subarray(TDS_HEADER_LENGTH, length)]);
        received = received.subarray(length);
        if (lastPacket) {
          const encryption = readTdsEncryption(answer);
          done(
            encryption === null || !TDS_ENCRYPTION_NEGOTIATED.includes(encryption)
              ? Object.assign(new Error(`The server ${host}:${port} does not accept TLS connections`), {
                  code: TLS_NOT_ACCEPTED_ERROR_CODE
                })
              : null
          );
          return;
        }
      }
    };
    const closed = () => done(new Error(`The server ${host}:${port} closed the connection before answering the PRELOGIN message`));
    socket.on('data', readAnswer);
    socket.once('error', done);
    socket.once('close', closed);
    const send = () => socket.write(toTdsPackets(TDS_PRELOGIN_PACKET, TDS_PRELOGIN_PAYLOAD, nextPacketId));
    if (socket.connecting) {
      socket.once('connect', send);
    } else {
      send();
    }
  });

/** The error of a server whose packets are not TDS packets: their length is shorter than their header */
const notTdsServerError = (host: string, port: number): Error => new Error(`The server ${host}:${port} is not a Microsoft SQL Server`);

/**
 * The connection the TLS handshake of TDS 7.x goes through: what TLS writes is sent in PRELOGIN packets, and the payloads of
 * the packets received are what it reads (`received`: the bytes already received after the PRELOGIN answer)
 */
const toTdsTlsTunnel = (socket: net.Socket, received: Buffer, nextPacketId: () => number, host: string, port: number): Duplex => {
  let buffered = received;
  let reading = false;
  const tunnel = new Duplex({
    write(chunk: Buffer, _encoding, callback) {
      socket.write(toTdsPackets(TDS_PRELOGIN_PACKET, chunk, nextPacketId), callback);
    },
    read() {
      if (!reading) {
        // the packets are read once TLS reads (the socket is paused until then): an error then reaches it
        reading = true;
        socket.on('data', readPackets);
        readPackets(Buffer.alloc(0));
      }
      socket.resume();
    },
    final(callback) {
      socket.end(callback);
    },
    destroy(error, callback) {
      socket.destroy();
      callback(error);
    }
  });
  const readPackets = (data: Buffer) => {
    buffered = Buffer.concat([buffered, data]);
    while (buffered.length >= TDS_HEADER_LENGTH && buffered.length >= buffered.readUInt16BE(2)) {
      const length = buffered.readUInt16BE(2);
      if (length < TDS_HEADER_LENGTH) {
        socket.removeListener('data', readPackets);
        tunnel.destroy(notTdsServerError(host, port));
        return;
      }
      if (!tunnel.push(buffered.subarray(TDS_HEADER_LENGTH, length))) {
        socket.pause();
      }
      buffered = buffered.subarray(length);
    }
  };
  socket.pause();
  socket.once('end', () => tunnel.push(null));
  socket.once('error', error => tunnel.destroy(error));
  return tunnel;
};

/** Opens a tunnel to the server through an HTTP(S) proxy (`CONNECT`), the TLS connection to the server going through it */
const openProxyTunnel = (proxy: TlsProbeProxy, host: string, port: number, timeoutMs: number): Promise<net.Socket> => {
  const proxyUrl = new URL(proxy.url);
  const username = proxy.username ?? decodeURIComponent(proxyUrl.username);
  const password = proxy.password ?? decodeURIComponent(proxyUrl.password);
  const authority = `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
  const secure = proxyUrl.protocol === 'https:';
  const request = (secure ? https : http).request({
    host: proxyUrl.hostname,
    port: proxyUrl.port || (secure ? 443 : 80),
    // the certificate of an https:// proxy is validated as its settings tell, on a connection of its own (no agent pooling it)
    ...(secure ? { ...proxy.tls, agent: false, servername: net.isIP(proxyUrl.hostname) ? undefined : proxyUrl.hostname } : {}),
    method: 'CONNECT',
    path: authority,
    timeout: timeoutMs,
    headers: {
      host: authority,
      ...(username ? { 'proxy-authorization': `Basic ${Buffer.from(`${username}:${password ?? ''}`).toString('base64')}` } : {})
    }
  });
  return new Promise((resolve, reject) => {
    request.once('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(
          new Error(`The proxy ${proxyUrl.host} refused to connect to ${authority}: ${response.statusCode} ${response.statusMessage}`)
        );
        return;
      }
      resolve(socket);
    });
    request.once('timeout', () => request.destroy(new Error(`Connection timeout: the proxy ${proxyUrl.host} did not answer`)));
    request.once('error', reject);
    request.end();
  });
};

/** The codes of the errors of a certificate which does not validate (OpenSSL, Node.js, and the trusted certificate) */
const CERTIFICATE_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'CERT_SIGNATURE_FAILURE',
  'CERT_CHAIN_TOO_LONG',
  'CERT_REVOKED',
  'INVALID_CA',
  'INVALID_PURPOSE',
  'PATH_LENGTH_EXCEEDED',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
  'ERROR_IN_CERT_NOT_BEFORE_FIELD',
  'ERROR_IN_CERT_NOT_AFTER_FIELD',
  'HOSTNAME_MISMATCH',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED',
  CERTIFICATE_NOT_TRUSTED_ERROR_CODE
]);

/** The codes of the errors of a certificate out of its validity period, anywhere in the chain validated */
const VALIDITY_ERROR_CODES: ReadonlyArray<string | null> = ['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID'];

/**
 * The certificate out of its validity period which makes the validation of a server fail, `null` when it fails for another
 * reason: trusting the server again would not make it validate, or would hide that the authority trusted is to renew
 */
const findOutOfValidity = (
  { chain, authorizationError }: Pick<TlsProbeResult, 'chain' | 'authorizationError'>,
  trustedCertificate: string | null | undefined
): OutOfValidity | null => {
  const validation = trustedCertificate ? validateChain(chain, trustedCertificate) : null;
  if (validation?.outOfValidity) {
    return validation.outOfValidity;
  }
  const [certificate, ...authorities] = chain.map(der => new crypto.X509Certificate(der));
  if (!isWithinValidity(certificate)) {
    return { role: 'server', certificate };
  }
  // the standard validation only tells that a certificate has expired: with the one of the server valid, it is an authority
  const authority =
    !trustedCertificate && VALIDITY_ERROR_CODES.includes(authorizationError)
      ? authorities.find(candidate => !isWithinValidity(candidate))
      : undefined;
  return authority ? { role: 'intermediate', certificate: authority } : null;
};

/**
 * Why the connections failed, or why the servers are not trusted, because of a certificate out of its validity period: by the
 * error of the connection, or by the identity the server presented (see `getValidityError`)
 */
const validityErrors = new WeakMap<object, OIBusError>();

/**
 * Keeps which certificate is out of its validity period, for the error of a connection or the identity of a server (see
 * `getValidityError`). Nothing was sent to the server: the norths keep their content until the certificate is renewed.
 */
export const setValidityError = (key: unknown, outOfValidity: OutOfValidity): void => {
  if (typeof key === 'object' && key !== null) {
    validityErrors.set(key, new OIBusError(describeOutOfValidity(outOfValidity), true));
  }
};

/**
 * The error telling which certificate is out of its validity period, for the error of a connection `refuseIfNotTrusted`
 * found to fail because of it (Node.js only tells that a certificate has expired, not which one), or for the identity a
 * server presented (`retrieveServerIdentity`) when it is why the server is not trusted. `null` otherwise.
 */
export const getValidityError = (key: unknown): OIBusError | null =>
  typeof key === 'object' && key !== null ? (validityErrors.get(key) ?? null) : null;

/**
 * Whether a connection failed because the certificate of the server does not validate (the error or one of its causes, or
 * the `originalError` the mssql errors wrap)
 */
export const isCertificateError = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && CERTIFICATE_ERROR_CODES.has(code)) {
      return true;
    }
    current = (current as { cause?: unknown }).cause ?? (current as { originalError?: unknown }).originalError;
  }
  return false;
};

/** Where a TLS connector connects to, to read the certificate of its server (see `probeTlsServer`) */
export interface TlsProbeTarget {
  url: string;
  defaultPort: number;
  proxy: TlsProbeProxy | null;
  timeoutMs: number;
  /** The protocol negotiating TLS on the connection before its handshake, when it is not TLS from the start */
  startTls?: TlsStartProtocol;
}

/** The identity a server presented, and how it validates */
interface ServerProbe {
  identity: ServerIdentity;
  status: ServerIdentityTrustStatus;
  isTrustedCertificate: boolean;
  outOfValidity: OutOfValidity | null;
}

/**
 * The validation of the certificate of the server of a TLS connector, shared by the TLS connectors: the TLS options of
 * their connections, the identity their server presents (and whether it validates), and the refusal of a server whose
 * certificate does not validate, kept as pending until a user trusts it.
 */
export class TlsServerTrust {
  private lastProbe: ServerProbe | null = null;

  private readonly getSettings: () => TlsTrustSettings;
  private readonly getFormIdentity: () => ServerIdentity | null;
  private readonly store: TrustStore;
  private readonly getProbeTarget: () => TlsProbeTarget | null;
  private readonly refuse: (presented: ServerIdentity, status: Exclude<ServerIdentityTrustStatus, 'trusted'>) => void;

  constructor(
    getSettings: () => TlsTrustSettings,
    getFormIdentity: () => ServerIdentity | null,
    store: TrustStore,
    getProbeTarget: () => TlsProbeTarget | null,
    /** Refuses the certificate presented: kept as pending, until a user reviews and trusts it */
    refuse: (presented: ServerIdentity, status: Exclude<ServerIdentityTrustStatus, 'trusted'>) => void
  ) {
    this.getSettings = getSettings;
    this.getFormIdentity = getFormIdentity;
    this.store = store;
    this.getProbeTarget = getProbeTarget;
    this.refuse = refuse;
  }

  /** The certificate trusted (see `getTrustedCertificate`) */
  private trustedCertificate(): string | null | undefined {
    return getTrustedCertificate(this.getSettings(), this.getFormIdentity(), certificateId =>
      this.store.getTrustedCertificate(certificateId)
    );
  }

  /** The TLS options of the connections to the server */
  tls(): TlsTrust {
    return resolveTlsTrust(this.trustedCertificate(), this.store);
  }

  /**
   * The identity the server presents, without validating it nor sending anything: `null` without TLS (an `http://`
   * server). Also tells whether it validates (see `status`). Fails when the server presents a certificate revoked in the
   * store: it cannot be trusted.
   */
  async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    const target = this.getProbeTarget();
    if (!target) {
      this.lastProbe = null;
      return null;
    }
    try {
      this.lastProbe = await this.probe(target);
      return this.lastProbe.identity;
    } catch (error: unknown) {
      this.lastProbe = null;
      throw error;
    }
  }

  /** Reads the certificate a server presents and how it validates. Fails when it was revoked in the store. */
  private async probe(target: TlsProbeTarget): Promise<ServerProbe> {
    const trustedCertificate = this.trustedCertificate();
    const result = await probeTlsServer(
      target.url,
      target.defaultPort,
      resolveTlsTrust(trustedCertificate, this.store),
      target.proxy,
      target.timeoutMs,
      target.startTls ?? null
    );
    const { identity, authorized } = result;
    const revoked = checkServerNotRevoked(result.chainFingerprints, this.store.getRevocationList());
    if (revoked) {
      throw revoked;
    }
    // the trusted certificate itself, refused for its validity period: trusting it again would change nothing, the connection
    // reports why it is refused
    const isTrustedCertificate =
      !!trustedCertificate && new crypto.X509Certificate(trustedCertificate).fingerprint256 === identity.fingerprint;
    const outOfValidity = authorized ? null : findOutOfValidity(result, trustedCertificate);
    if (outOfValidity) {
      setValidityError(identity, outOfValidity);
    }
    return {
      identity,
      status: isTrustedCertificate ? 'trusted' : toTlsTrustStatus(authorized, trustedCertificate),
      isTrustedCertificate,
      outOfValidity
    };
  }

  /** Whether the identity the server presented at the last `retrieveServerIdentity` validates */
  status(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.lastProbe?.identity.fingerprint === presented.fingerprint ? this.lastProbe.status : 'unknown';
  }

  /**
   * After a connection failing because the certificate of the server does not validate, reads the certificate the server
   * presents and keeps it as pending, for a user to review and trust it. Not when a certificate is out of its validity
   * period (the one of the server, or an authority): there is no new identity to review, the connector goes on retrying and
   * `getValidityError` tells which one to renew. Other errors are left to the caller.
   */
  async refuseIfNotTrusted(error: unknown): Promise<boolean> {
    if (!isCertificateError(error)) {
      return false;
    }
    try {
      const presented = await this.retrieveServerIdentity();
      if (this.explainOutOfValidity(error)) {
        return true;
      }
      // trusting the trusted certificate itself again would not make it validate: the error of the connection tells why it is
      // refused
      if (presented && !this.lastProbe?.isTrustedCertificate) {
        const status = this.status(presented);
        // trusted when probing, but refused when connecting: the server changed meanwhile
        this.refuse(presented, status === 'trusted' ? 'changed' : status);
      }
    } catch {
      // the error of the connection is the one worth reporting
    }
    return true;
  }

  /** Whether the server last probed is refused because of a certificate out of its validity period, then told by `error` */
  private explainOutOfValidity(error: unknown): boolean {
    const outOfValidity = this.lastProbe?.outOfValidity;
    if (!outOfValidity) {
      return false;
    }
    setValidityError(error, outOfValidity);
    return true;
  }

  /**
   * For a connector whose server is reviewed elsewhere (OIAnalytics, from the registration of OIBus): after a connection
   * failing because the certificate of this server does not validate, reads the certificate it presents, for
   * `getValidityError` to tell which certificate is out of its validity period. Nothing is kept as pending.
   */
  async findValidityError(error: unknown, target: TlsProbeTarget | null): Promise<void> {
    if (!target || !isCertificateError(error)) {
      return;
    }
    try {
      const { outOfValidity } = await this.probe(target);
      if (outOfValidity) {
        setValidityError(error, outOfValidity);
      }
    } catch {
      // the error of the connection is the one worth reporting
    }
  }

  /**
   * For the clients reporting a connection failure without its cause (gRPC reports a certificate refused as an unavailable
   * server): reads the certificate the server presents and, when it does not validate, keeps it as pending, for a user to
   * review and trust it (unless trusting it would not make it validate, see `refuseIfNotTrusted`). Whether the server
   * presents a certificate which does not validate: `false` when it validates, or when it cannot be read.
   */
  async refuseIfServerNotTrusted(error: unknown = null): Promise<boolean> {
    try {
      const presented = await this.retrieveServerIdentity();
      if (!presented) {
        return false;
      }
      if (this.explainOutOfValidity(error)) {
        return true;
      }
      const status = this.status(presented);
      if (status === 'trusted') {
        return false;
      }
      this.refuse(presented, status);
      return true;
    } catch {
      return false;
    }
  }
}

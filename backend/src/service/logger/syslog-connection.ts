import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';

import { messageBuilderFactory } from 'pino-syslog/lib/rfc5424';
import { buildOptions } from 'pino-syslog/lib/utils';

import type { SyslogProtocol } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { EngineSettings } from '../../model/engine.model';
import { SERVER_REVOKED_ERROR_CODE } from '../utils-server-identity';
import { isCertificateError, type TlsProbeTarget, TlsServerTrust, type TlsTrust, type TrustStore } from '../utils-tls';

/** The port of syslog over TLS (RFC 5425) */
export const SYSLOG_TLS_DEFAULT_PORT = 6514;
/** How long the test of the export to syslog waits for the syslog server, to connect and to take the test message */
export const SYSLOG_TEST_TIMEOUT_MS = 10_000;

export type SyslogTrustSettings = Pick<
  EngineSettings['logger']['syslog'],
  'host' | 'port' | 'protocol' | 'certificateValidation' | 'trustedCertificateId'
>;

/** The certificate OIBus presents to the syslog server (mutual TLS), followed by its chain, and its private key */
export interface SyslogClientCertificate {
  cert: string;
  key: string;
  /** That it has expired, for the errors of the connections: the syslog server may just close them */
  expired?: string | null;
}

/**
 * RFC 5424 HOSTNAME/APP-NAME/PROCID/MSGID header fields must each be a single
 * PRINTUSASCII token (no spaces), 1-48 characters, or the NILVALUE "-". `appName`
 * comes from the user-editable engine name, which may contain spaces, so it (and
 * the OS hostname, just in case) must be sanitized before going in the header —
 * otherwise it shifts every field after it, as seen with "OIBus dev macOS ARM".
 */
export const toSyslogField = (value: string | undefined | null): string => {
  if (!value) return '-';
  const sanitized = value
    .replace(/\s+/g, '-')
    .replace(/[^\x21-\x7e]/g, '')
    .slice(0, 48);
  return sanitized || '-';
};

/**
 * Formats a log as an RFC 5424 message, framed for the transport: with TLS, prefixed with its length in octets (the
 * octet-counting framing of RFC 5425), otherwise terminated by a line feed (as before, over UDP and TCP).
 */
export const createSyslogFormatter = (appName: string, protocol: SyslogProtocol): ((log: unknown) => string) => {
  const formatMessage = messageBuilderFactory(
    buildOptions({ appname: toSyslogField(appName), newline: protocol !== 'tls', enablePipelining: false })
  );
  if (protocol !== 'tls') {
    return formatMessage;
  }
  return log => {
    const message = formatMessage(log);
    return `${Buffer.byteLength(message)} ${message}`;
  };
};

/** The address of a syslog server, as `host:port` (an IPv6 address in brackets) */
export const toSyslogAddress = (host: string, port: number): string => `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;

/** Where the identity of a syslog server reached over TLS is read, `null` over UDP or TCP */
export const toSyslogProbeTarget = (syslog: Pick<SyslogTrustSettings, 'host' | 'port' | 'protocol'>): TlsProbeTarget | null =>
  syslog.protocol === 'tls' && syslog.host
    ? {
        url: `tls://${toSyslogAddress(syslog.host, syslog.port)}`,
        defaultPort: SYSLOG_TLS_DEFAULT_PORT,
        proxy: null,
        timeoutMs: SYSLOG_TEST_TIMEOUT_MS
      }
    : null;

/**
 * The validation of the certificate of a syslog server reached over TLS, from the logging settings, and from the identity
 * trusted in their form when testing them (not saved yet). The export of the logs itself validates it in the thread of the
 * log transports (see `syslog-transport.ts`).
 */
export const toSyslogTrust = (syslog: SyslogTrustSettings, store: TrustStore, formIdentity: ServerIdentity | null = null): TlsServerTrust =>
  new TlsServerTrust(
    () => ({ certificateValidation: syslog.certificateValidation, trustedCertificateId: syslog.trustedCertificateId }),
    () => formIdentity,
    store,
    () => toSyslogProbeTarget(syslog),
    // the export to syslog keeps nothing pending: the user tests it in the logging settings to review the identity of the server
    () => undefined
  );

/**
 * Opens the TLS connection to a syslog server, validating its certificate with `trust` (see `TlsTrust`) and presenting the
 * client certificate, if any. No TLS session is resumed: a resumed session skips `checkServerIdentity`, which refuses the
 * certificates revoked since.
 */
export const connectSyslogTls = (
  host: string,
  port: number,
  trust: TlsTrust,
  clientCertificate: SyslogClientCertificate | null
): tls.TLSSocket =>
  tls.connect({
    host,
    port,
    ...trust,
    ...(clientCertificate ? { cert: clientCertificate.cert, key: clientCertificate.key } : {}),
    session: undefined,
    rejectUnauthorized: true
  });

/**
 * Why the connection to a syslog server failed, telling what to do when its certificate does not validate (as the export to
 * Loki does)
 */
export const toSyslogConnectionError = (error: unknown, address: string): Error => {
  const code = (error as { code?: string }).code;
  if (code === SERVER_REVOKED_ERROR_CODE) {
    return new Error(`The syslog server ${address} is refused: ${(error as Error).message}`);
  }
  if (isCertificateError(error)) {
    return new Error(
      `The certificate of the syslog server ${address} does not validate (${(error as Error).message}): test the export to ` +
        'syslog in the logging settings to review its certificate and trust it'
    );
  }
  return new Error(`Cannot send the logs to the syslog server ${address}: ${(error as Error).message}`);
};

/**
 * How long a connection to the syslog server stays open before the syslog server is deemed to accept it: a syslog server
 * refuses a client certificate (or the lack of one) once the TLS handshake is done, by closing the connection, often without
 * telling why
 */
export const SYSLOG_ACCEPTANCE_DELAY_MS = 5000;
/** How long the test of the export to syslog keeps the connection open after sending its message, to see it refused */
export const SYSLOG_TEST_ACCEPTANCE_DELAY_MS = 1000;

/** Why the syslog server closed the connection it had just opened, without an error */
const toClosedBySyslogServerError = (address: string): Error =>
  new Error(
    `The syslog server ${address} closed the connection as soon as it was open: over TLS, it may require a client certificate, ` +
      'or refuse the one presented'
  );

/**
 * Sends one message to the syslog server, over TCP or TLS, and closes the connection once the syslog server kept it open a
 * moment: tells whether the syslog server is reached and accepts the connection, with TLS its certificate validating, and the
 * client certificate when it requires one (refused by closing the connection once the handshake is done). The syslog server
 * tells nothing back once the message is sent.
 */
export const testSyslogConnection = async (
  syslog: { host: string; port: number; protocol: 'tcp' | 'tls'; appName: string },
  trust: TlsTrust,
  clientCertificate: SyslogClientCertificate | null
): Promise<void> => {
  const address = toSyslogAddress(syslog.host, syslog.port);
  const message = createSyslogFormatter(
    syslog.appName,
    syslog.protocol
  )({
    level: 30,
    time: Date.now(),
    hostname: toSyslogField(os.hostname()),
    pid: process.pid,
    scopeType: 'internal',
    msg: 'Test of the export of the logs to syslog'
  });
  await new Promise<void>((resolve, reject) => {
    const socket =
      syslog.protocol === 'tls'
        ? connectSyslogTls(syslog.host, syslog.port, trust, clientCertificate)
        : net.connect({ host: syslog.host, port: syslog.port });
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Connection timeout: the syslog server ${address} did not answer after ${SYSLOG_TEST_TIMEOUT_MS} ms`));
    }, SYSLOG_TEST_TIMEOUT_MS);
    let failure: Error | null = null;
    let acceptance: NodeJS.Timeout | null = null;
    let ending = false;
    socket.once(syslog.protocol === 'tls' ? 'secureConnect' : 'connect', () => {
      socket.write(message);
      // the syslog server refuses a client certificate (or the lack of one) once the handshake is done, closing the
      // connection: it is kept open a moment to see it
      acceptance = setTimeout(() => {
        ending = true;
        socket.end();
      }, SYSLOG_TEST_ACCEPTANCE_DELAY_MS);
    });
    socket.on('error', error => {
      failure ??= toSyslogConnectionError(error, address);
    });
    socket.once('close', () => {
      clearTimeout(timeout);
      if (acceptance) {
        clearTimeout(acceptance);
      }
      if (failure) {
        reject(failure);
      } else if (!ending) {
        reject(toClosedBySyslogServerError(address));
      } else {
        resolve();
      }
    });
  });
};

/** How long the sender waits before connecting again, doubled at each failure up to the maximum */
const RECONNECT_MIN_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 60_000;
/** How often the certificate of the syslog server connected is checked again (revoked in the store since) */
export const SYSLOG_REVOCATION_CHECK_INTERVAL_MS = 60_000;
/**
 * The size of the messages kept while they cannot be sent (the syslog server not connected, or not reading them as fast as
 * they come), and of the messages sent on a connection not accepted yet: beyond, the oldest are dropped
 */
export const SYSLOG_MAX_QUEUED_BYTES = 1024 * 1024;
/** How long closing waits for the messages sent to leave */
const CLOSE_TIMEOUT_MS = 2000;

export interface SyslogTlsSenderOptions {
  host: string;
  port: number;
  /**
   * The TLS options of each connection: the validation of the certificate of the syslog server and the client certificate,
   * read from the store at each connection. Fails when they cannot be read: no connection is opened then.
   */
  getTlsOptions: () => { trust: TlsTrust; clientCertificate: SyslogClientCertificate | null };
  /** Tells why the logs cannot be sent, once by reason until they are sent again */
  report: (message: string) => void;
  /** How long a connection stays open before the syslog server is deemed to accept it (`SYSLOG_ACCEPTANCE_DELAY_MS`) */
  acceptanceDelayMs?: number;
}

/** Messages, bounded in size: beyond, the oldest are dropped, and counted */
class BoundedFrames {
  frames: Array<string> = [];
  private bytes = 0;
  dropped = 0;

  push(frame: string): void {
    this.frames.push(frame);
    this.bytes += Buffer.byteLength(frame);
    while (this.bytes > SYSLOG_MAX_QUEUED_BYTES && this.frames.length > 1) {
      this.bytes -= Buffer.byteLength(this.frames.shift()!);
      this.dropped += 1;
    }
  }

  /** Takes the oldest message out */
  shift(): string | undefined {
    const frame = this.frames.shift();
    if (frame !== undefined) {
      this.bytes -= Buffer.byteLength(frame);
    }
    return frame;
  }

  /** Takes the messages out, oldest first */
  take(): Array<string> {
    const frames = this.frames;
    this.frames = [];
    this.bytes = 0;
    return frames;
  }
}

/**
 * Sends the logs to a syslog server over TLS (RFC 5425), on one connection, opened again when it closes. The messages sent
 * while they cannot be sent (when starting, the syslog server unreachable or slower than the logs) are kept, up to a size,
 * and sent once it connects or reads them. A connection is deemed accepted once it stayed open a moment: a syslog server
 * refusing the client certificate closes it once the TLS handshake is done, and the messages sent on it are sent again on
 * the next one. The certificate of the syslog server is checked at each connection, and again while it stays connected, so
 * that a certificate revoked in the store meanwhile closes it.
 */
export class SyslogTlsSender {
  private readonly options: SyslogTlsSenderOptions;
  private readonly address: string;
  private socket: tls.TLSSocket | null = null;
  private connected = false;
  private accepted = false;
  private closed = false;
  /** The messages not sent yet */
  private queue = new BoundedFrames();
  /** The messages sent on the connection before it is accepted, sent again if the syslog server closes it */
  private unconfirmed = new BoundedFrames();
  private reconnectDelay = RECONNECT_MIN_DELAY_MS;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private acceptanceTimer: NodeJS.Timeout | null = null;
  private revocationTimer: NodeJS.Timeout | null = null;
  private lastReport: string | null = null;

  constructor(options: SyslogTlsSenderOptions) {
    this.options = options;
    this.address = toSyslogAddress(options.host, options.port);
    this.connect();
  }

  send(frame: string): void {
    if (this.closed) {
      return;
    }
    if (this.connected && this.socket && this.queue.frames.length === 0 && !this.socket.writableNeedDrain) {
      this.write(this.socket, frame);
      return;
    }
    // not connected, or the syslog server does not read the messages as fast as they come: kept until it does
    this.queue.push(frame);
  }

  /** Sends what is left to the syslog server, if connected, and closes the connection */
  async close(): Promise<void> {
    this.closed = true;
    this.clearTimers();
    const socket = this.socket;
    if (!socket) {
      return;
    }
    if (!this.connected) {
      socket.destroy();
      return;
    }
    await new Promise<void>(resolve => {
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve();
      }, CLOSE_TIMEOUT_MS);
      socket.once('close', () => {
        clearTimeout(timeout);
        resolve();
      });
      for (const frame of this.queue.take()) {
        socket.write(frame);
      }
      socket.end();
    });
  }

  private connect(): void {
    this.reconnectTimer = null;
    if (this.closed) {
      return;
    }
    let tlsOptions: ReturnType<SyslogTlsSenderOptions['getTlsOptions']>;
    try {
      tlsOptions = this.options.getTlsOptions();
    } catch (error: unknown) {
      this.reportOnce(`Cannot send the logs to the syslog server ${this.address}: ${(error as Error).message}`);
      this.scheduleReconnect();
      return;
    }
    const socket = connectSyslogTls(this.options.host, this.options.port, tlsOptions.trust, tlsOptions.clientCertificate);
    this.socket = socket;
    let failure: unknown = null;
    socket.once('secureConnect', () => {
      this.connected = true;
      this.flush(socket);
      this.acceptanceTimer = setTimeout(() => this.accept(), this.options.acceptanceDelayMs ?? SYSLOG_ACCEPTANCE_DELAY_MS);
      this.revocationTimer = setInterval(() => this.checkServerStillTrusted(socket, tlsOptions.trust), SYSLOG_REVOCATION_CHECK_INTERVAL_MS);
    });
    socket.on('drain', () => this.flush(socket));
    socket.on('error', error => {
      failure ??= error;
    });
    socket.once('close', () => {
      const accepted = this.accepted;
      this.connected = false;
      this.accepted = false;
      this.socket = null;
      this.clearTimers();
      if (this.closed) {
        return;
      }
      if (!accepted) {
        // refused once connected (the client certificate, or the lack of one): what was sent on it is sent again
        const queued = this.queue.take();
        for (const frame of [...this.unconfirmed.take(), ...queued]) {
          this.queue.push(frame);
        }
      }
      const expired = tlsOptions.clientCertificate?.expired ? `. ${tlsOptions.clientCertificate.expired}` : '';
      if (failure) {
        this.reportOnce(`${toSyslogConnectionError(failure, this.address).message}${expired}`);
      } else if (!accepted) {
        this.reportOnce(`${toClosedBySyslogServerError(this.address).message}${expired}`);
      }
      this.scheduleReconnect();
    });
  }

  /** The connection stayed open: the syslog server accepts it */
  private accept(): void {
    this.acceptanceTimer = null;
    this.accepted = true;
    this.reconnectDelay = RECONNECT_MIN_DELAY_MS;
    this.lastReport = null;
    this.unconfirmed.take();
    this.reportDropped();
  }

  private write(socket: tls.TLSSocket, frame: string): void {
    socket.write(frame);
    if (!this.accepted) {
      this.unconfirmed.push(frame);
    }
  }

  /** Sends the messages kept, as long as the syslog server reads them */
  private flush(socket: tls.TLSSocket): void {
    while (this.queue.frames.length > 0 && !socket.writableNeedDrain) {
      this.write(socket, this.queue.shift()!);
    }
    if (this.accepted) {
      this.reportDropped();
    }
  }

  private reportDropped(): void {
    const dropped = this.queue.dropped + this.unconfirmed.dropped;
    if (dropped > 0) {
      this.options.report(`${dropped} logs were dropped while they could not be sent to the syslog server ${this.address}`);
      this.queue.dropped = 0;
      this.unconfirmed.dropped = 0;
    }
  }

  /** Closes the connection when the certificate of the syslog server does not validate anymore (revoked in the store since) */
  private checkServerStillTrusted(socket: tls.TLSSocket, trust: TlsTrust): void {
    const refused = trust.checkServerIdentity?.(this.options.host, socket.getPeerCertificate(true));
    if (refused) {
      socket.destroy(refused);
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) {
      return;
    }
    this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_DELAY_MS);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.acceptanceTimer) {
      clearTimeout(this.acceptanceTimer);
      this.acceptanceTimer = null;
    }
    if (this.revocationTimer) {
      clearInterval(this.revocationTimer);
      this.revocationTimer = null;
    }
  }

  private reportOnce(message: string): void {
    if (message !== this.lastReport) {
      this.lastReport = message;
      this.options.report(message);
    }
  }
}

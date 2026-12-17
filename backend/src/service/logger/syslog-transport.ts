import os from 'node:os';
import type { Writable } from 'node:stream';

import Database from 'better-sqlite3';
import build from 'pino-abstract-transport';
import socketTransport from 'pino-socket';

import type { CryptoSettings, StandardCertificateAuthorities, SyslogProtocol } from '../../../shared/model/domain/engine.model';
import type { ServerCertificateValidation } from '../../../shared/model/domain/server-identity.model';

import type { PinoLog } from '../../model/logs.model';
import { encryptionService } from '../encryption.service';
import { getTrustedCertificate, REFUSE_EVERY_CERTIFICATE, resolveTlsTrust, type TlsTrust, type TrustStore } from '../utils-tls';
import { applyLogCertificateAuthorities, toConfigClientCertificates, toConfigTrustStore } from './config-trust-store';
import { createSyslogFormatter, type SyslogClientCertificate, SyslogTlsSender, toSyslogAddress, toSyslogField } from './syslog-connection';

export { toSyslogField } from './syslog-connection';

export interface SyslogTransportOptions {
  host: string;
  port: number;
  protocol: SyslogProtocol;
  appName: string;
  /**
   * The path of oibus.db, where the certificates revoked are read (see `applyLogCertificateAuthorities`), and with TLS the
   * trusted certificate and the client certificate
   */
  configDatabasePath?: string;
  /** With TLS: how the certificate of the syslog server is validated */
  certificateValidation?: ServerCertificateValidation;
  trustedCertificateId?: string | null;
  /** With TLS: the certificate of the store presented to the syslog server, `null` for none */
  clientCertificateId?: string | null;
  /** With a client certificate: decrypts its private key */
  cryptoSettings?: CryptoSettings;
  /**
   * The certification authorities the standard validation trusts in the thread of the log transports, which has its own list
   * (see `applyStandardCertificateAuthorities`): the ones of Node.js when omitted
   */
  standardCertificateAuthorities?: StandardCertificateAuthorities;
}

/**
 * The TLS options validating the certificate of the syslog server, as the TLS connectors validate the certificate of their
 * server: with the standard validation, or against the trusted certificate of the store, the certificates revoked in the
 * store being refused whatever the validation. A trusted certificate that cannot be read (not selected, removed, revoked)
 * fails, instead of falling back on the standard validation: no log is sent.
 */
export const toSyslogTlsTrust = (options: SyslogTransportOptions, store: TrustStore): TlsTrust => {
  const trustedCertificate = getTrustedCertificate(
    { certificateValidation: options.certificateValidation ?? 'standard', trustedCertificateId: options.trustedCertificateId },
    null,
    certificateId => store.getTrustedCertificate(certificateId)
  );
  if (trustedCertificate === undefined) {
    throw new Error('the validation of its certificate selects no trusted certificate');
  }
  return resolveTlsTrust(trustedCertificate, store);
};

/** Sends the messages over UDP or TCP (pino-socket), or over TLS (see `SyslogTlsSender`) */
interface SyslogSender {
  send(frame: string): void;
  close(): Promise<void> | void;
}

class SyslogTransport {
  private readonly formatMessage: (log: unknown) => string;
  private readonly hostname = toSyslogField(os.hostname());
  private readonly pid = process.pid;
  private sender: SyslogSender | null = null;
  private configDatabase: Database.Database | null = null;

  private readonly options: SyslogTransportOptions;

  constructor(options: SyslogTransportOptions) {
    this.options = options;
    this.formatMessage = createSyslogFormatter(options.appName, options.protocol);
  }

  async connect(): Promise<void> {
    if (this.options.protocol === 'tls') {
      this.connectTls();
      return;
    }
    try {
      const socket: Writable = await socketTransport({
        address: this.options.host,
        port: this.options.port,
        mode: this.options.protocol,
        reconnect: true,
        sourceStream: false
      });
      // pino-socket's UDP mode forwards `dgram.send()` failures (e.g. ECONNREFUSED when nothing is
      // listening) straight to the write callback, which makes this Writable emit a genuine 'error'
      // event. With no listener, Node's default behavior is to throw and crash the whole process —
      // a down/unreachable syslog server must never take OIBus down with it, so this only logs it.
      socket.on('error', (error: Error) => {
        console.error(`Syslog socket error at ${this.options.host}:${this.options.port}: ${error.message}`);
      });
      this.sender = {
        send: frame => socket.write(frame),
        close: () => {
          socket.destroy();
        }
      };
    } catch (error: unknown) {
      console.error(`Failed to connect to syslog server at ${this.options.host}:${this.options.port}: ${(error as Error).message}`);
    }
  }

  /**
   * Over TLS, the certificate of the syslog server is validated against the store of oibus.db, read at each connection (the
   * client certificate too). When the store cannot be read, no log is sent: falling back on the standard validation would
   * trust what the settings do not.
   */
  private connectTls(): void {
    const address = toSyslogAddress(this.options.host, this.options.port);
    let getTlsOptions: () => { trust: TlsTrust; clientCertificate: SyslogClientCertificate | null };
    try {
      this.configDatabase = new Database(this.options.configDatabasePath!, { readonly: true, fileMustExist: true });
      const store = toConfigTrustStore(this.configDatabase);
      const getClientCertificate = toConfigClientCertificates(this.configDatabase);
      if (this.options.clientCertificateId && this.options.cryptoSettings) {
        encryptionService.init(this.options.cryptoSettings);
      }
      getTlsOptions = () => ({
        trust: toSyslogTlsTrust(this.options, store),
        clientCertificate: this.options.clientCertificateId ? getClientCertificate(this.options.clientCertificateId) : null
      });
    } catch (error: unknown) {
      console.error(`The certificate of the syslog server ${address} cannot be validated, no log is sent: ${(error as Error).message}`);
      getTlsOptions = () => ({ trust: REFUSE_EVERY_CERTIFICATE, clientCertificate: null });
    }
    this.sender = new SyslogTlsSender({
      host: this.options.host,
      port: this.options.port,
      getTlsOptions,
      report: message => console.error(message)
    });
  }

  send(log: PinoLog): void {
    if (!this.sender) return;
    try {
      // pino is configured with `timestamp: pino.stdTimeFunctions.isoTime`, so `log.time` is an ISO
      // string here. pino-syslog's rfc5424 formatter calls `DateTime.fromMillis(data.time)`, which
      // requires epoch milliseconds, so it must be converted back before formatting.
      // `base: undefined` on the pino instance also strips the default `hostname`/`pid` fields, so
      // they're supplied here instead.
      // Mutated in place rather than spread into a new object. All configured transports (this one,
      // sqlite, oia, loki, console, file) share a single worker thread (pino.transport({ targets })
      // spawns one worker for the whole array), but each target's pino-abstract-transport `build()`
      // call runs its own private split2 stream that independently JSON.parses the same raw ndjson
      // line — so `log` here is a private object, never shared with the other transports, and safe
      // to overwrite in place, avoiding an allocation on every single log line.
      const record = log as unknown as { time: number; hostname: string; pid: number };
      record.time = Date.parse(log.time);
      record.hostname = this.hostname;
      record.pid = this.pid;
      this.sender.send(this.formatMessage(record));
    } catch (error: unknown) {
      console.error(`Failed to write message to syslog server at ${this.options.host}:${this.options.port}: ${(error as Error).message}`);
    }
  }

  async end(): Promise<void> {
    if (this.sender) {
      await this.sender.close();
      this.sender = null;
    }
    this.configDatabase?.close();
    this.configDatabase = null;
  }
}

const createTransport = async (opts: SyslogTransportOptions) => {
  applyLogCertificateAuthorities(opts.standardCertificateAuthorities, opts.configDatabasePath);
  const transport = new SyslogTransport(opts);
  await transport.connect();
  return build(
    async source => {
      for await (const log of source) {
        transport.send(log);
      }
    },
    {
      close: async () => {
        await transport.end();
      }
    }
  );
};

export default createTransport;

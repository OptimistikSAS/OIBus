import net from 'node:net';
import tls from 'node:tls';

import type { AccessOptions } from 'basic-ftp';
import { Client as FTPClient } from 'basic-ftp';

import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import type { ServerTrustConnector } from './server-trust.utils';
import { toServerNotTrustedError } from './server-trust.utils';
import { getErrorMessage } from './utils';
import type { TlsTrustSettings } from './utils-tls';
import { TlsServerTrust } from './utils-tls';

// The timeout of basic-ftp, given to the probe reading the certificate of the server, in ms
const CONNECTION_TIMEOUT = 30_000;
// The anonymous login of a connector without authentication (the defaults of basic-ftp)
const ANONYMOUS_USER = 'anonymous';
const ANONYMOUS_PASSWORD = 'guest';

/** The settings of the connection, the same in the South and North connectors */
export interface FTPConnectionSettings extends Partial<TlsTrustSettings> {
  host: string;
  port: number;
  encryption: 'none' | 'explicit' | 'implicit';
  authentication: 'none' | 'password';
  username?: string | null;
  password?: string | null;
}

/**
 * The connections of a connector to an FTP server, over plain FTP or FTPS: TLS negotiated on the connection (explicit,
 * `AUTH TLS`) or from its start (implicit). With FTPS, the certificate of the server is validated like the other TLS
 * connectors (see `TlsServerTrust`), and basic-ftp protects the data connections too (`PROT P`), reusing the TLS session of
 * the control connection, as most servers require. The settings are read at each use: the connector may change them.
 */
export class FTPConnection {
  /** The validation of the certificate of the server, with FTPS (see `TlsServerTrust`) */
  readonly tlsServerTrust: TlsServerTrust;

  private readonly getSettings: () => FTPConnectionSettings;
  private readonly connector: ServerTrustConnector;

  constructor(
    getSettings: () => FTPConnectionSettings,
    getFormIdentity: () => ServerIdentity | null,
    certificateService: CertificateService,
    connector: ServerTrustConnector
  ) {
    this.getSettings = getSettings;
    this.connector = connector;
    this.tlsServerTrust = new TlsServerTrust(
      () => ({
        certificateValidation: this.getSettings().certificateValidation ?? 'standard',
        trustedCertificateId: this.getSettings().trustedCertificateId
      }),
      getFormIdentity,
      certificateService,
      () => {
        const { encryption, host, port } = this.getSettings();
        if (encryption !== 'explicit' && encryption !== 'implicit') {
          return null;
        }
        const address = net.isIPv6(host) ? `[${host}]` : host;
        return encryption === 'explicit'
          ? { url: `ftp://${address}:${port}`, defaultPort: 21, proxy: null, timeoutMs: CONNECTION_TIMEOUT, startTls: 'ftp' }
          : { url: `ftps://${address}:${port}`, defaultPort: 990, proxy: null, timeoutMs: CONNECTION_TIMEOUT };
      },
      (presented, status) => this.connector.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /**
   * Opens a connection to the server, logged in, which the caller closes. The error tells how to trust a certificate refused,
   * kept as pending for a user to review and trust it, or which port the encryption usually uses when the connection failed on
   * the port of the other one.
   */
  async open(): Promise<FTPClient> {
    const client = new FTPClient();
    try {
      await client.access(this.createConnectionOptions());
      return client;
    } catch (error: unknown) {
      // basic-ftp leaves the connection open when the server only refuses a command, such as the login
      client.close();
      if (await this.tlsServerTrust.refuseIfNotTrusted(error)) {
        const notTrustedError = toServerNotTrustedError(this.connector, error);
        if (notTrustedError !== error) {
          throw notTrustedError;
        }
      }
      const { encryption, port } = this.getSettings();
      if (encryption === 'implicit' && port === 21) {
        throw new Error(`${getErrorMessage(error)}. Implicit FTPS servers usually listen on port 990, not 21`);
      }
      if (encryption === 'explicit' && port === 990) {
        throw new Error(`${getErrorMessage(error)}. Port 990 is usually the port of implicit FTPS, explicit FTPS using port 21`);
      }
      throw error;
    }
  }

  /** What the test of a connector tells of a connection open: the server, the encryption and the user */
  describe(client: FTPClient): OIBusConnectionTestResult['items'] {
    const { host, port, authentication, username } = this.getSettings();
    return [
      { key: 'Host', value: `${host}:${port}` },
      { key: 'Encryption', value: this.describeEncryption(client) },
      { key: 'Username', value: authentication === 'none' ? ANONYMOUS_USER : username || '' }
    ];
  }

  /** The encryption of a connection: none, or FTPS with the version of TLS negotiated */
  private describeEncryption(client: FTPClient): string {
    const socket = client.ftp?.socket;
    if (!(socket instanceof tls.TLSSocket)) {
      return 'None';
    }
    return `${this.getSettings().encryption === 'implicit' ? 'Implicit' : 'Explicit'} FTPS (${socket.getProtocol() ?? 'TLS'})`;
  }

  /**
   * The options of the connection: plain FTP, or FTPS, explicit (`AUTH TLS` on the connection) or implicit (TLS from its
   * start), the certificate of the server being validated as the settings tell. basic-ftp gives the same TLS options to the
   * data connections, resuming the TLS session of the control connection.
   */
  createConnectionOptions(): AccessOptions {
    const { host, port, authentication, username, password, encryption } = this.getSettings();
    // without authentication, the anonymous login (basic-ftp only applies it when given no user at all)
    const options: AccessOptions =
      authentication === 'none'
        ? { host, port, user: ANONYMOUS_USER, password: ANONYMOUS_PASSWORD }
        : { host, port, user: username || '', password: password ? encryptionService.decryptText(password) : '' };
    switch (encryption) {
      case 'explicit':
        // a copy: basic-ftp adds the host to the options it is given
        return { ...options, secure: true, secureOptions: { ...this.tlsServerTrust.tls() } };
      case 'implicit':
        return { ...options, secure: 'implicit', secureOptions: { ...this.tlsServerTrust.tls() } };
      default:
        return { ...options, secure: false };
    }
  }
}

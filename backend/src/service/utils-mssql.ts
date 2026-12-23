import net from 'node:net';
import tls from 'node:tls';

import type { config, ConnectionPool, Transaction } from 'mssql';
import mssql from 'mssql';

import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type { ILogger } from '../model/logger.model';
import { OIBusTestingError } from '../model/types';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import type { ServerTrustConnector } from './server-trust.utils';
import { toServerNotTrustedError } from './server-trust.utils';
import { getErrorMessage } from './utils';
import type { TlsTrust } from './utils-tls';
import { TLS_NOT_ACCEPTED_ERROR_CODE, TlsServerTrust } from './utils-tls';

// The codes of the errors of a server not reached: the host or the port to check
const UNREACHABLE_ERROR_CODES = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH'];
// Timeout of the queries run without their own (connection test, explore, discovery), in ms
const DEFAULT_REQUEST_TIMEOUT = 15_000;

// The errors which may not happen again although the server gives them the severity of a refused statement (below 17):
// deadlock, lock timeout, snapshot conflict, database read-only, being restored or on a secondary replica, server shutting
// down, Azure SQL reconfiguring or at the limits of its resources, transactions conflicting on a memory-optimized table
const TRANSIENT_ERRORS: ReadonlyArray<number> = [
  1205, 1222, 3960, 3906, 927, 976, 978, 983, 6005, 49918, 49919, 49920, 10928, 10929, 41301, 41302, 41305, 41325
];
// From this severity, the server lacks resources (disk or log full, memory...) or has an error of its own
const RESOURCES_SEVERITY = 17;

/**
 * Whether running the same statement later may work: the connection was lost, the request timed out, or the server can't run
 * it for now. Not when the server refuses the statement or its values.
 */
export const isTransientMSSQLError = (error: unknown): boolean => {
  // Only the errors of the server have a number
  if (!(error instanceof Error) || !('number' in error) || typeof error.number !== 'number') {
    return true;
  }
  const severity = 'class' in error ? Number(error.class) : 0;
  return severity >= RESOURCES_SEVERITY || TRANSIENT_ERRORS.includes(error.number);
};

/** The settings of the connection to a SQL Server, the same for the connectors reading and writing it */
export interface MSSQLConnectionSettings {
  host: string;
  port: number;
  connectionTimeout: number;
  database: string;
  encryption: boolean;
  certificateValidation?: 'standard' | 'trusted' | 'none';
  trustedCertificateId?: string | null;
  username: string | null;
  password: string | null;
  domain: string | null;
  idleTimeout: number;
}

/**
 * The connection of a connector to a SQL Server: its options, its pool of connections, the trust in the certificate of the
 * server, and its test. The settings and the logger are read at each use: the connector may change them.
 */
export class MSSQLConnection {
  // Connection pool shared by the queries while the connector runs, sized to getMaxConnections(). Connected on the first
  // query rather than in open(), so that an unreachable database fails the run (retried by the next one) instead of the
  // start. Null when the connector is not running: the queries of a test then open their own pool.
  private pool: Promise<ConnectionPool> | null = null;
  private poolEnabled = false;

  /** The validation of the certificate of the server, with encryption (see `TlsServerTrust`, and `createConnectionOptions`) */
  readonly tlsServerTrust: TlsServerTrust;

  private readonly getSettings: () => MSSQLConnectionSettings;
  private readonly getMaxConnections: () => number;
  private readonly connector: ServerTrustConnector;
  private readonly getLogger: () => ILogger;

  constructor(
    getSettings: () => MSSQLConnectionSettings,
    getMaxConnections: () => number,
    getFormIdentity: () => ServerIdentity | null,
    certificateService: CertificateService,
    connector: ServerTrustConnector,
    getLogger: () => ILogger
  ) {
    this.getSettings = getSettings;
    this.getMaxConnections = getMaxConnections;
    this.connector = connector;
    this.getLogger = getLogger;
    this.tlsServerTrust = new TlsServerTrust(
      () => ({
        // `none` validates no certificate: its connections do not take these options
        certificateValidation: this.getSettings().certificateValidation === 'trusted' ? 'trusted' : 'standard',
        trustedCertificateId: this.getSettings().trustedCertificateId
      }),
      getFormIdentity,
      certificateService,
      () => {
        const { encryption, certificateValidation, host, port, connectionTimeout } = this.getSettings();
        // No certificate to review without encryption, nor when any is accepted. Nor for a named instance (`host\instance`),
        // whose port the SQL Server Browser gives: its certificate is still validated at each connection.
        if (!encryption || certificateValidation === 'none' || host.includes('\\')) {
          return null;
        }
        return {
          url: `mssql://${net.isIPv6(host) ? `[${host}]` : host}:${port}`,
          defaultPort: 1433,
          proxy: null,
          timeoutMs: connectionTimeout,
          startTls: 'tds'
        };
      },
      (presented, status) => this.connector.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /** The identity the server presents, read before connecting: its errors tell what to check, as the connection's do */
  async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    try {
      return await this.tlsServerTrust.retrieveServerIdentity();
    } catch (error: unknown) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && UNREACHABLE_ERROR_CODES.includes(code)) {
        throw new Error(`Please check host and port. ${getErrorMessage(error)}`, { cause: error });
      }
      if (code === TLS_NOT_ACCEPTED_ERROR_CODE) {
        throw new Error(
          `The server does not accept encrypted connections: configure encryption on the server, or turn encryption off. ${getErrorMessage(error)}`,
          { cause: error }
        );
      }
      throw error;
    }
  }

  /** From now on, the queries share a pool of connections, connected on the first one */
  open(): void {
    this.poolEnabled = true;
  }

  /** Closes the pool: the next queries open their own */
  async close(): Promise<void> {
    this.poolEnabled = false;
    const pool = this.pool;
    this.pool = null;
    if (pool) {
      try {
        await (await pool).close();
      } catch {
        // The pool never connected: nothing to close
      }
    }
  }

  /**
   * The options of the connections. With encryption, the certificate of the server is validated as `certificateValidation`
   * tells: `standard` or `trusted` (see `TlsServerTrust`), or `none`, accepting any certificate (as the former "Trust server
   * certificate"). tedious only gives the options of a secure context to Node.js (no `checkServerIdentity`, needed to
   * trust a certificate whatever its host name and to refuse the ones revoked in the store): it accepts the certificate,
   * checked as soon as the TLS handshake is done, before the login is sent (see `checkServerCertificate`).
   */
  createConnectionOptions(): config {
    const settings = this.getSettings();
    const trust = settings.encryption && settings.certificateValidation !== 'none' ? this.tlsServerTrust.tls() : null;
    const config: config = {
      user: settings.username || undefined,
      password: settings.password ? encryptionService.decryptText(settings.password) : undefined,
      server: settings.host,
      port: settings.port,
      database: settings.database,
      connectionTimeout: settings.connectionTimeout,
      requestTimeout: DEFAULT_REQUEST_TIMEOUT,
      options: {
        encrypt: settings.encryption,
        trustServerCertificate: settings.encryption,
        cryptoCredentialsDetails: trust
          ? {
              ...(trust.ca ? { ca: trust.ca } : {}),
              ...(trust.allowPartialTrustChain ? { allowPartialTrustChain: true } : {})
            }
          : {},
        useUTC: true
      }
    };
    if (trust) {
      // the server name of a named instance (`host\instance`), as tedious connects to it
      const hostname = settings.host.split('\\')[0];
      config.beforeConnect = connection => {
        let checked = false;
        connection.on('secure', (socket: tls.TLSSocket) => {
          checked = true;
          checkServerCertificate(socket, connectedServerName(connection, hostname), trust);
        });
        // tedious accepts any certificate (`trustServerCertificate`): a version no longer reporting its TLS connection
        // (`secure`) connects without the certificate checked, never used then
        connection.once('connect', (error?: Error) => {
          if (!error && !checked) {
            this.getLogger().error(
              'MSSQL connection closed: its TLS connection was not reported, the certificate of the server was not checked'
            );
            connection.close();
          }
        });
      };
    }
    if (settings.domain) {
      config.domain = settings.domain;
    }
    return config;
  }

  /**
   * Runs `fn` on the pool of the running connector, connected on first use, or on a pool of its own closed afterwards when
   * the connector is not running (e.g. testing an item).
   */
  async withPool<T>(fn: (pool: ConnectionPool) => Promise<T>): Promise<T> {
    if (!this.poolEnabled) {
      let pool: ConnectionPool;
      try {
        pool = await new mssql.ConnectionPool(this.createConnectionOptions()).connect();
      } catch (error: unknown) {
        throw await this.toConnectionError(error);
      }
      try {
        return await fn(pool);
      } catch (error: unknown) {
        throw await this.toConnectionError(error);
      } finally {
        await pool.close();
      }
    }
    if (!this.pool) {
      // The error of its connection is read once, whatever the queries waiting for it (see toConnectionError)
      const pool = this.connectPool().catch(async (error: unknown) => {
        throw await this.toConnectionError(error);
      });
      this.pool = pool;
      // Connected again by the next query
      pool.catch(() => {
        if (this.pool === pool) this.pool = null;
      });
    }
    const pool = await this.pool;
    try {
      return await fn(pool);
    } catch (error: unknown) {
      // a connection the pool opens later fails as a query does
      throw await this.toConnectionError(error);
    }
  }

  /**
   * Runs `fn` in a transaction, committed once it is done, on a connection of the pool (see `withPool`). When it fails, the
   * transaction is rolled back and the pool is closed, the next query connecting another one: a connection whose transaction
   * could not be ended (timeout...) must never be used again, what is written in it afterwards would not be committed.
   */
  async withTransaction<T>(requestTimeout: number, fn: (transaction: Transaction) => Promise<T>): Promise<T> {
    return await this.withPool(async pool => {
      const transaction = pool.transaction({ requestTimeout });
      try {
        await transaction.begin();
        const result = await fn(transaction);
        await transaction.commit();
        return result;
      } catch (error: unknown) {
        try {
          // Gives the connection back to the pool, which would wait for it to close
          await transaction.rollback();
        } catch {
          // Not begun, or already ended by the server: closing the connection cancels what is left
        }
        await this.discardPool(pool);
        throw error;
      }
    });
  }

  /** Connects a pool of its own, and reads the number of tables and the version of the server */
  async test(): Promise<OIBusConnectionTestResult> {
    const config = this.createConnectionOptions();

    let pool;
    let request;
    try {
      pool = await new mssql.ConnectionPool(config).connect();
      request = pool.request();
    } catch (error: unknown) {
      const connectionError = await this.toConnectionError(error);
      if (connectionError !== error) {
        throw connectionError;
      }
      switch ((error as { code: string }).code) {
        case 'ETIMEOUT':
        case 'ESOCKET':
          throw new OIBusTestingError(`Please check host and port. ${getErrorMessage(error)}`);

        case 'ELOGIN':
          throw new OIBusTestingError(`Please check username, password and database name. ${getErrorMessage(error)}`);

        default:
          throw new OIBusTestingError(`Unable to connect to database. ${getErrorMessage(error)}`);
      }
    }

    let table_count;
    try {
      const {
        recordsets: [recordset]
      } = await request.query<Array<Record<string, string | number>>>(`
        SELECT COUNT_BIG(*) AS table_count
        FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_TYPE = 'BASE TABLE'
      `);
      table_count = (recordset[0]?.table_count as number) ?? 0;
    } catch (error: unknown) {
      await pool.close();
      throw new OIBusTestingError(`Unable to read tables in database "${this.getSettings().database}". ${getErrorMessage(error)}`);
    }

    if (table_count === 0) {
      await pool.close();
      throw new OIBusTestingError(`Database "${this.getSettings().database}" has no tables`);
    }

    const items: Array<{ key: string; value: string }> = [{ key: 'Tables', value: String(table_count) }];

    try {
      const {
        recordsets: [versionResult]
      } = await request.query<Array<Record<string, string>>>(`SELECT @@VERSION AS version`);
      const version = versionResult[0]?.version;
      if (version) {
        items.unshift({ key: 'Version', value: version.split('\n')[0].trim() });
      }
    } catch {
      // Version info not available
    }

    await pool.close();
    return { items };
  }

  /**
   * The error of a connection: when the certificate of the server does not validate, the certificate it presents is kept
   * as pending, for a user to review and trust it, and the error tells how to
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    return (await this.tlsServerTrust.refuseIfNotTrusted(error)) ? toServerNotTrustedError(this.connector, error) : error;
  }

  private async discardPool(pool: ConnectionPool): Promise<void> {
    this.pool = null;
    try {
      await pool.close();
    } catch (error: unknown) {
      this.getLogger().warn(`Error while closing the MSSQL connections: ${getErrorMessage(error)}`);
    }
  }

  private connectPool(): Promise<ConnectionPool> {
    const pool = new mssql.ConnectionPool({
      ...this.createConnectionOptions(),
      pool: { min: 0, max: this.getMaxConnections(), idleTimeoutMillis: this.getSettings().idleTimeout }
    });
    // Without a listener, a connection error raised outside a query would crash the process
    pool.on('error', (error: unknown) => this.getLogger().error(`MSSQL connection pool error: ${getErrorMessage(error)}`));
    return pool.connect();
  }
}

/**
 * The server tedious connected to, whose certificate is checked: the one SQL Server routed the connection to (Azure SQL
 * redirection, read-only routing of an availability group), as tedious validates it, or the host of the settings
 */
const connectedServerName = (connection: object, hostname: string): string => {
  const routingData: unknown = Reflect.get(connection, 'routingData');
  const server: unknown = routingData && typeof routingData === 'object' ? Reflect.get(routingData, 'server') : undefined;
  return typeof server === 'string' && server ? server : hostname;
};

/**
 * The error Node.js reports when only the host name does not match the certificate: the certificate itself validated (Node.js
 * checks the host name only then)
 */
const HOSTNAME_MISMATCH_ERROR_CODE = 'ERR_TLS_CERT_ALTNAME_INVALID';

/**
 * Refuses the certificate the server presents once the TLS handshake is done, before the login is sent, as Node.js would with
 * these options (see `createConnectionOptions`): it must validate against the trusted certificate or the public certification
 * authorities, then pass `checkServerIdentity` (the host name, or the trusted certificate itself, and the certificates
 * revoked in the store), in place of the host name check of Node.js. The connection is destroyed in a microtask: tedious
 * still uses it once the `secure` event is emitted, and only sends the login in a later one.
 */
export const checkServerCertificate = (socket: tls.TLSSocket, hostname: string, trust: TlsTrust): void => {
  const authorizationError = socket.authorizationError ? String(socket.authorizationError) : null;
  const error =
    !authorizationError || authorizationError === HOSTNAME_MISMATCH_ERROR_CODE
      ? (trust.checkServerIdentity ?? tls.checkServerIdentity)(hostname, socket.getPeerCertificate(true))
      : Object.assign(new Error(`The certificate of the server does not validate: ${authorizationError}`), { code: authorizationError });
  if (error) {
    queueMicrotask(() => socket.destroy(error));
  }
};

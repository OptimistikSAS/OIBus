import net from 'node:net';
import path from 'node:path';

import type { ConnectionAttributes } from 'oracledb';
import oracledb from 'oracledb';

import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type { ILogger } from '../model/logger.model';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import { withOracleTlsTrust } from './oracle-tls';
import type { ServerTrustConnector } from './server-trust.utils';
import { toServerNotTrustedError } from './server-trust.utils';
import { getErrorMessage } from './utils';
import { SERVER_REVOKED_ERROR_CODE } from './utils-server-identity';
import { TlsServerTrust } from './utils-tls';

// The codes of the errors of a server not reached: the host or the port to check
const UNREACHABLE_ERROR_CODES = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH'];
// What to check when the TLS connection fails for another reason than the certificate of the server
const TCPS_PORT_HINT = 'Please check that the port is the TCPS port of the listener (2484 usually), or turn SSL off.';
// Seconds the connections still in use are left to finish when the pool closes
const POOL_DRAIN_TIME = 10;
// The timeout of reading the certificate of the server without connection timeout, in ms
const DEFAULT_CONNECTION_TIMEOUT = 15_000;

// The numbers (ORA-...) of the errors the server gives when it can't run a statement for now
const TRANSIENT_ERRORS: ReadonlySet<number> = new Set([
  // Too many sessions or processes, session killed or closed by the limits of the user
  18, 19, 20, 28, 1012, 2391, 2396, 2399,
  // Resource busy, deadlock, timeout of a lock, transaction in doubt or not serializable
  51, 54, 60, 1591, 2049, 4020, 4021, 8177, 30006,
  // Statement interrupted
  1013,
  // Server starting, stopping, not open, or read-only
  1033, 1034, 1035, 1089, 1090, 1092, 1109, 3113, 3114, 3135, 16000, 16456,
  // Package just compiled again (used by a trigger), or connection moved to another server during the transaction
  4061, 4068, 25402, 25405, 25408,
  // Archiver blocked, memory or space missing
  257, 1536, 1628, 1630, 1631, 1632, 1650, 1651, 1652, 1653, 1654, 1655, 1658, 1683, 1688, 1691, 1692, 4030, 4031, 4036, 30036
]);
// The errors of the network layer of Oracle and of its listener
const isNetworkError = (number: number): boolean => number >= 12150 && number <= 12629;

/**
 * Whether running the same statement later may work: the connection was lost, the query timed out, or the server can't run it
 * for now. Not when the server refuses the statement or its values.
 */
export const isTransientOracleError = (error: unknown): boolean => {
  // The other errors are the ones of the driver (NJS-...): connection lost, timeout
  const number = Number(/^ORA-(\d+)/.exec(String((error as { code?: unknown } | null)?.code))?.[1] ?? NaN);
  return Number.isNaN(number) || TRANSIENT_ERRORS.has(number) || isNetworkError(number);
};

/** The settings of the connection to an Oracle database, the same for the connectors reading and writing it */
export interface OracleConnectionSettings {
  thickMode: boolean;
  oracleClient?: string | null;
  host: string;
  port: number;
  connectionTimeout: number;
  database: string;
  username: string | null;
  password: string | null;
  idleTimeout: number;
  sslMode: boolean;
  certificateValidation?: 'standard' | 'trusted';
  trustedCertificateId?: string | null;
}

/**
 * The connection of a connector to an Oracle database: its options, its pool of connections, the trust in the certificate of
 * the server, and its test. The settings are read at each use: the connector may change them.
 */
export class OracleConnection {
  // Connection pool shared by the queries while the connector runs, sized to getMaxConnections(). Created on the first
  // query, its connections opened on demand. Null when the connector is not running: the queries of a test then open
  // their own connection.
  private pool: Promise<oracledb.Pool> | null = null;
  private poolEnabled = false;
  // Whether the logs tell that the validation of the connector does not apply in thick mode
  private thickModeTlsWarned = false;

  /** The validation of the certificate of the server, with TLS (`sslMode`) in thin mode (see `TlsServerTrust`) */
  readonly tlsServerTrust: TlsServerTrust;

  private readonly getSettings: () => OracleConnectionSettings;
  private readonly getMaxConnections: () => number;
  private readonly connector: ServerTrustConnector;
  private readonly getLogger: () => ILogger;

  constructor(
    getSettings: () => OracleConnectionSettings,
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
        certificateValidation: this.getSettings().certificateValidation ?? 'standard',
        trustedCertificateId: this.getSettings().trustedCertificateId
      }),
      getFormIdentity,
      certificateService,
      () => {
        const { sslMode, host, port, connectionTimeout } = this.getSettings();
        // in thick mode, the Oracle Client validates the certificate with its own wallet
        if (!sslMode || !oracledb.thin) {
          return null;
        }
        return {
          url: `tcps://${net.isIPv6(host) ? `[${host}]` : host}:${port}`,
          defaultPort: 2484,
          proxy: null,
          timeoutMs: connectionTimeout || DEFAULT_CONNECTION_TIMEOUT
        };
      },
      (presented, status) => this.connector.serverIdentityVerifier.refuse(presented, status)
    );
    const { thickMode, oracleClient } = this.getSettings();
    if (thickMode && oracleClient) {
      try {
        if (!oracledb.oracleClientVersion) {
          oracledb.initOracleClient({ libDir: path.resolve(oracleClient) });
          this.getLogger().info(`Successfully loaded Oracle Thick mode from ${path.resolve(oracleClient)}`);
        }
      } catch (err) {
        this.getLogger().error(
          `FATAL: Failed to initialize Oracle Thick mode. Falling back to Thin mode. Error details: ${getErrorMessage(err)}`
        );
      }
    }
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
      // the server did not complete the TLS handshake: a listener without TCPS on this port
      if (code === 'ECONNRESET' || code === 'EPROTO' || (typeof code === 'string' && code.startsWith('ERR_SSL_'))) {
        throw new Error(`${TCPS_PORT_HINT} ${getErrorMessage(error)}`, { cause: error });
      }
      throw error;
    }
  }

  /** From now on, the queries share a pool of connections, opened on demand */
  open(): void {
    this.poolEnabled = true;
  }

  /** Closes the pool: the next queries open their own connection */
  async close(): Promise<void> {
    this.poolEnabled = false;
    const pool = this.pool;
    this.pool = null;
    if (pool) {
      try {
        // Leaves the connections still in use a few seconds to finish
        await (await pool).close(POOL_DRAIN_TIME);
      } catch {
        // The pool was never created: nothing to close
      }
    }
  }

  /**
   * Runs `fn` on a connection of the pool of the running connector, created on first use, or on a connection of its own
   * closed afterwards when the connector is not running (e.g. testing an item). With `dropOnError`, the connection does not
   * go back to the pool when `fn` fails.
   */
  async withConnection<T>(fn: (connection: oracledb.Connection) => Promise<T>, dropOnError = false): Promise<T> {
    process.env.ORA_SDTZ = 'UTC';
    oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
    if (!this.poolEnabled) {
      const connection = await this.openConnection(() => oracledb.getConnection(this.createConnectionAttributes()));
      return await this.runAndClose(connection, fn, dropOnError);
    }
    if (!this.pool) {
      const pool = this.createPool();
      this.pool = pool;
      // Created again by the next query
      pool.catch(() => {
        if (this.pool === pool) this.pool = null;
      });
    }
    const pool = await this.pool;
    const connection = await this.openConnection(() => pool.getConnection());
    // A pooled connection keeps the call timeout set by its previous query
    connection.callTimeout = 0;
    return await this.runAndClose(connection, fn, dropOnError);
  }

  /** Runs `fn` on a connection, then closes it, which gives it back to its pool if it has one */
  private async runAndClose<T>(
    connection: oracledb.Connection,
    fn: (connection: oracledb.Connection) => Promise<T>,
    dropOnError: boolean
  ): Promise<T> {
    let drop = dropOnError;
    try {
      const result = await fn(connection);
      drop = false;
      return result;
    } finally {
      try {
        await connection.close({ drop });
      } catch {
        // Already closed: must not hide the result or the error of the query
      }
    }
  }

  /**
   * Runs `fn` in a transaction, committed once it is done, on a connection as `withConnection` gives. When it fails, the
   * connection is closed, which cancels the transaction. `requestTimeout` is the timeout of each statement, in ms.
   */
  async withTransaction<T>(requestTimeout: number, fn: (connection: oracledb.Connection) => Promise<T>): Promise<T> {
    return await this.withConnection(async connection => {
      connection.callTimeout = requestTimeout;
      const result = await fn(connection);
      await connection.commit();
      return result;
    }, true);
  }

  /** Opens a connection of its own, and checks that the schema of the user has tables when the connector reads them */
  async test(requireTables: boolean): Promise<OIBusConnectionTestResult> {
    const config = this.createConnectionAttributes();

    let connection;
    try {
      connection = await this.openWithTrust(() => oracledb.getConnection(config));
      await connection.ping();
    } catch (error: unknown) {
      if (connection) {
        await connection.close();
      }
      const connectionError = await this.toConnectionError(error);
      if (connectionError !== error) {
        throw connectionError;
      }
      // the server presents a certificate revoked in the store, which its message tells
      if ((error as { cause?: { code?: unknown } }).cause?.code === SERVER_REVOKED_ERROR_CODE) {
        throw error;
      }

      switch ((error as { code: string }).code) {
        case 'NJS-515':
        case 'NJS-503':
          throw new Error(`Please check host and port. ${getErrorMessage(error)}`);

        // the TLS connection failed for another reason than the certificate: the port of the listener does not accept TCPS
        case 'NJS-506':
          throw new Error(`${TCPS_PORT_HINT} ${getErrorMessage(error)}`);

        case 'ORA-01017':
          throw new Error(`Please check username and password. ${getErrorMessage(error)}`);

        case 'NJS-518':
          throw new Error(
            `Cannot connect to database "${this.getSettings().database}". Service is not registered. ${getErrorMessage(error)}`
          );

        default:
          throw new Error(`Unexpected error. ${getErrorMessage(error)}`);
      }
    }

    if (!requireTables) {
      await connection.close();
      return { items: [] };
    }

    let table_count = 0;
    try {
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
      const { rows } = await connection.execute(`
      SELECT COUNT(*) AS TABLE_COUNT
        FROM ALL_TABLES
        WHERE OWNER = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')
      `);
      if (rows) {
        const result = rows[0] as { TABLE_COUNT: number };
        table_count = result?.TABLE_COUNT || 0;
      }
    } catch (error: unknown) {
      await connection.close();
      throw new Error(`Unable to read tables in database "${this.getSettings().database}": ${getErrorMessage(error)}`);
    }

    await connection.close();

    if (table_count === 0) {
      throw new Error(`No tables in the "${this.getSettings().username}" schema`);
    }
    return { items: [] };
  }

  /**
   * The error of a connection: when the certificate of the server does not validate, the certificate it presents is kept
   * as pending, for a user to review and trust it, and the error tells how to
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    return (await this.tlsServerTrust.refuseIfNotTrusted(error)) ? toServerNotTrustedError(this.connector, error) : error;
  }

  /**
   * Runs `open`, which opens connections to the database (a connection, or a pool opening them later on): with TLS, they
   * validate the certificate of the server with the trust of the connector (see `withOracleTlsTrust`)
   */
  private async openWithTrust<T>(open: () => Promise<T>): Promise<T> {
    const settings = this.getSettings();
    if (!settings.sslMode) {
      return await open();
    }
    if (!oracledb.thin) {
      if (!this.thickModeTlsWarned) {
        this.thickModeTlsWarned = true;
        this.getLogger().warn(
          'In thick mode, the Oracle Client validates the certificate of the server with its own wallet: the server certificate validation of the connector does not apply'
        );
      }
      return await open();
    }
    return await withOracleTlsTrust(this.tlsServerTrust.tls(), settings.host, open);
  }

  /** `openWithTrust`, its errors being the errors of a connection (see `toConnectionError`) */
  private async openConnection<T>(open: () => Promise<T>): Promise<T> {
    try {
      return await this.openWithTrust(open);
    } catch (error: unknown) {
      throw await this.toConnectionError(error);
    }
  }

  private createPool(): Promise<oracledb.Pool> {
    // the pool opens its connections later on in the context it is created in: with the trust of the connector
    return this.openConnection(() =>
      oracledb.createPool({
        ...this.createConnectionAttributes(),
        poolMin: 0,
        poolMax: this.getMaxConnections(),
        poolIncrement: 1,
        // In seconds
        poolTimeout: Math.ceil(this.getSettings().idleTimeout / 1000)
      })
    );
  }

  /** The connection to the database, as the connector settings describe it. */
  private createConnectionAttributes(): ConnectionAttributes {
    const settings = this.getSettings();
    // tcps: TLS from the start, validated with the trust of the connector in thin mode (see `openConnection`), otherwise against the
    // certification authorities of Node.js, or of the wallet of the Oracle Client in thick mode, with the host name
    let connectString = `${settings.sslMode ? 'tcps://' : ''}${settings.host}:${settings.port}/${settings.database}`;
    if (settings.connectionTimeout) {
      connectString += `?connect_timeout=${settings.connectionTimeout}ms`;
    }
    return {
      user: settings.username || undefined,
      password: settings.password ? encryptionService.decryptText(settings.password) : undefined,
      connectString
    };
  }
}

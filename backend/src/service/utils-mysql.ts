import net from 'node:net';

import mysql from 'mysql2/promise';

import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import { toMySQLSslOptions } from './mysql-tls';
import type { ServerTrustConnector } from './server-trust.utils';
import { toServerNotTrustedError } from './server-trust.utils';
import { getErrorMessage } from './utils';
import { TLS_NOT_ACCEPTED_ERROR_CODE, TlsServerTrust } from './utils-tls';

// The codes of the errors of a server not reached: the host or the port to check
const UNREACHABLE_ERROR_CODES = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH'];

// Classes (SQLSTATE) of the errors the server gives when it can't run a statement for now: connection, transaction rolled back
// (deadlock...), statement interrupted
const TRANSIENT_ERROR_CLASSES: ReadonlyArray<string> = ['08', '40', '70'];
// The other ones, most having the class of any error: disk full or failing (3, 1021, 1026, 1030, 1114), out of memory (1037, 1038,
// 1041), row changed by another transaction (1020), too many connections or queries for the user (1203, 1226), lock not available
// (1205, 1206, 1223), server or transaction read-only (1290, 1792, 1836), commit failed (1180), table just changed (1412, 1615), too
// many prepared statements on the server (1461)
const TRANSIENT_ERRORS: ReadonlyArray<number> = [
  3, 1020, 1021, 1026, 1030, 1037, 1038, 1041, 1114, 1180, 1203, 1205, 1206, 1223, 1226, 1290, 1412, 1461, 1615, 1792, 1836
];
// The server closes the connection of a statement bigger than its max_allowed_packet: it would be the same again
const STATEMENT_TOO_BIG_ERROR = 1153;

/**
 * Whether running the same statement later may work: the connection was lost, the query timed out, or the server can't run it
 * for now. Not when the server refuses the statement or its values.
 */
export const isTransientMySQLError = (error: unknown): boolean => {
  // Only the errors of the server have a state
  if (!(error instanceof Error) || !('sqlState' in error) || typeof error.sqlState !== 'string' || !error.sqlState) {
    return true;
  }
  const errno = 'errno' in error ? Number(error.errno) : 0;
  if (errno === STATEMENT_TOO_BIG_ERROR) {
    return false;
  }
  return TRANSIENT_ERROR_CLASSES.includes(error.sqlState.slice(0, 2)) || TRANSIENT_ERRORS.includes(errno);
};

/** The settings of the connection to a MySQL or MariaDB server, the same for the connectors reading and writing it */
export interface MySQLConnectionSettings {
  host: string;
  port: number;
  connectionTimeout: number;
  sslMode: boolean;
  certificateValidation?: 'standard' | 'trusted';
  trustedCertificateId?: string | null;
  database: string;
  username: string | null;
  password: string | null;
  idleTimeout: number;
}

/**
 * The connection of a connector to a MySQL or MariaDB server: its options, its pool of connections, the trust in the
 * certificate of the server, and its test. The settings are read at each use: the connector may change them.
 */
export class MySQLConnection {
  // Connection pool shared by the queries while the connector runs, sized to getMaxConnections(). Its connections are
  // opened on demand. Null when the connector is not running: the queries of a test then open their own connection.
  private pool: mysql.Pool | null = null;
  private poolEnabled = false;

  /** The validation of the certificate of the server, with TLS (`sslMode`) (see `TlsServerTrust`) */
  readonly tlsServerTrust: TlsServerTrust;

  private readonly getSettings: () => MySQLConnectionSettings;
  private readonly getMaxConnections: () => number;
  private readonly connector: ServerTrustConnector;

  constructor(
    getSettings: () => MySQLConnectionSettings,
    getMaxConnections: () => number,
    getFormIdentity: () => ServerIdentity | null,
    certificateService: CertificateService,
    connector: ServerTrustConnector
  ) {
    this.getSettings = getSettings;
    this.getMaxConnections = getMaxConnections;
    this.connector = connector;
    this.tlsServerTrust = new TlsServerTrust(
      () => ({
        certificateValidation: this.getSettings().certificateValidation ?? 'standard',
        trustedCertificateId: this.getSettings().trustedCertificateId
      }),
      getFormIdentity,
      certificateService,
      () => {
        const { sslMode, host, port, connectionTimeout } = this.getSettings();
        if (!sslMode) {
          return null;
        }
        return {
          url: `mysql://${net.isIPv6(host) ? `[${host}]` : host}:${port}`,
          defaultPort: 3306,
          proxy: null,
          timeoutMs: connectionTimeout,
          startTls: 'mysql'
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
          `The server does not accept TLS connections: enable TLS on the server, or turn SSL off. ${getErrorMessage(error)}`,
          { cause: error }
        );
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
      await pool.end();
    }
  }

  createConnectionOptions(): mysql.ConnectionOptions {
    const settings = this.getSettings();
    return {
      host: settings.host,
      port: settings.port,
      user: settings.username || undefined,
      password: settings.password ? encryptionService.decryptText(settings.password) : undefined,
      database: settings.database,
      connectTimeout: settings.connectionTimeout,
      timezone: 'Z',
      // validated with the trust of the connector, the standard validation without trusted certificate
      ...(settings.sslMode ? { ssl: toMySQLSslOptions(this.tlsServerTrust.tls(), settings.host) } : {})
    };
  }

  /**
   * Runs `fn` on a connection of the pool of the running connector, or on a connection of its own closed afterwards when
   * the connector is not running (e.g. testing an item).
   */
  async withConnection<T>(fn: (connection: mysql.Connection) => Promise<T>): Promise<T> {
    if (!this.poolEnabled) {
      let connection: mysql.Connection;
      try {
        connection = await mysql.createConnection(this.createConnectionOptions());
      } catch (error: unknown) {
        throw await this.toConnectionError(error);
      }
      try {
        return await fn(connection);
      } finally {
        try {
          await connection.end();
        } catch {
          // Already closed: must not hide the result or the error of the query
        }
      }
    }
    this.pool ??= this.createPool();
    let connection: mysql.PoolConnection;
    try {
      connection = await this.pool.getConnection();
    } catch (error: unknown) {
      throw await this.toConnectionError(error);
    }
    try {
      return await fn(connection);
    } finally {
      connection.release();
    }
  }

  /**
   * Runs `fn` in a transaction, committed once it is done, on a connection as `withConnection` gives. When it fails, the
   * connection is closed, which cancels the transaction: a statement given up (timeout...) may still use it.
   */
  async withTransaction<T>(requestTimeout: number, fn: (connection: mysql.Connection) => Promise<T>): Promise<T> {
    return await this.withConnection(async connection => {
      const run = (sql: string) => connection.query({ sql, timeout: requestTimeout });
      try {
        // Seconds. The server waits for a lock no longer than the client does: each retry would add one more waiting statement
        const lockTimeout = Math.max(1, Math.ceil(requestTimeout / 1000));
        // Strict: a value which can't be converted to the type of its column is refused, rather than replaced or cut
        await run(
          `SET SESSION sql_mode = CONCAT(@@sql_mode, ',STRICT_ALL_TABLES'), time_zone = '+00:00', ` +
            `innodb_lock_wait_timeout = ${lockTimeout}, lock_wait_timeout = ${lockTimeout}`
        );
        await run('START TRANSACTION');
        const result = await fn(connection);
        await run('COMMIT');
        return result;
      } catch (error: unknown) {
        connection.destroy();
        throw error;
      }
    });
  }

  /** Opens a connection of its own, and reads the number of tables and the version of the server */
  async test(): Promise<OIBusConnectionTestResult> {
    const config = this.createConnectionOptions();
    let connection;
    try {
      connection = await mysql.createConnection(config);
      await connection.ping();
    } catch (error: unknown) {
      if (connection) {
        await connection.end();
      }
      const connectionError = await this.toConnectionError(error);
      if (connectionError !== error) {
        throw connectionError;
      }

      switch ((error as { code: string }).code) {
        case 'ETIMEDOUT':
        case 'ECONNREFUSED':
          throw new Error(`Please check host and port. ${getErrorMessage(error)}`);

        case 'HANDSHAKE_NO_SSL_SUPPORT':
          throw new Error(
            `The server does not accept TLS connections: enable TLS on the server, or turn SSL off. ${getErrorMessage(error)}`
          );

        case 'ER_SECURE_TRANSPORT_REQUIRED':
          throw new Error(`The server only accepts TLS connections: turn SSL on. ${getErrorMessage(error)}`);

        // caching_sha2_password (the default of MySQL 8) sends the password encrypted with the key of the server, not
        // retrieved without TLS
        case 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED':
          throw new Error(`The server authenticates this user with caching_sha2_password: turn SSL on. ${getErrorMessage(error)}`);

        case 'ER_ACCESS_DENIED_ERROR':
          throw new Error(`Please check username and password. ${getErrorMessage(error)}`);

        case 'ER_DBACCESS_DENIED_ERROR':
          throw new Error(
            `User "${this.getSettings().username}" does not have access to database "${this.getSettings().database}". ${getErrorMessage(error)}`
          );

        case 'ER_BAD_DB_ERROR':
          throw new Error(`Database "${this.getSettings().database}" does not exist. ${getErrorMessage(error)}`);

        default:
          throw new Error(`Unexpected error. ${getErrorMessage(error)}`);
      }
    }

    let table_count;
    try {
      const [rows] = await connection.execute<Array<mysql.RowDataPacket>>(`
        SELECT COUNT(*) AS table_count
        FROM information_schema.TABLES AS TABLES
        WHERE table_schema = DATABASE()
          AND table_type = 'BASE TABLE'
      `);
      table_count = rows[0]?.table_count ?? 0;
    } catch (error: unknown) {
      await connection.end();
      throw new Error(`Unable to read tables in database "${this.getSettings().database}". ${getErrorMessage(error)}`);
    }

    if (table_count === 0) {
      await connection.end();
      throw new Error(`Database "${this.getSettings().database}" has no tables`);
    }

    const items: Array<{ key: string; value: string }> = [{ key: 'Tables', value: String(table_count) }];

    try {
      const [versionRows] = await connection.execute<Array<mysql.RowDataPacket>>(`SELECT VERSION() AS version`);
      const version = versionRows[0]?.version;
      if (version) {
        items.unshift({ key: 'Version', value: String(version) });
      }
    } catch {
      // Version info not available
    }

    await connection.end();
    return { items };
  }

  /**
   * The error of a connection: when the certificate of the server does not validate, the certificate it presents is kept
   * as pending, for a user to review and trust it, and the error tells how to
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    return (await this.tlsServerTrust.refuseIfNotTrusted(error)) ? toServerNotTrustedError(this.connector, error) : error;
  }

  private createPool(): mysql.Pool {
    const maxConnections = this.getMaxConnections();
    return mysql.createPool({
      ...this.createConnectionOptions(),
      connectionLimit: maxConnections,
      maxIdle: maxConnections,
      idleTimeout: this.getSettings().idleTimeout,
      // Keeps the idle connections from being dropped silently by the network
      enableKeepAlive: true
    });
  }
}

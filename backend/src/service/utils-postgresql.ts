import net from 'node:net';

import type { ClientConfig } from 'pg';
import * as pg from 'pg';

import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type { ILogger } from '../model/logger.model';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import type { ServerTrustConnector } from './server-trust.utils';
import { toServerNotTrustedError } from './server-trust.utils';
import { getErrorMessage } from './utils';
import { TlsServerTrust } from './utils-tls';

// Timeout of the queries run without their own (connection test, explore, discovery), in ms
const DEFAULT_REQUEST_TIMEOUT = 15_000;

// Classes of the errors the server gives when it can't run a statement for now: connection, transaction rolled back (deadlock...),
// resources (too many connections, disk full...), operator intervention (shutdown, cancelled...), system
const TRANSIENT_ERROR_CLASSES: ReadonlyArray<string> = ['08', '40', '53', '57', '58'];
// A lock not available, and a server in read-only mode (a standby after a failover)
const TRANSIENT_ERRORS: ReadonlyArray<string> = ['55P03', '25006'];

// A row updated twice by the same INSERT ... ON CONFLICT DO UPDATE (cardinality violation)
const REPEATED_KEY_ERROR = '21000';

/** The code (SQLSTATE) of an error of the server, null for the errors of the client: they have no severity */
const getServerErrorCode = (error: unknown): string | null =>
  error instanceof Error && 'severity' in error && 'code' in error ? String(error.code) : null;

/** Whether the server refuses a statement because several of its rows update the same one */
export const isRepeatedKeyPostgreSQLError = (error: unknown): boolean => getServerErrorCode(error) === REPEATED_KEY_ERROR;

/**
 * Whether running the same statement later may work: the connection was lost, the query timed out, or the server can't run it
 * for now. Not when the server refuses the statement or its values.
 */
export const isTransientPostgreSQLError = (error: unknown): boolean => {
  const code = getServerErrorCode(error);
  if (code === null) {
    return true;
  }
  return TRANSIENT_ERROR_CLASSES.includes(code.slice(0, 2)) || TRANSIENT_ERRORS.includes(code);
};

/** The settings of the connection to a PostgreSQL server, the same for the connectors reading and writing it */
export interface PostgreSQLConnectionSettings {
  host: string;
  port: number;
  sslMode: boolean;
  certificateValidation?: 'standard' | 'trusted';
  trustedCertificateId?: string | null;
  database: string;
  connectionTimeout: number;
  username: string | null;
  password: string | null;
  idleTimeout: number;
}

/**
 * The connection of a connector to a PostgreSQL server: its options, its pool of clients, the trust in the certificate of
 * the server, and its test. The settings and the logger are read at each use: the connector may change them.
 */
export class PostgreSQLConnection {
  // Connection pool shared by the queries while the connector runs, sized to getMaxConnections(). Its clients are
  // connected on demand. Null when the connector is not running: the queries of a test then connect their own client.
  private pool: pg.Pool | null = null;
  private poolEnabled = false;

  /** The validation of the certificate of the server, with TLS (`sslMode`) (see `TlsServerTrust`) */
  readonly tlsServerTrust: TlsServerTrust;

  private readonly getSettings: () => PostgreSQLConnectionSettings;
  private readonly getMaxConnections: () => number;
  private readonly connector: ServerTrustConnector;
  private readonly getLogger: () => ILogger;

  constructor(
    getSettings: () => PostgreSQLConnectionSettings,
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
      () => {
        const { certificateValidation, trustedCertificateId } = this.getSettings();
        return { certificateValidation: certificateValidation ?? 'standard', trustedCertificateId };
      },
      getFormIdentity,
      certificateService,
      () => {
        const { sslMode, host, port, connectionTimeout } = this.getSettings();
        if (!sslMode) {
          return null;
        }
        return {
          url: `postgresql://${net.isIPv6(host) ? `[${host}]` : host}:${port}`,
          defaultPort: 5432,
          proxy: null,
          timeoutMs: connectionTimeout,
          startTls: 'postgresql'
        };
      },
      (presented, status) => this.connector.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /** From now on, the queries share a pool of clients, connected on demand */
  open(): void {
    this.poolEnabled = true;
  }

  /** Closes the pool: the next queries connect their own client */
  async close(): Promise<void> {
    this.poolEnabled = false;
    const pool = this.pool;
    this.pool = null;
    if (pool) {
      await pool.end();
    }
  }

  createConnectionOptions(): ClientConfig {
    const settings = this.getSettings();
    return {
      host: settings.host,
      port: settings.port,
      user: settings.username || undefined,
      password: settings.password ? encryptionService.decryptText(settings.password) : undefined,
      database: settings.database,
      query_timeout: DEFAULT_REQUEST_TIMEOUT,
      connectionTimeoutMillis: settings.connectionTimeout,
      // without option, the standard validation of the certificate of the server
      ssl: settings.sslMode ? { ...this.tlsServerTrust.tls() } : false
    };
  }

  /**
   * Runs `fn` on a client of the pool of the running connector, or on a client of its own closed afterwards when the
   * connector is not running (e.g. testing an item).
   */
  async withClient<T>(fn: (client: pg.ClientBase) => Promise<T>): Promise<T> {
    if (!this.poolEnabled) {
      const client = this.createClient(this.createConnectionOptions());
      try {
        try {
          await client.connect();
        } catch (error: unknown) {
          throw await this.toConnectionError(error);
        }
        return await fn(client);
      } finally {
        await this.closeClient(client);
      }
    }
    this.pool ??= this.createPool();
    let client: pg.PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error: unknown) {
      throw await this.toConnectionError(error);
    }
    // The pool only handles the errors of its idle clients
    client.on('error', this.logConnectionError);
    let failure: Error | undefined;
    try {
      return await fn(client);
    } catch (error: unknown) {
      failure = error instanceof Error ? error : new Error(getErrorMessage(error));
      throw error;
    } finally {
      client.off('error', this.logConnectionError);
      // Released with an error, the client is closed rather than given to another query
      client.release(failure);
    }
  }

  /** Connects a client of its own, and reads the number of tables and the version of the server */
  async test(): Promise<OIBusConnectionTestResult> {
    const { username, database } = this.getSettings();
    const config = this.createConnectionOptions();

    let connection;
    try {
      connection = this.createClient(config);
      await connection.connect();
    } catch (error: unknown) {
      if (connection) {
        await this.closeClient(connection);
      }
      const connectionError = await this.toConnectionError(error);
      if (connectionError !== error) {
        throw connectionError;
      }

      // Dispatch is on the driver's raw .message (exact text / regex), not getErrorMessage(): pg
      // always throws plain Error instances here, so the two are equivalent, but the dispatch keys
      // below need the literal driver text, not a possibly-transformed one.
      if (/(timeout expired)|(^(connect ECONNREFUSED).*)/.test((error as Error).message)) {
        throw new Error(`Please check host and port. ${getErrorMessage(error)}`);
      }

      switch ((error as Error).message) {
        case `password authentication failed for user "${username}"`:
          throw new Error(`Please check username and password. ${getErrorMessage(error)}`);

        case `database "${database}" does not exist`:
          throw new Error(`Database "${database}" does not exist. ${getErrorMessage(error)}`);

        default:
          throw new Error(`Unexpected error. ${getErrorMessage(error)}`);
      }
    }

    let table_count;
    try {
      const { rows } = await connection.query(`
        SELECT COUNT(*) AS table_count
        FROM information_schema.tables
        WHERE table_type = 'BASE TABLE'
          AND table_schema = current_schema()
      `);
      table_count = rows[0]?.table_count ?? 0;
    } catch (error: unknown) {
      await this.closeClient(connection);
      throw new Error(`Unable to read tables in database "${database}". ${getErrorMessage(error)}`);
    }

    if (table_count === 0) {
      await this.closeClient(connection);
      throw new Error(`Database "${database}" has no tables`);
    }

    const items: Array<{ key: string; value: string }> = [{ key: 'Tables', value: String(table_count) }];

    try {
      const { rows: versionRows } = await connection.query(`SELECT version() AS version`);
      const version = versionRows[0]?.version;
      if (version) {
        items.unshift({ key: 'Version', value: String(version) });
      }
    } catch {
      // Version info not available
    }

    await this.closeClient(connection);
    return { items };
  }

  /**
   * The error of a connection: when the certificate of the server does not validate, the certificate it presents is kept
   * as pending, for a user to review and trust it, and the error tells how to
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    return (await this.tlsServerTrust.refuseIfNotTrusted(error)) ? toServerNotTrustedError(this.connector, error) : error;
  }

  private readonly logConnectionError = (error: Error): void => {
    this.getLogger().error(`PostgreSQL connection error: ${getErrorMessage(error)}`);
  };

  private createClient(config: ClientConfig): pg.Client {
    const client = new pg.Client(config);
    // The client emits an error when its connection is lost, with or without a pending query: without a listener, it would stop OIBus
    client.on('error', this.logConnectionError);
    return client;
  }

  /** Closes a client, whose connection may already be lost: a failure is logged, not to hide the result or the error of the query */
  private async closeClient(client: pg.Client): Promise<void> {
    try {
      await client.end();
    } catch (error: unknown) {
      this.getLogger().warn(`Error while closing the PostgreSQL connection: ${getErrorMessage(error)}`);
    }
  }

  private createPool(): pg.Pool {
    const pool = new pg.Pool({
      ...this.createConnectionOptions(),
      max: this.getMaxConnections(),
      idleTimeoutMillis: this.getSettings().idleTimeout
    });
    // Without a listener, the error of an idle client (e.g. the server restarting) would crash the process
    pool.on('error', error => this.getLogger().error(`PostgreSQL connection pool error: ${getErrorMessage(error)}`));
    return pool;
  }
}

import net from 'node:net';

import { DateTime } from 'luxon';
import mysql from 'mysql2/promise';

import type { OIBusContent, OIBusRecord } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthMySQLItemSettings, SouthMySQLSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type {
  SouthConnectorExploreEntry,
  SouthConnectorItemQueryResult,
  SouthConnectorItemTestingSettings
} from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import type { QueryTimeVariablesUsage } from '../../service/utils';
import {
  convertDateTimeToInstant,
  extractDiscoveryQuery,
  formatInstant,
  generateReplacementParameters,
  getErrorMessage,
  getSqlQueryTimeVariablesUsage,
  logQuery,
  workUnitLogCtx
} from '../../service/utils';
import { TLS_NOT_ACCEPTED_ERROR_CODE, TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthConfigurationDiscovery, SouthExplore, SouthHistoryQuery } from '../south-interface';
import { MYSQL_DIALECT } from '../sql-dialects';
import { discoverTables, extractCombine, extractNodeIds, toColumnExploreEntry, withTableSelect } from '../sql-table-discovery';
import { toMySQLSslOptions } from './mysql-tls';

// The codes of the errors of a server not reached: the host or the port to check
const UNREACHABLE_ERROR_CODES = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH'];
// Upper bound of maxParallelRun, as in the manifest.
const MAX_PARALLEL_RUN_CEILING = 8;

/**
 * Class SouthMySQL - Retrieve data from MySQL / MariaDB databases and send the resulting rows as
 * record-list content to the cache. Row values are passed through untouched — datetime parsing for
 * display is the responsibility of the north-side transformer (e.g. record-list-to-csv); the only
 * datetime handling done here is tracking the incremental cursor via `item.settings.trackingInstant`.
 */
export default class SouthMySQL
  extends SouthConnector<SouthMySQLSettings, SouthMySQLItemSettings>
  implements SouthHistoryQuery, SouthExplore, SouthConfigurationDiscovery
{
  // Connection pool shared by the queries while the connector runs, sized to getMaxParallelRun(). Its connections are
  // opened on demand. Null when the connector is not running: the queries of a test then open their own connection.
  private pool: mysql.Pool | null = null;
  private poolEnabled = false;

  private readonly certificateService: CertificateService;

  constructor(
    connector: SouthConnectorEntity<SouthMySQLSettings, SouthMySQLItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string,
    certificateService: CertificateService
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
    this.certificateService = certificateService;
    this.tlsServerTrust = new TlsServerTrust(
      () => ({
        certificateValidation: this.connector.settings.connectionSettings.certificateValidation ?? 'standard',
        trustedCertificateId: this.connector.settings.connectionSettings.trustedCertificateId
      }),
      () => this.formServerIdentity,
      this.certificateService,
      () => {
        const { sslMode, host, port, connectionTimeout } = this.connector.settings.connectionSettings;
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
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /** The validation of the certificate of the server, with TLS (`sslMode`) (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

  /** The identity the server presents, read before connecting: its errors tell what to check, as the connection's do */
  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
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

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  /**
   * The error of a connection: when the certificate of the server does not validate, the certificate it presents is kept
   * as pending, for a user to review and trust it, and the error tells how to
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    return (await this.tlsServerTrust.refuseIfNotTrusted(error)) ? toServerNotTrustedError(this, error) : error;
  }

  createConnectionOptions(): mysql.ConnectionOptions {
    const settings = this.connector.settings.connectionSettings;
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

  override async connect(): Promise<void> {
    this.poolEnabled = true;
    await super.connect();
  }

  override async disconnect(): Promise<void> {
    this.poolEnabled = false;
    const pool = this.pool;
    this.pool = null;
    if (pool) {
      await pool.end();
    }
    await super.disconnect();
  }

  /** Each work-unit queries on its own connection of the pool (see withConnection). */
  protected override getMaxParallelRun(): number {
    return Math.max(1, Math.min(this.connector.settings.maxParallelRun, MAX_PARALLEL_RUN_CEILING));
  }

  /**
   * Runs `fn` on a connection of the pool of the running connector, or on a connection of its own closed afterwards when
   * the connector is not running (e.g. testing an item).
   */
  private async withConnection<T>(fn: (connection: mysql.Connection) => Promise<T>): Promise<T> {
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
        await connection.end();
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

  private createPool(): mysql.Pool {
    const maxConnections = this.getMaxParallelRun();
    return mysql.createPool({
      ...this.createConnectionOptions(),
      connectionLimit: maxConnections,
      maxIdle: maxConnections,
      idleTimeout: this.connector.settings.connectionSettings.idleTimeout,
      // Keeps the idle connections from being dropped silently by the network
      enableKeepAlive: true
    });
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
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
            `User "${this.connector.settings.connectionSettings.username}" does not have access to database "${this.connector.settings.connectionSettings.database}". ${getErrorMessage(error)}`
          );

        case 'ER_BAD_DB_ERROR':
          throw new Error(`Database "${this.connector.settings.connectionSettings.database}" does not exist. ${getErrorMessage(error)}`);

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
      throw new Error(
        `Unable to read tables in database "${this.connector.settings.connectionSettings.database}". ${getErrorMessage(error)}`
      );
    }

    if (table_count === 0) {
      await connection.end();
      throw new Error(`Database "${this.connector.settings.connectionSettings.database}" has no tables`);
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

  override async testItem(
    item: SouthConnectorItemEntity<SouthMySQLItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const startTime = testingSettings.history!.startTime;
    const endTime = testingSettings.history!.endTime;
    const queryStart = DateTime.now().toMillis();
    const result = await this.queryData(item, startTime, endTime);
    const queryDuration = DateTime.now().toMillis() - queryStart;

    return {
      result: { type: 'record-list', content: result },
      // Connect + query happen together inside the query call above — splitting them would mean
      // refactoring a method the scheduled query path also uses, so connectionDuration stays 0 and
      // queryDuration covers the whole call.
      connectionDuration: 0,
      queryDuration
    };
  }

  protected override getHistoryQueryTimeVariablesUsage(lead: SouthConnectorItemEntity<SouthMySQLItemSettings>): QueryTimeVariablesUsage {
    return getSqlQueryTimeVariablesUsage(lead.settings.query);
  }

  /**
   * Get entries from the database between startTime and endTime (if used in the SQL query) and send
   * them to the cache as record-list content.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthMySQLItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const item = items[0];
    const logCtx = workUnitLogCtx(items);

    const startRequest = DateTime.now();
    const result = await this.queryData(item, startTime, endTime);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

    let updatedStartTime: Instant | null = null;
    if (result.length > 0) {
      this.logger.info(logCtx, `Found ${result.length} results in ${requestDuration} ms`);
      updatedStartTime = this.trackMaxInstant(item, result);
      await this.addContent({ type: 'record-list', content: result }, startRequest.toUTC().toISO(), items);
    } else {
      this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
    }

    return { trackedInstant: updatedStartTime, value: result.length > 0 ? result[result.length - 1] : null };
  }

  /**
   * Scan the rows for the configured tracking field and return the max Instant found, used as the
   * cursor for the next incremental query. Row values are otherwise left untouched.
   */
  private trackMaxInstant(item: SouthConnectorItemEntity<SouthMySQLItemSettings>, rows: Array<OIBusRecord>): Instant | null {
    if (!item.settings.trackingInstant?.trackInstant) return null;

    const fieldName = item.settings.trackingInstant.fieldName!;
    let updatedStartTime: Instant | null = null;
    for (const row of rows) {
      const rawValue = row[fieldName];
      if (rawValue === null || rawValue === undefined) continue;
      const instant = convertDateTimeToInstant(rawValue as string | number, item.settings.trackingInstant.dateTimeInput!);
      if (instant && (!updatedStartTime || instant > updatedStartTime)) {
        updatedStartTime = instant;
      }
    }
    return updatedStartTime;
  }

  /**
   * Apply the SQL query to the target MySQL / MariaDB database. Rows are returned as-is (no datetime
   * parsing/formatting) — only `@StartTime`/`@EndTime` query parameters are formatted, using the
   * tracking field's `dateTimeInput` config so they match the source column's native representation.
   */
  async queryData(
    item: SouthConnectorItemEntity<SouthMySQLItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<OIBusRecord>> {
    const dateTimeInput = item.settings.trackingInstant?.trackInstant ? item.settings.trackingInstant.dateTimeInput : null;
    const mysqlStartTime = dateTimeInput == null ? startTime : formatInstant(startTime, dateTimeInput);
    const mysqlEndTime = dateTimeInput == null ? endTime : formatInstant(endTime, dateTimeInput);
    logQuery(item.settings.query, mysqlStartTime, mysqlEndTime, this.logger, workUnitLogCtx([item]));

    const params = generateReplacementParameters(item.settings.query, mysqlStartTime, mysqlEndTime);
    return await this.withConnection(async connection => {
      const [data] = await connection.execute({
        sql: item.settings.query.replace(/@StartTime/g, '?').replace(/@EndTime/g, '?'),
        values: params,
        timeout: item.settings.requestTimeout
      });
      return data as Array<OIBusRecord>;
    });
  }

  /**
   * Interactive explore of the database the connector reads: its tables at the root, with their column count and an
   * approximate row count (the `TABLE_ROWS` statistic rather than a `COUNT(*)` per table, far too costly just to
   * browse), and the columns of a table under it, with their type, nullability, primary key membership and default.
   * @param parentId - a table name to list the columns of, or null to list the tables
   */
  async explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    return await this.withConnection(async connection =>
      withTableSelect(
        parentId,
        parentId === null ? await this.exploreTables(connection) : await this.exploreColumns(connection, parentId),
        MYSQL_DIALECT
      )
    );
  }

  private async exploreTables(connection: mysql.Connection): Promise<Array<SouthConnectorExploreEntry>> {
    const [tables] = await connection.execute(`
      SELECT
        t.TABLE_NAME AS tableName,
        t.TABLE_ROWS AS rowCount,
        (SELECT COUNT(*) FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME) AS columnCount
      FROM information_schema.TABLES t
      WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE'
      ORDER BY t.TABLE_NAME
    `);
    return (tables as Array<{ tableName: string; rowCount: number | string | null; columnCount: number | string }>).map(table => ({
      id: table.tableName,
      name: table.tableName,
      metadata: { columns: Number(table.columnCount), rows: Number(table.rowCount ?? 0) },
      hasChildren: Number(table.columnCount) > 0
    }));
  }

  private async exploreColumns(connection: mysql.Connection, tableName: string): Promise<Array<SouthConnectorExploreEntry>> {
    const [columns] = await connection.execute(
      `
      SELECT COLUMN_NAME AS name, DATA_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS columnDefault, COLUMN_KEY AS columnKey
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
      ORDER BY ORDINAL_POSITION
    `,
      [tableName]
    );
    return (columns as Array<{ name: string; type: string; nullable: string; columnDefault: string | null; columnKey: string }>).map(
      column =>
        toColumnExploreEntry(tableName, {
          name: column.name,
          type: column.type,
          nullable: column.nullable === 'YES',
          primaryKey: column.columnKey === 'PRI',
          defaultValue: column.columnDefault
        })
    );
  }

  /**
   * Retrieve step of a Configuration Workflow run: runs the workflow's own dedicated metadata query
   * (`discoveryScope.query`) as-is - no `@StartTime`/`@EndTime` substitution, since it's independent of
   * any item's own data query - and returns its rows directly as the discovered records. The tables and
   * columns checked in the Explore modal (`discoveryScope.nodeIds`) give one record per table instead, holding
   * the item that reads it (see `discoverTables()`).
   */
  async discover(scope: Record<string, unknown>): Promise<Array<OIBusRecord>> {
    const nodeIds = extractNodeIds(scope);
    if (nodeIds) {
      return discoverTables(parentId => this.explore(parentId), nodeIds, MYSQL_DIALECT, extractCombine(scope));
    }
    const query = extractDiscoveryQuery(scope);
    return await this.withConnection(async connection => {
      const [data] = await connection.execute(query);
      return data as Array<OIBusRecord>;
    });
  }
}

import net from 'node:net';
import path from 'node:path';

import { DateTime } from 'luxon';
import type { ConnectionAttributes } from 'oracledb';
import oracledb from 'oracledb';

import type { OIBusContent, OIBusRecord } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthOracleItemSettings, SouthOracleSettings } from '../../../shared/model/connector/south-settings.model';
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
import { SERVER_REVOKED_ERROR_CODE } from '../../service/utils-server-identity';
import { TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthConfigurationDiscovery, SouthExplore, SouthHistoryQuery } from '../south-interface';
import { ORACLE_DIALECT } from '../sql-dialects';
import { discoverTables, extractCombine, extractNodeIds, toColumnExploreEntry, withTableSelect } from '../sql-table-discovery';
import { withOracleTlsTrust } from './oracle-tls';

// The codes of the errors of a server not reached: the host or the port to check
const UNREACHABLE_ERROR_CODES = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH'];
// What to check when the TLS connection fails for another reason than the certificate of the server
const TCPS_PORT_HINT = 'Please check that the port is the TCPS port of the listener (2484 usually), or turn SSL off.';
// Upper bound of maxParallelRun, as in the manifest.
const MAX_PARALLEL_RUN_CEILING = 8;
// Seconds the connections still in use are left to finish when the pool closes
const POOL_DRAIN_TIME = 10;
// The timeout of reading the certificate of the server without connection timeout, in ms
const DEFAULT_CONNECTION_TIMEOUT = 15_000;

/**
 * Class SouthOracle - Retrieve data from Oracle databases and send the resulting rows as record-list
 * content to the cache. Row values are passed through untouched — datetime parsing for display is
 * the responsibility of the north-side transformer (e.g. record-list-to-csv); the only datetime
 * handling done here is tracking the incremental cursor via `item.settings.trackingInstant`.
 */
export default class SouthOracle
  extends SouthConnector<SouthOracleSettings, SouthOracleItemSettings>
  implements SouthHistoryQuery, SouthExplore, SouthConfigurationDiscovery
{
  // Connection pool shared by the queries while the connector runs, sized to getMaxParallelRun(). Created on the first
  // query, its connections opened on demand. Null when the connector is not running: the queries of a test then open
  // their own connection.
  private pool: Promise<oracledb.Pool> | null = null;
  private poolEnabled = false;
  // Whether the logs tell that the validation of the connector does not apply in thick mode
  private thickModeTlsWarned = false;

  private readonly certificateService: CertificateService;
  /** The validation of the certificate of the server, with TLS (`sslMode`) in thin mode (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

  constructor(
    connector: SouthConnectorEntity<SouthOracleSettings, SouthOracleItemSettings>,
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
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
    const { thickMode, oracleClient } = this.connector.settings.connectionSettings;
    if (thickMode && oracleClient) {
      try {
        if (!oracledb.oracleClientVersion) {
          oracledb.initOracleClient({ libDir: path.resolve(oracleClient) });
          this.logger.info(`Successfully loaded Oracle Thick mode from ${path.resolve(oracleClient)}`);
        }
      } catch (err) {
        this.logger.error(
          `FATAL: Failed to initialize Oracle Thick mode. Falling back to Thin mode. Error details: ${getErrorMessage(err)}`
        );
      }
    }
  }

  /** The identity the server presents, read before connecting: its errors tell what to check, as the connection's do */
  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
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

  /**
   * Runs `open`, which opens connections to the database (a connection, or a pool opening them later on): with TLS, they
   * validate the certificate of the server with the trust of the connector (see `withOracleTlsTrust`)
   */
  private async openWithTrust<T>(open: () => Promise<T>): Promise<T> {
    const settings = this.connector.settings.connectionSettings;
    if (!settings.sslMode) {
      return await open();
    }
    if (!oracledb.thin) {
      if (!this.thickModeTlsWarned) {
        this.thickModeTlsWarned = true;
        this.logger.warn(
          'In thick mode, the Oracle Client validates the certificate of the server with its own wallet: the server certificate validation of the connector does not apply'
        );
      }
      return await open();
    }
    return await withOracleTlsTrust(this.tlsServerTrust.tls(), settings.host, open);
  }

  /** `openWithTrust`, its errors being the errors of a connection (see `toConnectionError`) */
  private async open<T>(open: () => Promise<T>): Promise<T> {
    try {
      return await this.openWithTrust(open);
    } catch (error: unknown) {
      throw await this.toConnectionError(error);
    }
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
      try {
        // Leaves the connections still in use a few seconds to finish
        await (await pool).close(POOL_DRAIN_TIME);
      } catch {
        // The pool was never created: nothing to close
      }
    }
    await super.disconnect();
  }

  /** Each work-unit queries on its own connection of the pool (see withConnection). */
  protected override getMaxParallelRun(): number {
    return Math.max(1, Math.min(this.connector.settings.maxParallelRun, MAX_PARALLEL_RUN_CEILING));
  }

  /**
   * Runs `fn` on a connection of the pool of the running connector, created on first use, or on a connection of its own
   * closed afterwards when the connector is not running (e.g. testing an item).
   */
  private async withConnection<T>(fn: (connection: oracledb.Connection) => Promise<T>): Promise<T> {
    process.env.ORA_SDTZ = 'UTC';
    oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
    if (!this.poolEnabled) {
      const connection = await this.open(() => oracledb.getConnection(this.createConnectionAttributes()));
      try {
        return await fn(connection);
      } finally {
        await connection.close();
      }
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
    const connection = await this.open(() => pool.getConnection());
    // A pooled connection keeps the call timeout set by its previous query
    connection.callTimeout = 0;
    try {
      return await fn(connection);
    } finally {
      // Gives the connection back to the pool
      await connection.close();
    }
  }

  private createPool(): Promise<oracledb.Pool> {
    // the pool opens its connections later on in the context it is created in: with the trust of the connector
    return this.open(() =>
      oracledb.createPool({
        ...this.createConnectionAttributes(),
        poolMin: 0,
        poolMax: this.getMaxParallelRun(),
        poolIncrement: 1,
        // In seconds
        poolTimeout: Math.ceil(this.connector.settings.connectionSettings.idleTimeout / 1000)
      })
    );
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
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
            `Cannot connect to database "${this.connector.settings.connectionSettings.database}". Service is not registered. ${getErrorMessage(error)}`
          );

        default:
          throw new Error(`Unexpected error. ${getErrorMessage(error)}`);
      }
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
      throw new Error(
        `Unable to read tables in database "${this.connector.settings.connectionSettings.database}": ${getErrorMessage(error)}`
      );
    }

    await connection.close();

    if (table_count === 0) {
      throw new Error(`No tables in the "${this.connector.settings.connectionSettings.username}" schema`);
    }
    return { items: [] };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthOracleItemSettings>,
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

  protected override getHistoryQueryTimeVariablesUsage(lead: SouthConnectorItemEntity<SouthOracleItemSettings>): QueryTimeVariablesUsage {
    return getSqlQueryTimeVariablesUsage(lead.settings.query);
  }

  /**
   * Get entries from the database between startTime and endTime (if used in the SQL query) and send
   * them to the cache as record-list content.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthOracleItemSettings>>,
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
  private trackMaxInstant(item: SouthConnectorItemEntity<SouthOracleItemSettings>, rows: Array<OIBusRecord>): Instant | null {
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
   * Apply the SQL query to the target Oracle database. Rows are returned as-is (no datetime
   * parsing/formatting) — only `@StartTime`/`@EndTime` query parameters are formatted, using the
   * tracking field's `dateTimeInput` config so they match the source column's native representation.
   */
  async queryData(
    item: SouthConnectorItemEntity<SouthOracleItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<OIBusRecord>> {
    const dateTimeInput = item.settings.trackingInstant?.trackInstant ? item.settings.trackingInstant.dateTimeInput : null;
    const oracleStartTime = dateTimeInput ? formatInstant(startTime, dateTimeInput) : startTime;
    const oracleEndTime = dateTimeInput ? formatInstant(endTime, dateTimeInput) : endTime;
    logQuery(item.settings.query, oracleStartTime, oracleEndTime, this.logger, workUnitLogCtx([item]));

    const params = generateReplacementParameters(item.settings.query, oracleStartTime, oracleEndTime);
    const query = item.settings.query.replace(/@StartTime/g, ':date1').replace(/@EndTime/g, ':date2');
    return await this.withConnection(async connection => {
      connection.callTimeout = item.settings.requestTimeout;
      const result = await connection.execute(query, params);
      return (result.rows ?? []) as Array<OIBusRecord>;
    });
  }

  /** The connection to the database, as the connector settings describe it. */
  private createConnectionAttributes(): ConnectionAttributes {
    const settings = this.connector.settings.connectionSettings;
    // tcps: TLS from the start, validated with the trust of the connector in thin mode (see `open`), otherwise against the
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

  /**
   * Interactive explore of the schema of the connected user: its tables at the root, with their column count and an
   * approximate row count (the `NUM_ROWS` statistic rather than a `COUNT(*)` per table, far too costly just to
   * browse), and the columns of a table under it, with their type, nullability and primary key membership.
   * @param parentId - a table name to list the columns of, or null to list the tables
   */
  async explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    return await this.withConnection(async connection =>
      withTableSelect(
        parentId,
        parentId === null ? await this.exploreTables(connection) : await this.exploreColumns(connection, parentId),
        ORACLE_DIALECT
      )
    );
  }

  private async exploreTables(connection: oracledb.Connection): Promise<Array<SouthConnectorExploreEntry>> {
    const result = await connection.execute<{ tableName: string; rowCount: number; columnCount: number }>(
      `
      SELECT
        t.TABLE_NAME AS "tableName",
        NVL(t.NUM_ROWS, 0) AS "rowCount",
        (SELECT COUNT(*) FROM USER_TAB_COLUMNS c WHERE c.TABLE_NAME = t.TABLE_NAME) AS "columnCount"
      FROM USER_TABLES t
      ORDER BY t.TABLE_NAME
    `,
      [],
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return (result.rows ?? []).map(table => ({
      id: table.tableName,
      name: table.tableName,
      metadata: { columns: Number(table.columnCount), rows: Number(table.rowCount) },
      hasChildren: Number(table.columnCount) > 0
    }));
  }

  private async exploreColumns(connection: oracledb.Connection, tableName: string): Promise<Array<SouthConnectorExploreEntry>> {
    // DATA_DEFAULT is a LONG, which can't be read in a query like the other columns: the default value is left out
    const result = await connection.execute<{ name: string; type: string; nullable: string; primaryKey: number }>(
      `
      SELECT
        c.COLUMN_NAME AS "name",
        c.DATA_TYPE AS "type",
        c.NULLABLE AS "nullable",
        CASE WHEN EXISTS (
          SELECT 1 FROM USER_CONSTRAINTS uc
          INNER JOIN USER_CONS_COLUMNS ucc ON uc.CONSTRAINT_NAME = ucc.CONSTRAINT_NAME
          WHERE uc.CONSTRAINT_TYPE = 'P' AND ucc.TABLE_NAME = c.TABLE_NAME AND ucc.COLUMN_NAME = c.COLUMN_NAME
        ) THEN 1 ELSE 0 END AS "primaryKey"
      FROM USER_TAB_COLUMNS c
      WHERE c.TABLE_NAME = :tableName
      ORDER BY c.COLUMN_ID
    `,
      { tableName },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return (result.rows ?? []).map(column =>
      toColumnExploreEntry(tableName, {
        name: column.name,
        type: column.type,
        nullable: column.nullable === 'Y',
        primaryKey: column.primaryKey === 1,
        defaultValue: null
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
      return discoverTables(parentId => this.explore(parentId), nodeIds, ORACLE_DIALECT, extractCombine(scope));
    }
    const query = extractDiscoveryQuery(scope);
    return await this.withConnection(async connection => ((await connection.execute(query)).rows ?? []) as Array<OIBusRecord>);
  }
}

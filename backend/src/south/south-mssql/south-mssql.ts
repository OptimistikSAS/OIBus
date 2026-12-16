import net from 'node:net';
import tls from 'node:tls';

import { DateTime } from 'luxon';
import type { config, ConnectionPool } from 'mssql';
import mssql from 'mssql';

import type { OIBusContent, OIBusRecord } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthMSSQLItemSettings, SouthMSSQLSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type {
  SouthConnectorExploreEntry,
  SouthConnectorItemQueryResult,
  SouthConnectorItemTestingSettings
} from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import { OIBusTestingError } from '../../model/types';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import type { QueryTimeVariablesUsage } from '../../service/utils';
import {
  convertDateTimeToInstant,
  extractDiscoveryQuery,
  formatInstant,
  getErrorMessage,
  getSqlQueryTimeVariablesUsage,
  logQuery,
  workUnitLogCtx
} from '../../service/utils';
import type { TlsTrust } from '../../service/utils-tls';
import { TLS_NOT_ACCEPTED_ERROR_CODE, TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthConfigurationDiscovery, SouthExplore, SouthHistoryQuery } from '../south-interface';
import { MSSQL_DIALECT } from '../sql-dialects';
import { discoverTables, extractCombine, extractNodeIds, splitSchemaTable, withTableSelect } from '../sql-table-discovery';

// The codes of the errors of a server not reached: the host or the port to check
const UNREACHABLE_ERROR_CODES = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH'];
// Upper bound of maxParallelRun, as in the manifest.
const MAX_PARALLEL_RUN_CEILING = 8;
// Timeout of the queries run outside an item (connection test, explore, discovery), in ms
const DEFAULT_REQUEST_TIMEOUT = 15_000;

/**
 * Class SouthMSSQL - Retrieve data from MSSQL databases and send the resulting rows as record-list
 * content to the cache. Row values are passed through untouched — datetime parsing for display is
 * the responsibility of the north-side transformer (e.g. record-list-to-csv); the only datetime
 * handling done here is tracking the incremental cursor via `item.settings.trackingInstant`.
 */
export default class SouthMSSQL
  extends SouthConnector<SouthMSSQLSettings, SouthMSSQLItemSettings>
  implements SouthHistoryQuery, SouthExplore, SouthConfigurationDiscovery
{
  // Connection pool shared by the queries while the connector runs, sized to getMaxParallelRun(). Connected on the first
  // query rather than in connect(), so that an unreachable database fails the run (retried by the next one) instead of the
  // start. Null when the connector is not running: the queries of a test then open their own pool.
  private pool: Promise<ConnectionPool> | null = null;
  private poolEnabled = false;

  /** The validation of the certificate of the server, with encryption (see `TlsServerTrust`, and `createConnectionOptions`) */
  private readonly tlsServerTrust: TlsServerTrust;

  constructor(
    connector: SouthConnectorEntity<SouthMSSQLSettings, SouthMSSQLItemSettings>,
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
    this.tlsServerTrust = new TlsServerTrust(
      () => ({
        // `none` validates no certificate: its connections do not take these options
        certificateValidation: this.connector.settings.connectionSettings.certificateValidation === 'trusted' ? 'trusted' : 'standard',
        trustedCertificateId: this.connector.settings.connectionSettings.trustedCertificateId
      }),
      () => this.formServerIdentity,
      certificateService,
      () => {
        const { encryption, certificateValidation, host, port, connectionTimeout } = this.connector.settings.connectionSettings;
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
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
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
      if (code === TLS_NOT_ACCEPTED_ERROR_CODE) {
        throw new Error(
          `The server does not accept encrypted connections: configure encryption on the server, or turn encryption off. ${getErrorMessage(error)}`,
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

  /**
   * The options of the connections. With encryption, the certificate of the server is validated as `certificateValidation`
   * tells: `standard` or `trusted` (see `TlsServerTrust`), or `none`, accepting any certificate (as the former "Trust server
   * certificate"). tedious only gives the options of a secure context to Node.js (no `checkServerIdentity`, needed to
   * trust a certificate whatever its host name and to refuse the ones revoked in the store): it accepts the certificate,
   * checked as soon as the TLS handshake is done, before the login is sent (see `checkServerCertificate`).
   */
  createConnectionOptions(): config {
    const settings = this.connector.settings.connectionSettings;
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
            this.logger.error(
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
        await (await pool).close();
      } catch {
        // The pool never connected: nothing to close
      }
    }
    await super.disconnect();
  }

  /** Each work-unit queries on its own connection of the pool (see withPool). */
  protected override getMaxParallelRun(): number {
    return Math.max(1, Math.min(this.connector.settings.maxParallelRun, MAX_PARALLEL_RUN_CEILING));
  }

  /**
   * Runs `fn` on the pool of the running connector, connected on first use, or on a pool of its own closed afterwards when
   * the connector is not running (e.g. testing an item).
   */
  private async withPool<T>(fn: (pool: ConnectionPool) => Promise<T>): Promise<T> {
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

  private connectPool(): Promise<ConnectionPool> {
    const pool = new mssql.ConnectionPool({
      ...this.createConnectionOptions(),
      pool: { min: 0, max: this.getMaxParallelRun(), idleTimeoutMillis: this.connector.settings.connectionSettings.idleTimeout }
    });
    // Without a listener, a connection error raised outside a query would crash the process
    pool.on('error', (error: unknown) => this.logger.error(`MSSQL connection pool error: ${getErrorMessage(error)}`));
    return pool.connect();
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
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
      throw new OIBusTestingError(
        `Unable to read tables in database "${this.connector.settings.connectionSettings.database}". ${getErrorMessage(error)}`
      );
    }

    if (table_count === 0) {
      await pool.close();
      throw new OIBusTestingError(`Database "${this.connector.settings.connectionSettings.database}" has no tables`);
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

  override async testItem(
    item: SouthConnectorItemEntity<SouthMSSQLItemSettings>,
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

  protected override getHistoryQueryTimeVariablesUsage(lead: SouthConnectorItemEntity<SouthMSSQLItemSettings>): QueryTimeVariablesUsage {
    return getSqlQueryTimeVariablesUsage(lead.settings.query);
  }

  /**
   * Get entries from the database between startTime and endTime (if used in the SQL query) and send
   * them to the cache as record-list content.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: OIBusRecord | null }> {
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
  private trackMaxInstant(item: SouthConnectorItemEntity<SouthMSSQLItemSettings>, rows: Array<OIBusRecord>): Instant | null {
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
   * Apply the SQL query to the target MSSQL database. Rows are returned as-is (no datetime
   * parsing/formatting) — only `@StartTime`/`@EndTime` query parameters are formatted, using the
   * tracking field's `dateTimeInput` config so they match the source column's native representation.
   */
  async queryData(
    item: SouthConnectorItemEntity<SouthMSSQLItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<OIBusRecord>> {
    const dateTimeInput = item.settings.trackingInstant?.trackInstant ? item.settings.trackingInstant.dateTimeInput : null;
    const mssqlStartTime = dateTimeInput == null ? startTime : formatInstant(startTime, dateTimeInput);
    const mssqlEndTime = dateTimeInput == null ? endTime : formatInstant(endTime, dateTimeInput);
    logQuery(item.settings.query, mssqlStartTime, mssqlEndTime, this.logger, workUnitLogCtx([item]));

    return await this.withPool(async pool => {
      const request = pool.request({ requestTimeout: item.settings.requestTimeout });
      if (item.settings.query.indexOf('@StartTime') !== -1) {
        request.input('StartTime', mssqlStartTime);
      }
      if (item.settings.query.indexOf('@EndTime') !== -1) {
        request.input('EndTime', mssqlEndTime);
      }
      const result = await request.query(item.settings.query);
      const [first] = result.recordsets as Array<unknown>;
      return first as Array<OIBusRecord>;
    });
  }

  /**
   * Browse the database for the interactive explore feature: the root level lists every table, each
   * schema-qualified as "schema.table" since MSSQL supports multiple schemas per database, with its
   * column count and an approximate row count read from `sys.partitions` metadata rather than a
   * `SELECT COUNT(*)` per table - a full table scan would be far too costly to run just for browsing.
   * Expanding a table lists its columns with their declared type, nullability, primary-key membership
   * and default value.
   * @param parentId - a "schema.table" id to list columns for, or null to list every table in the database
   */
  async explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    return await this.withPool(async pool =>
      withTableSelect(
        parentId,
        parentId === null ? await this.exploreTables(pool) : await this.exploreColumns(pool, parentId),
        MSSQL_DIALECT
      )
    );
  }

  /** Root level of `explore()`: every table in the database, schema-qualified. */
  private async exploreTables(pool: ConnectionPool): Promise<Array<SouthConnectorExploreEntry>> {
    const {
      recordsets: [tables]
    } = await pool.request().query<Array<{ tableSchema: string; tableName: string; columnCount: number; rowCount: number }>>(`
      SELECT
        s.name AS tableSchema,
        t.name AS tableName,
        (SELECT COUNT(*) FROM sys.columns c WHERE c.object_id = t.object_id) AS columnCount,
        ISNULL((SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)), 0) AS rowCount
      FROM sys.tables t
      INNER JOIN sys.schemas s ON t.schema_id = s.schema_id
      ORDER BY s.name, t.name
    `);

    return tables.map(table => ({
      id: `${table.tableSchema}.${table.tableName}`,
      name: `${table.tableSchema}.${table.tableName}`,
      metadata: { columns: table.columnCount, rows: table.rowCount },
      hasChildren: table.columnCount > 0
    }));
  }

  /** One level down from `explore()`'s root: every column of the "schema.table" being expanded, with
   *  its primary-key membership resolved via a single join rather than a second round-trip. */
  private async exploreColumns(pool: ConnectionPool, parentId: string): Promise<Array<SouthConnectorExploreEntry>> {
    const { schema, table } = splitSchemaTable(parentId);

    const request = pool.request();
    request.input('tableSchema', schema);
    request.input('tableName', table);
    const {
      recordsets: [columns]
    } = await request.query<Array<{ name: string; type: string; nullable: string; columnDefault: string | null; isPrimaryKey: number }>>(`
      SELECT
        c.COLUMN_NAME AS name,
        c.DATA_TYPE AS type,
        c.IS_NULLABLE AS nullable,
        c.COLUMN_DEFAULT AS columnDefault,
        CASE WHEN pk.COLUMN_NAME IS NOT NULL THEN 1 ELSE 0 END AS isPrimaryKey
      FROM INFORMATION_SCHEMA.COLUMNS c
      LEFT JOIN (
        SELECT ku.TABLE_SCHEMA, ku.TABLE_NAME, ku.COLUMN_NAME
        FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
        INNER JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE ku
          ON tc.CONSTRAINT_NAME = ku.CONSTRAINT_NAME AND tc.CONSTRAINT_SCHEMA = ku.CONSTRAINT_SCHEMA
        WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
      ) pk ON pk.TABLE_SCHEMA = c.TABLE_SCHEMA AND pk.TABLE_NAME = c.TABLE_NAME AND pk.COLUMN_NAME = c.COLUMN_NAME
      WHERE c.TABLE_SCHEMA = @tableSchema AND c.TABLE_NAME = @tableName
      ORDER BY c.ORDINAL_POSITION
    `);

    return columns.map(column => {
      const metadata: Record<string, string | number> = { type: column.type, nullable: column.nullable === 'YES' ? 'yes' : 'no' };
      if (column.isPrimaryKey) {
        metadata.primaryKey = 'yes';
      }
      if (column.columnDefault !== null) {
        metadata.default = column.columnDefault;
      }
      return {
        id: `${parentId}.${column.name}`,
        name: column.name,
        metadata,
        hasChildren: false
      };
    });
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
      return discoverTables(parentId => this.explore(parentId), nodeIds, MSSQL_DIALECT, extractCombine(scope));
    }
    const query = extractDiscoveryQuery(scope);
    return await this.withPool(async pool => {
      const result = await pool.request().query(query);
      const [first] = result.recordsets as Array<unknown>;
      return (first ?? []) as Array<OIBusRecord>;
    });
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

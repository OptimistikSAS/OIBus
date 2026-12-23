import { DateTime } from 'luxon';
import type { ConnectionPool } from 'mssql';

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
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import type { QueryTimeVariablesUsage } from '../../service/utils';
import {
  convertDateTimeToInstant,
  extractDiscoveryQuery,
  formatInstant,
  getSqlQueryTimeVariablesUsage,
  logQuery,
  workUnitLogCtx
} from '../../service/utils';
import { MSSQLConnection } from '../../service/utils-mssql';
import { splitSchemaTable } from '../../service/utils-sql';
import SouthConnector from '../south-connector';
import type { SouthConfigurationDiscovery, SouthExplore, SouthHistoryQuery } from '../south-interface';
import { MSSQL_DIALECT } from '../sql-dialects';
import { discoverTables, extractCombine, extractNodeIds, withTableSelect } from '../sql-table-discovery';

// Upper bound of maxParallelRun, as in the manifest.
const MAX_PARALLEL_RUN_CEILING = 8;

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
  private readonly connection: MSSQLConnection;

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
    this.connection = new MSSQLConnection(
      () => this.connector.settings.connectionSettings,
      () => this.getMaxParallelRun(),
      () => this.formServerIdentity,
      certificateService,
      this,
      () => this.logger
    );
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.connection.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.connection.tlsServerTrust.status(presented);
  }

  override async connect(): Promise<void> {
    this.connection.open();
    await super.connect();
  }

  override async disconnect(): Promise<void> {
    await this.connection.close();
    await super.disconnect();
  }

  /** Each work-unit queries on its own connection of the pool (see `MSSQLConnection.withPool`). */
  protected override getMaxParallelRun(): number {
    return Math.max(1, Math.min(this.connector.settings.maxParallelRun, MAX_PARALLEL_RUN_CEILING));
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    return await this.connection.test();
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

    return await this.connection.withPool(async pool => {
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
    return await this.connection.withPool(async pool =>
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
    return await this.connection.withPool(async pool => {
      const result = await pool.request().query(query);
      const [first] = result.recordsets as Array<unknown>;
      return (first ?? []) as Array<OIBusRecord>;
    });
  }
}

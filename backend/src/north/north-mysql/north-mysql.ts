import type { Readable } from 'node:stream';

import type mysql from 'mysql2/promise';

import type { NorthMySQLSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { getErrorMessage, streamToString } from '../../service/utils';
import { isTransientMySQLError, MySQLConnection } from '../../service/utils-mysql';
import type { OIBusSQLWrite } from '../../transformers/connector-types.model';
import NorthConnector from '../north-connector';
import { buildSQLStatements, parseSQLWrites } from '../sql-writer';
import { MYSQL_WRITE_DIALECT, OTHER_ROW_ERROR, quoteMySQLTable } from './mysql-write-dialect';

/**
 * Class NorthMySQL - Write rows in the tables of a MySQL or MariaDB database
 */
export default class NorthMySQL extends NorthConnector<NorthMySQLSettings> {
  private readonly connection: MySQLConnection;

  constructor(configuration: NorthConnectorEntity<NorthMySQLSettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(configuration, cacheService);
    this.connection = new MySQLConnection(
      () => this.connector.settings.connectionSettings,
      // The contents are sent one at a time
      () => 1,
      () => this.formServerIdentity,
      certificateService,
      this
    );
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.connection.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.connection.tlsServerTrust.status(presented);
  }

  supportedTypes(): Array<string> {
    return ['sql'];
  }

  override async connect(): Promise<void> {
    this.connection.open();
    await super.connect();
  }

  override async disconnect(): Promise<void> {
    await this.connection.close();
    await super.disconnect();
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    return await this.connection.test();
  }

  /**
   * Write the rows of the content in one transaction, all of them or none. As long as the server can't be reached, or
   * can't write for now, the content is kept and sent again; rows it refuses are retried as many times as configured.
   */
  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    const writes = parseSQLWrites(await streamToString(contentStream));
    const { statements, skippedRows } = buildSQLStatements(writes, MYSQL_WRITE_DIALECT);
    if (skippedRows > 0) {
      this.logger.warn(`${skippedRows} row(s) to update have an empty key column: they are not written`);
    }
    if (statements.length === 0) {
      return;
    }

    const { requestTimeout } = this.connector.settings;
    let connected = false;
    try {
      await this.connection.withTransaction(requestTimeout, async connection => {
        connected = true;
        await this.checkKeys(connection, writes);
        for (const { text, values } of statements) {
          await connection.execute({ sql: text, values, timeout: requestTimeout });
          // The connection keeps every statement it prepares: there is one for each number of rows
          connection.unprepare(text);
        }
      });
    } catch (error: unknown) {
      if (error instanceof OIBusError) {
        throw error;
      }
      if ((error as { errno?: unknown }).errno === OTHER_ROW_ERROR) {
        throw new OIBusError('A row to update has the same value as another row in another unique index of the table', false);
      }
      throw new OIBusError(getErrorMessage(error), !connected || isTransientMySQLError(error));
    }
  }

  /**
   * Check that the key columns are the ones of a unique index of their table. MySQL does not take the key columns: it updates the
   * row having the same value in any unique index, and would add the same rows again at each write without the right one.
   */
  private async checkKeys(connection: mysql.Connection, writes: Array<OIBusSQLWrite>): Promise<void> {
    const upserts = new Map(
      writes
        .filter(({ mode }) => mode === 'upsert')
        .map(({ table, keyColumns }) => [JSON.stringify([table, keyColumns]), { table, keyColumns }])
    );
    for (const { table, keyColumns } of upserts.values()) {
      const [rows] = await connection.query<Array<mysql.RowDataPacket>>({
        sql: `SHOW INDEX FROM ${quoteMySQLTable(table)}`,
        timeout: this.connector.settings.requestTimeout
      });
      const uniqueIndexes = new Map<string, Array<string | null>>();
      for (const { Key_name: name, Non_unique: nonUnique, Column_name: column, Sub_part: prefixLength } of rows) {
        if (!Number(nonUnique)) {
          // Not the values of the column but the ones of an expression, or their first characters: never the key
          const isColumn = typeof column === 'string' && prefixLength === null;
          uniqueIndexes.set(name, [...(uniqueIndexes.get(name) ?? []), isColumn ? column.toLowerCase() : null]);
        }
      }
      // The names of columns are case-insensitive
      const key = keyColumns.map(column => column.toLowerCase());
      const isUnique = [...uniqueIndexes.values()].some(
        columns => columns.length === key.length && columns.every(column => column !== null && key.includes(column))
      );
      if (!isUnique) {
        throw new OIBusError(
          `Rows can't be updated in table "${table}": its key (${keyColumns.join(', ')}) must be its primary key or have a unique index`,
          false
        );
      }
    }
  }
}

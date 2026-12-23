import type { Readable } from 'node:stream';

import oracledb from 'oracledb';

import type { NorthOracleSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { getErrorMessage, streamToString } from '../../service/utils';
import { isTransientOracleError, OracleConnection } from '../../service/utils-oracle';
import { splitSchemaTable } from '../../service/utils-sql';
import NorthConnector from '../north-connector';
import type { SQLStatement } from '../sql-writer';
import { buildSQLStatements, parseSQLWrites } from '../sql-writer';
import { ORACLE_WRITE_DIALECT } from './oracle-write-dialect';

/**
 * How Oracle reads the texts written in a date or numeric column, whatever the language and territory of the database: a DATE has
 * no fraction of a second. OIBus is documented to write them this way.
 */
const SESSION_STATEMENTS = [
  `ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF' ` +
    `NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FFTZH:TZM' NLS_NUMERIC_CHARACTERS = '.,'`,
  `ALTER SESSION SET TIME_ZONE = '+00:00'`
];

/**
 * The columns of a table whose texts are in the national character set, when the database can't store every character in the other
 * ones: a text sent as the others would lose, on its way, the characters the database does not have. The driver only sends
 * national texts in AL16UTF16, the default.
 */
const NATIONAL_COLUMNS_QUERY = `
  SELECT COLUMN_NAME
  FROM ALL_TAB_COLUMNS
  WHERE OWNER = NVL(:p1, SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')) AND TABLE_NAME = :p2
    AND DATA_TYPE IN ('NCHAR', 'NVARCHAR2', 'NCLOB')
    AND EXISTS (SELECT 1 FROM NLS_DATABASE_PARAMETERS WHERE PARAMETER = 'NLS_CHARACTERSET' AND VALUE NOT IN ('AL32UTF8', 'UTF8'))
    AND EXISTS (SELECT 1 FROM NLS_DATABASE_PARAMETERS WHERE PARAMETER = 'NLS_NCHAR_CHARACTERSET' AND VALUE = 'AL16UTF16')`;
// The driver announces 4 bytes for each one of a national text, and PL/SQL takes 32767 of them: a longer text goes as an NCLOB
const MAX_NATIONAL_TEXT_LENGTH = 8_191;

/**
 * Class NorthOracle - Write rows in the tables of an Oracle database
 */
export default class NorthOracle extends NorthConnector<NorthOracleSettings> {
  private readonly connection: OracleConnection;

  constructor(
    configuration: NorthConnectorEntity<NorthOracleSettings>,
    cacheService: CacheService,
    certificateService: CertificateService
  ) {
    super(configuration, cacheService);
    this.connection = new OracleConnection(
      () => this.connector.settings.connectionSettings,
      // The contents are sent one at a time
      () => 1,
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
    // The user may write in the tables of another schema only
    return await this.connection.test(false);
  }

  /**
   * Write the rows of the content in one transaction, all of them or none. As long as the server can't be reached, or
   * can't write for now, the content is kept and sent again; rows it refuses are retried as many times as configured.
   */
  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    // Oracle has no empty text, it is NULL: a key can't be one
    const writes = parseSQLWrites(await streamToString(contentStream)).map(write => ({
      ...write,
      rows: write.rows.map(row => row.map(value => (value === '' ? null : value)))
    }));
    const { statements, skippedRows } = buildSQLStatements(writes, ORACLE_WRITE_DIALECT);
    if (skippedRows > 0) {
      this.logger.warn(`${skippedRows} row(s) to update have an empty key column: they are not written`);
    }
    if (statements.length === 0) {
      return;
    }

    let connected = false;
    try {
      await this.connection.withTransaction(this.connector.settings.requestTimeout, async connection => {
        connected = true;
        for (const text of SESSION_STATEMENTS) {
          await connection.execute(text);
        }
        const nationalColumns = new Map<string, ReadonlySet<string>>();
        for (const statement of statements) {
          const { table, values } = statement;
          // The other texts are the same in every character set
          if (!nationalColumns.has(table) && values.some(value => typeof value === 'string' && Buffer.byteLength(value) > value.length)) {
            nationalColumns.set(table, await this.getNationalColumns(connection, table));
          }
          await this.writeRows(connection, statement, nationalColumns.get(table));
        }
      });
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(error), !connected || isTransientOracleError(error));
    }
  }

  private async getNationalColumns(connection: oracledb.Connection, name: string): Promise<ReadonlySet<string>> {
    const { schema, table } = splitSchemaTable(name);
    const { rows } = await connection.execute<{ COLUMN_NAME: string }>(NATIONAL_COLUMNS_QUERY, [schema || null, table], {
      outFormat: oracledb.OUT_FORMAT_OBJECT
    });
    return new Set(rows?.map(({ COLUMN_NAME }) => COLUMN_NAME));
  }

  /** Run the statement for each of its rows, in one request: `:pn` is the nth value of the row, sent as a text */
  private async writeRows(
    connection: oracledb.Connection,
    { text, columns, values }: SQLStatement,
    nationalColumns: ReadonlySet<string> = new Set()
  ): Promise<void> {
    const sizes = columns.map(() => 1);
    values.forEach((value, index) => {
      const column = index % columns.length;
      sizes[column] = Math.max(sizes[column], Buffer.byteLength(String(value ?? '')));
    });
    const toBindDefinition = (column: string, maxSize: number): oracledb.BindDefinition => {
      if (!nationalColumns.has(column)) {
        return { type: oracledb.STRING, maxSize };
      }
      return maxSize > MAX_NATIONAL_TEXT_LENGTH ? { type: oracledb.DB_TYPE_NCLOB } : { type: oracledb.DB_TYPE_NVARCHAR, maxSize };
    };
    const rows = Array.from({ length: values.length / columns.length }, (_, row) =>
      Object.fromEntries(columns.map((_column, index) => [`p${index + 1}`, values[row * columns.length + index]]))
    );
    await connection.executeMany(text, rows, {
      bindDefs: Object.fromEntries(columns.map((column, index) => [`p${index + 1}`, toBindDefinition(column, sizes[index])]))
    });
  }
}

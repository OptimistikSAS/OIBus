import type { Readable } from 'node:stream';

import mssql from 'mssql';

import type { NorthMSSQLSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { getErrorMessage, streamToString } from '../../service/utils';
import { isTransientMSSQLError, MSSQLConnection } from '../../service/utils-mssql';
import NorthConnector from '../north-connector';
import { buildSQLStatements, parseSQLWrites } from '../sql-writer';
import { MSSQL_WRITE_DIALECT } from './mssql-write-dialect';

// The longest text of a parameter which is not sent as a large value
const MAX_NVARCHAR_LENGTH = 4_000;

/**
 * Class NorthMSSQL - Write rows in the tables of a Microsoft SQL Server database
 */
export default class NorthMSSQL extends NorthConnector<NorthMSSQLSettings> {
  private readonly connection: MSSQLConnection;

  constructor(configuration: NorthConnectorEntity<NorthMSSQLSettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(configuration, cacheService);
    this.connection = new MSSQLConnection(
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
    return await this.connection.test();
  }

  /**
   * Write the rows of the content in one transaction, all of them or none. As long as the server can't be reached, or
   * can't write for now, the content is kept and sent again; rows it refuses are retried as many times as configured.
   */
  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    const { statements, skippedRows } = buildSQLStatements(parseSQLWrites(await streamToString(contentStream)), MSSQL_WRITE_DIALECT);
    if (skippedRows > 0) {
      this.logger.warn(`${skippedRows} row(s) to update have an empty key column: they are not written`);
    }
    if (statements.length === 0) {
      return;
    }

    try {
      await this.connection.withTransaction(this.connector.settings.requestTimeout, async transaction => {
        for (const { text, values } of statements) {
          const request = transaction.request();
          values.forEach((value, index) => {
            // The same type whatever the length of the values: SQL Server then reuses the plan of the statement
            const type = String(value).length > MAX_NVARCHAR_LENGTH ? mssql.NVarChar(mssql.MAX) : mssql.NVarChar(MAX_NVARCHAR_LENGTH);
            request.input(`p${index + 1}`, type, value);
          });
          await request.query(text);
        }
      });
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(error), isTransientMSSQLError(error));
    }
  }
}

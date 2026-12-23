import type { Readable } from 'node:stream';

import type { NorthPostgreSQLSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { getErrorMessage, streamToString } from '../../service/utils';
import { isRepeatedKeyPostgreSQLError, isTransientPostgreSQLError, PostgreSQLConnection } from '../../service/utils-postgresql';
import NorthConnector from '../north-connector';
import type { SQLStatement } from '../sql-writer';
import { buildSQLStatements, parseSQLWrites } from '../sql-writer';
import { POSTGRESQL_WRITE_DIALECT } from './postgresql-write-dialect';

/**
 * Class NorthPostgreSQL - Write rows in the tables of a PostgreSQL database
 */
export default class NorthPostgreSQL extends NorthConnector<NorthPostgreSQLSettings> {
  private readonly connection: PostgreSQLConnection;

  constructor(
    configuration: NorthConnectorEntity<NorthPostgreSQLSettings>,
    cacheService: CacheService,
    certificateService: CertificateService
  ) {
    super(configuration, cacheService);
    this.connection = new PostgreSQLConnection(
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
    return await this.connection.tlsServerTrust.retrieveServerIdentity();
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
    const { statements, skippedRows } = buildSQLStatements(writes, POSTGRESQL_WRITE_DIALECT);
    if (skippedRows > 0) {
      this.logger.warn(`${skippedRows} row(s) to update have an empty key column: they are not written`);
    }
    if (statements.length === 0) {
      return;
    }

    const { requestTimeout } = this.connector.settings;
    let connected = false;
    try {
      await this.connection.withClient(async client => {
        connected = true;
        const run = (text: string, values: Array<unknown> = []) => client.query({ text, values, query_timeout: requestTimeout });
        // No rollback when a statement fails: the connection is then closed, which cancels the transaction
        const runTransaction = async (transaction: Array<SQLStatement>) => {
          await run('BEGIN');
          // Until the end of the transaction. A statement given up by the client only would still wait on the server (for a lock...),
          // each retry adding one more connection
          await run("SELECT set_config('statement_timeout', $1, true)", [String(Math.ceil(requestTimeout))]);
          for (const { text, values } of transaction) {
            await run(text, values);
          }
          await run('COMMIT');
        };
        try {
          await runTransaction(statements);
        } catch (error: unknown) {
          if (!isRepeatedKeyPostgreSQLError(error)) {
            throw error;
          }
          // Keys written differently are the same for the server: updated one after the other, the last row is the one kept
          await run('ROLLBACK');
          await runTransaction(buildSQLStatements(writes, POSTGRESQL_WRITE_DIALECT, 1).statements);
        }
      });
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(error), !connected || isTransientPostgreSQLError(error));
    }
  }
}

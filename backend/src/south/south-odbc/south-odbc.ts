import { DateTime } from 'luxon';

import type { OIBusContent, OIBusRecord } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthODBCItemSettings, SouthODBCSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { encryptionService } from '../../service/encryption.service';
import type { QueryTimeVariablesUsage } from '../../service/utils';
import {
  convertDateTimeToInstant,
  formatInstant,
  getErrorMessage,
  getSqlQueryTimeVariablesUsage,
  logQuery,
  workUnitLogCtx
} from '../../service/utils';
import SouthConnector from '../south-connector';
import type { SouthHistoryQuery } from '../south-interface';
import { type IOdbc, type IOdbcConnection, loadOdbc } from './odbc-loader';

// Upper bound of maxParallelRun, as in the manifest.
const MAX_PARALLEL_RUN_CEILING = 8;
// The driver opens and closes the connections of all the ODBC connectors one at a time: on top of its own timeout, a call may
// have to wait for the ones of the other connectors
const DRIVER_CALL_MARGIN = 60_000;
// There is no setting for the duration of the queries
const DRIVER_QUERY_TIMEOUT = 3_600_000;

class OdbcTimeoutError extends Error {}

/**
 * Class SouthODBC - Retrieve data from SQL databases with ODBC driver and send them to the cache as record-list content.
 */
export default class SouthODBC extends SouthConnector<SouthODBCSettings, SouthODBCItemSettings> implements SouthHistoryQuery {
  /** Calls to the driver given up after their timeout, and still not answered */
  private unansweredDriverCalls = 0;

  constructor(
    connector: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
  }

  /**
   * Each query opens its own ODBC connection (see queryOdbcData): work-units can query in parallel.
   */
  protected override getMaxParallelRun(): number {
    return Math.max(1, Math.min(this.connector.settings.maxParallelRun, MAX_PARALLEL_RUN_CEILING));
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    await this.testOdbcConnection();
    return { items: [] };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthODBCItemSettings>,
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

  async testOdbcConnection(): Promise<void> {
    const odbc = loadOdbc();
    let connection: IOdbcConnection;
    try {
      connection = await this.openConnection(odbc);
    } catch (error: unknown) {
      if (error instanceof OdbcTimeoutError) {
        throw error;
      }
      // The driver's own message is in its first ODBC error: the one of the error itself is generic
      const { odbcErrors } = error as { odbcErrors?: Array<{ message: string; code: number; state: string }> };
      const driverError = odbcErrors?.[0];
      if (!driverError) {
        throw new Error(`Unable to connect to database. ${getErrorMessage(error)}`);
      }

      if (driverError.state === 'IM002') {
        throw new Error(`Driver not found. Check connection string and driver. ${driverError.message}`);
      }

      const { errorCode, ERROR_CODES } = this.parseErrorCodes(this.connector.settings.connectionString, driverError);

      switch (errorCode) {
        case ERROR_CODES.HOST:
        case ERROR_CODES.PORT:
          throw new Error(`Please check host and port. ${driverError.message}`);

        case ERROR_CODES.CREDENTIALS:
          throw new Error(`Please check username and password. ${driverError.message}`);

        case ERROR_CODES.DB_ACCESS:
          throw new Error(`User does not have access to database. ${driverError.message}`);

        default:
          throw new Error(`Unable to connect to database. ${driverError.message}`);
      }
    }
    await this.closeConnection(connection);
  }

  protected override getHistoryQueryTimeVariablesUsage(lead: SouthConnectorItemEntity<SouthODBCItemSettings>): QueryTimeVariablesUsage {
    return getSqlQueryTimeVariablesUsage(lead.settings.query);
  }

  /**
   * Get entries from the database between startTime and endTime (if used in the SQL query) and send
   * them to the cache as record-list content.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthODBCItemSettings>>,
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
  private trackMaxInstant(item: SouthConnectorItemEntity<SouthODBCItemSettings>, rows: Array<OIBusRecord>): Instant | null {
    if (!item.settings.trackingInstant?.trackInstant) return null;

    const fieldName = item.settings.trackingInstant.fieldName!;
    const dateTimeInput = item.settings.trackingInstant.dateTimeInput!;
    let updatedStartTime: Instant | null = null;
    for (const row of rows) {
      const rawValue = row[fieldName];
      if (rawValue === null || rawValue === undefined) continue;
      const instant = convertDateTimeToInstant(rawValue as string | number, dateTimeInput);
      if (instant && (!updatedStartTime || instant > updatedStartTime)) {
        updatedStartTime = instant;
      }
    }
    return updatedStartTime;
  }

  /**
   * Apply the SQL query with the ODBC driver. Only `@StartTime`/`@EndTime`
   * query parameters are formatted, using the tracking field's `dateTimeInput` config so they match the
   * source column's native representation.
   */
  async queryData(
    item: SouthConnectorItemEntity<SouthODBCItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<OIBusRecord>> {
    const dateTimeInput = item.settings.trackingInstant?.trackInstant ? item.settings.trackingInstant.dateTimeInput : null;
    const odbcStartTime = dateTimeInput == null ? startTime : formatInstant(startTime, dateTimeInput);
    const odbcEndTime = dateTimeInput == null ? endTime : formatInstant(endTime, dateTimeInput);
    const adaptedQuery = item.settings.query.replace(/@StartTime/g, `${odbcStartTime}`).replace(/@EndTime/g, `${odbcEndTime}`);
    logQuery(adaptedQuery, odbcStartTime, odbcEndTime, this.logger, workUnitLogCtx([item]));
    return await this.queryOdbcData(item, adaptedQuery);
  }

  async queryOdbcData(item: SouthConnectorItemEntity<SouthODBCItemSettings>, query: string): Promise<Array<OIBusRecord>> {
    const odbc = loadOdbc();

    const logCtx = workUnitLogCtx([item]);
    let connection: IOdbcConnection | undefined;
    try {
      connection = await this.openConnection(odbc);
      // The driver returns the rows in an array also carrying statement metadata (count, columns...): only keep the rows
      const result: Array<OIBusRecord> = [...(await this.runQuery(connection, query))];
      await this.closeConnection(connection, logCtx);
      return result;
    } catch (error: unknown) {
      const { odbcErrors } = error as { odbcErrors?: Array<{ message: string; code: number; state: string }> };
      if (odbcErrors && odbcErrors.length > 0) {
        this.logOdbcErrors(odbcErrors, logCtx);
      }
      // After a timeout, the connection is still used by the query: it is closed once the driver has answered
      if (connection && !(error instanceof OdbcTimeoutError)) {
        await this.closeConnection(connection, logCtx);
      }
      throw new Error(getErrorMessage(error));
    }
  }

  private async openConnection(odbc: IOdbc): Promise<IOdbcConnection> {
    if (this.unansweredDriverCalls > 0) {
      throw new OdbcTimeoutError('The ODBC driver has still not answered a previous call that timed out');
    }
    const connectionConfig = this.createConnectionConfig(this.connector.settings);
    return await this.waitForDriver(
      odbc.connect(connectionConfig),
      this.connector.settings.connectionTimeout + DRIVER_CALL_MARGIN,
      'connection',
      async lateConnection => await lateConnection?.close()
    );
  }

  private async runQuery(connection: IOdbcConnection, query: string): Promise<Array<Record<string, string>>> {
    return await this.waitForDriver(connection.query(query), DRIVER_QUERY_TIMEOUT, 'query', async () => await connection.close());
  }

  private async closeConnection(connection: IOdbcConnection, logCtx: Record<string, string> = {}): Promise<void> {
    try {
      await this.waitForDriver(connection.close(), DRIVER_CALL_MARGIN, 'end of the connection');
    } catch (error: unknown) {
      // The rows are already retrieved
      if (!(error instanceof OdbcTimeoutError)) {
        throw error;
      }
      this.logger.warn(logCtx, error.message);
    }
  }

  /**
   * Wait for a call to the ODBC driver for a limited time. A call cannot be interrupted safely: canceling a query runs in the
   * main thread and may block it. After the timeout, the call still uses one of the few threads of the process until the driver
   * answers, so the connector does not start another one meanwhile. onLateAnswer releases what the call was using, and gets its
   * result if it did not fail.
   */
  private async waitForDriver<T>(
    call: Promise<T>,
    timeout: number,
    description: string,
    onLateAnswer?: (result: T | undefined) => Promise<void>
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.unansweredDriverCalls++;
        call
          .catch(() => undefined)
          .then(onLateAnswer)
          .catch((error: unknown) => this.logger.debug(`Error when releasing an ODBC connection: ${getErrorMessage(error)}`))
          .finally(() => this.unansweredDriverCalls--);
        reject(new OdbcTimeoutError(`No answer from the ODBC driver after ${timeout / 1000} s (${description})`));
      }, timeout);
    });
    try {
      return await Promise.race([call, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  createConnectionConfig(settings: SouthODBCSettings): {
    connectionString: string;
    connectionTimeout?: number;
    loginTimeout?: number;
  } {
    let connectionString = settings.connectionString;

    if (settings.password) {
      this.logger.debug(`Connecting with connection string ${connectionString}PWD=<secret>;`);
      if (!connectionString.endsWith(';')) {
        connectionString += ';';
      }
      connectionString += `PWD=${encryptionService.decryptText(settings.password)};`;
    } else {
      this.logger.debug(`Connecting with connection string ${connectionString}`);
    }

    return {
      connectionString,
      connectionTimeout: settings.connectionTimeout,
      // The timeout that applies when opening a connection, in seconds. The connectionTimeout option applies, with some drivers,
      // to the requests sent afterward: it is also in seconds, and is left as is to not stop long queries.
      loginTimeout: Math.ceil(settings.connectionTimeout / 1000)
    };
  }

  /**
   * Parse odbc error codes for known drivers
   */
  parseErrorCodes(
    connectionString: string,
    odbcError: {
      message: string;
      code: number;
      state: string;
    }
  ) {
    let errorCode: number;
    let ERROR_CODES: {
      HOST: number;
      PORT: number;
      CREDENTIALS: number;
      DB_ACCESS: number;
    };

    // MSSQL
    if (/SQL Server/i.test(connectionString)) {
      errorCode = odbcError.code;
      ERROR_CODES = {
        HOST: 17,
        PORT: 17,
        CREDENTIALS: 18456,
        DB_ACCESS: 4060
      };
    }
    // PostgreSQL
    else if (/PostgreSQL|psqlODBC/i.test(connectionString)) {
      const message = odbcError.message;
      if (/Unknown host|server closed the connection unexpectedly/i.test(message)) errorCode = 1;
      else if (/Connection refused/i.test(message)) errorCode = 2;
      else if (/password|user/i.test(message)) errorCode = 3;
      else if (/database/i.test(message)) errorCode = 4;
      else errorCode = -1;

      ERROR_CODES = {
        HOST: 1,
        PORT: 2,
        CREDENTIALS: 3,
        DB_ACCESS: 4
      };
    }
    // Oracle
    else if (/Oracle/i.test(connectionString)) {
      errorCode = odbcError.code;
      // Note: Could not determine host, port and db_access errors codes
      ERROR_CODES = {
        HOST: -1,
        PORT: -1,
        CREDENTIALS: 1017,
        DB_ACCESS: -1
      };
    }
    // MySQL
    else if (/MySQL/i.test(connectionString)) {
      errorCode = odbcError.code;
      ERROR_CODES = {
        HOST: 2005,
        PORT: 2003,
        CREDENTIALS: 1045,
        DB_ACCESS: 1044
      };
    }
    // Other
    else {
      throw new Error(`Unable to connect to database. ${odbcError.message}`);
    }

    return { errorCode, ERROR_CODES };
  }

  /**
   * Logs the odbcErrors array
   */
  logOdbcErrors(
    odbcErrors: Array<{
      message: string;
      code: number;
      state: string;
    }>,
    logCtx: Record<string, string> = {}
  ) {
    odbcErrors.forEach(odbcError => {
      this.logger.error(logCtx, `Error from ODBC driver: ${odbcError.message}`);
    });
  }
}

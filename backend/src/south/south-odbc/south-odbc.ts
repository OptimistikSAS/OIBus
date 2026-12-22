import SouthConnector from '../south-connector';
import {
  convertDateTimeToInstant,
  convertDelimiter,
  extractLastCsvRow,
  formatInstant,
  generateCsvContent,
  generateFilenameForSerialization,
  getErrorMessage,
  getSqlQueryTimeVariablesUsage,
  logQuery,
  persistResults,
  QueryTimeVariablesUsage,
  workUnitLogCtx
} from '../../service/utils';
import { Instant } from '../../../shared/model/types';
import { DateTime } from 'luxon';
import { SouthHistoryQuery } from '../south-interface';
import { SouthItemSettings, SouthODBCItemSettings, SouthODBCSettings } from '../../../shared/model/south-settings.model';
import { OIBusConnectionTestResult, OIBusContent } from '../../../shared/model/engine.model';
import { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/south-connector.model';
import { IOdbc, IOdbcConnection, loadOdbc } from './odbc-loader';
import { HTTPRequest, ReqOptions, readErrorBody } from '../../service/http-request.utils';
import { AGENT_MARGIN, AGENT_MIN_READ_TIMEOUT, checkAgentConnection } from '../../service/agent.utils';
import { encryptionService } from '../../service/encryption.service';

// The driver opens and closes the connections of all the ODBC connectors one at a time: on top of its own timeout, a call may
// have to wait for the ones of the other connectors
const DRIVER_CALL_MARGIN = 60_000;
// There is no setting for the queries run without agent. This is the longest request timeout accepted with an agent.
const DRIVER_QUERY_TIMEOUT = 3_600_000;

class OdbcTimeoutError extends Error {}

/**
 * Class SouthODBC - Retrieve data from SQL databases with ODBC driver and send them to the cache as CSV files.
 */
export default class SouthODBC extends SouthConnector<SouthODBCSettings, SouthODBCItemSettings> implements SouthHistoryQuery {
  /** Whether the agent may keep a connection for this connector, to be released by disconnect() */
  private agentHasConnection = false;
  // Changed by each connection and disconnection, so that a connection which fails once the connector is stopped is not retried
  private connectionAttempt = 0;
  private reconnectTimeout: NodeJS.Timeout | null = null;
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

  override async connect(): Promise<void> {
    if (this.connector.settings.remoteAgent) {
      const attempt = ++this.connectionAttempt;
      try {
        this.logger.debug(`Connecting to ODBC agent at ${this.connector.settings.agentUrl}`);
        const connectStart = DateTime.now().toMillis();
        const fetchOptions: ReqOptions = {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connectionString: this.connector.settings.connectionString,
            connectionTimeout: this.connector.settings.connectionTimeout
          }),
          timeout: this.connector.settings.connectionTimeout + AGENT_MARGIN
        };
        const requestUrl = new URL(`/api/odbc/${this.connector.id}/connect`, this.connector.settings.agentUrl);
        // Even when it cannot open it or answers too late, the agent keeps the connection, and would use it instead of a corrected
        // connection string: only disconnect() resets this flag
        this.agentHasConnection = true;
        const response = await HTTPRequest(requestUrl, fetchOptions);
        await checkAgentConnection(response);
        this.logger.info(
          `Connected to ODBC agent at ${this.connector.settings.agentUrl} in ${DateTime.now().toMillis() - connectStart} ms`
        );
        await super.connect();
      } catch (error) {
        if (attempt !== this.connectionAttempt) return;
        this.logger.error(
          `Error while sending connection HTTP request into agent. Reconnecting in ${this.connector.settings.retryInterval} ms. ${getErrorMessage(error)}`
        );
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    } else {
      await super.connect();
    }
  }

  async disconnect(): Promise<void> {
    this.connectionAttempt++;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
    }
    this.reconnectTimeout = null;

    if (this.connector.settings.remoteAgent && this.agentHasConnection) {
      const disconnectStart = DateTime.now().toMillis();
      try {
        const fetchOptions: ReqOptions = { method: 'DELETE', timeout: AGENT_MARGIN };
        const requestUrl = new URL(`/api/odbc/${this.connector.id}/disconnect`, this.connector.settings.agentUrl);
        // Drain the response body so undici can return the connection to its pool.
        await (await HTTPRequest(requestUrl, fetchOptions)).body.dump();
        this.logger.info(
          `Disconnected from ODBC agent at ${this.connector.settings.agentUrl} in ${DateTime.now().toMillis() - disconnectStart} ms`
        );
      } catch (error) {
        this.logger.error(`Error while sending disconnection HTTP request into agent: ${getErrorMessage(error)}`);
      }
    }
    this.agentHasConnection = false;
    await super.disconnect();
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    if (this.connector.settings.remoteAgent) {
      await this.testAgentConnection();
    } else {
      await this.testOdbcConnection();
    }
    return { items: [] };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthODBCItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const startTime = testingSettings.history!.startTime;
    const endTime = testingSettings.history!.endTime;
    let result: { trackedInstant: Instant | null; value: unknown | null };
    const queryStart = DateTime.now().toMillis();
    if (this.connector.settings.remoteAgent) {
      result = await this.queryRemoteAgentData(item, startTime, endTime, true);
    } else {
      const rows = await this.queryData(item, startTime, endTime);
      const formattedResults = rows.map(entry => {
        const formattedEntry: Record<string, string | number> = {};
        Object.entries(entry).forEach(([key, value]) => {
          const datetimeField = item.settings.dateTimeFields?.find(dateTimeField => dateTimeField.fieldName === key) || null;
          if (!datetimeField) {
            formattedEntry[key] = value;
          } else {
            const entryDate = convertDateTimeToInstant(value, datetimeField);
            formattedEntry[key] = formatInstant(entryDate, {
              type: 'string',
              format: item.settings.serialization.outputTimestampFormat,
              timezone: item.settings.serialization.outputTimezone,
              locale: 'en-En'
            });
          }
        });
        return formattedEntry;
      });
      result = {
        trackedInstant: null,
        value: generateCsvContent(formattedResults, item.settings.serialization.delimiter)
      };
    }
    const queryDuration = DateTime.now().toMillis() - queryStart;

    let oibusContent: OIBusContent;
    switch (item.settings.serialization.type) {
      case 'csv': {
        const filePath = generateFilenameForSerialization(
          this.tmpFolder,
          item.settings.serialization.filename,
          this.connector.name,
          item.name
        );
        oibusContent = { type: 'any', filePath, content: result.value as string };
        break;
      }
    }
    return {
      result: oibusContent,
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
      const { odbcErrors } = error as {
        odbcErrors: Array<{
          message: string;
          code: number;
          state: string;
        }>;
      };

      if (odbcErrors[0].state === 'IM002') {
        throw new Error(`Driver not found. Check connection string and driver`);
      }

      const { errorCode, ERROR_CODES } = this.parseErrorCodes(this.connector.settings.connectionString, odbcErrors[0]);

      switch (errorCode) {
        case ERROR_CODES.HOST:
        case ERROR_CODES.PORT:
          throw new Error(`Please check host and port`);

        case ERROR_CODES.CREDENTIALS:
          throw new Error(`Please check username and password`);

        case ERROR_CODES.DB_ACCESS:
          throw new Error(`User does not have access to database`);

        default:
          throw new Error(`Unable to connect to database`);
      }
    }
    await this.closeConnection(connection);
  }

  async testAgentConnection(): Promise<void> {
    const fetchOptions: ReqOptions = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionString: this.connector.settings.connectionString,
        connectionTimeout: this.connector.settings.connectionTimeout
      }),
      timeout: this.connector.settings.connectionTimeout + AGENT_MARGIN
    };
    const requestUrl = new URL(`/api/odbc/${this.connector.id}/connect`, this.connector.settings.agentUrl);
    const response = await HTTPRequest(requestUrl, fetchOptions);
    if (response.statusCode === 200) {
      const requestUrl = new URL(`/api/odbc/${this.connector.id}/disconnect`, this.connector.settings.agentUrl);
      // Drain the response body so undici can return the connection to its pool.
      await (await HTTPRequest(requestUrl, { method: 'DELETE', timeout: AGENT_MARGIN })).body.dump();
    } else if (response.statusCode === 400) {
      const errorMessage = await readErrorBody(response);
      throw new Error(`Error occurred when sending connect command to remote agent with status ${response.statusCode}: ${errorMessage}`);
    } else {
      // Drain the response body so undici can return the connection to its pool.
      await response.body.dump();
      throw new Error(`Error occurred when sending connect command to remote agent with status ${response.statusCode}`);
    }
  }

  protected override getHistoryQueryTimeVariablesUsage(lead: SouthConnectorItemEntity<SouthODBCItemSettings>): QueryTimeVariablesUsage {
    return getSqlQueryTimeVariablesUsage(lead.settings.query);
  }

  /**
   * Get entries from the database between startTime and endTime (if used in the SQL query)
   * and write them into a CSV file and send it to the engine.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthODBCItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const item = items[0];
    if (this.connector.settings.remoteAgent) {
      return await this.queryRemoteAgentData(item, startTime, endTime);
    }
    return await this.queryOdbcData(item, startTime, endTime);
  }

  async queryRemoteAgentData(
    item: SouthConnectorItemEntity<SouthODBCItemSettings>,
    startTime: Instant,
    endTime: Instant,
    test?: boolean
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const logCtx = workUnitLogCtx([item]);
    let updatedStartTime: Instant | null = null;
    const startRequest = DateTime.now();

    const referenceTimestampField = item.settings.dateTimeFields?.find(dateTimeField => dateTimeField.useAsReference);
    const odbcStartTime = referenceTimestampField ? formatInstant(startTime, referenceTimestampField) : startTime;
    const odbcEndTime = referenceTimestampField ? formatInstant(endTime, referenceTimestampField) : endTime;
    const adaptedQuery = item.settings.query.replace(/@StartTime/g, `${odbcStartTime}`).replace(/@EndTime/g, `${odbcEndTime}`);
    logQuery(adaptedQuery, odbcStartTime, odbcEndTime, this.logger, logCtx);

    const fetchOptions: ReqOptions = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connectionString: this.connector.settings.connectionString,
        sql: adaptedQuery,
        readTimeout: this.connector.settings.requestTimeout,
        timeColumn: referenceTimestampField?.fieldName,
        datasourceTimestampFormat: referenceTimestampField?.format,
        datasourceTimezone: referenceTimestampField?.timezone,
        delimiter: convertDelimiter(item.settings.serialization.delimiter),
        outputTimestampFormat: item.settings.serialization.outputTimestampFormat,
        outputTimezone: item.settings.serialization.outputTimezone
      }),
      // The agent applies the request timeout and answers once it has read all the rows. Without this option, the wait stops after
      // 5 minutes, even with a longer request timeout. The time to download the answer is not limited while data is received.
      headersTimeout: Math.max(
        AGENT_MIN_READ_TIMEOUT,
        this.connector.settings.connectionTimeout + (this.connector.settings.requestTimeout ?? 0) + AGENT_MARGIN
      )
    };
    const requestUrl = new URL(`/api/odbc/${this.connector.id}/read`, this.connector.settings.agentUrl);
    const response = await HTTPRequest(requestUrl, fetchOptions);
    let result: { recordCount: number; content: string; maxInstant: Instant };
    if (response.statusCode === 200) {
      result = (await response.body.json()) as {
        recordCount: number;
        content: string;
        maxInstant: Instant;
      };
      const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
      this.logger.info(logCtx, `Found ${result.recordCount} results in ${requestDuration} ms`);

      if (!test) {
        if (result.recordCount > 0) {
          await persistResults(
            result.content,
            { type: 'file', filename: item.settings.serialization.filename, compression: item.settings.serialization.compression },
            this.connector.name,
            item,
            startRequest.toUTC().toISO(),
            this.tmpFolder,
            this.addContent.bind(this),
            this.logger
          );
          if (result.maxInstant > startTime) {
            updatedStartTime = result.maxInstant;
          }
        } else {
          this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
        }
      }
    } else if (response.statusCode === 400) {
      // No log here: the base class's runTask() already logs this error with this item's context
      // when it's thrown from the scheduled historyQuery() path; testItem() has no separate logging
      // for its own errors either, consistent with every other connector.
      const errorMessage = await readErrorBody(response);
      throw new Error(`Error occurred when querying remote agent with status ${response.statusCode}: ${errorMessage}`);
    } else {
      // Drain the response body so undici can return the connection to its pool.
      await response.body.dump();
      throw new Error(`Error occurred when querying remote agent with status ${response.statusCode}`);
    }

    // For the data stream we only keep the last row as the cached "last value"; the full CSV content
    // is only needed for the item test, where it is returned to the UI as-is.
    return {
      trackedInstant: updatedStartTime,
      value: test ? result.content : extractLastCsvRow(result.content, convertDelimiter(item.settings.serialization.delimiter))
    };
  }

  /**
   * Run the query of the item between startTime and endTime (if used in the query) and return every row.
   */
  async queryData(
    item: SouthConnectorItemEntity<SouthODBCItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<Record<string, string>>> {
    const odbc = loadOdbc();

    const logCtx = workUnitLogCtx([item]);
    let result: Array<Record<string, string>> = [];
    let connection: IOdbcConnection | undefined;
    try {
      connection = await this.openConnection(odbc);

      const referenceTimestampField = item.settings.dateTimeFields?.find(dateTimeField => dateTimeField.useAsReference);
      const odbcStartTime = referenceTimestampField ? formatInstant(startTime, referenceTimestampField) : startTime;
      const odbcEndTime = referenceTimestampField ? formatInstant(endTime, referenceTimestampField) : endTime;
      const adaptedQuery = item.settings.query.replace(/@StartTime/g, `${odbcStartTime}`).replace(/@EndTime/g, `${odbcEndTime}`);
      logQuery(adaptedQuery, odbcStartTime, odbcEndTime, this.logger, logCtx);
      result = await this.runQuery(connection, adaptedQuery);
      await this.closeConnection(connection, logCtx);
    } catch (error: unknown) {
      if (
        (
          error as {
            odbcErrors: Array<{
              message: string;
              code: number;
              state: string;
            }>;
          }
        ).odbcErrors?.length > 0
      ) {
        this.logOdbcErrors(
          (
            error as {
              odbcErrors: Array<{
                message: string;
                code: number;
                state: string;
              }>;
            }
          ).odbcErrors,
          logCtx
        );
      }
      // After a timeout, the connection is still used by the query: it is closed once the driver has answered
      if (connection && !(error instanceof OdbcTimeoutError)) {
        await this.closeConnection(connection, logCtx);
      }
      throw new Error(getErrorMessage(error));
    }
    return result;
  }

  private async openConnection(odbc: IOdbc): Promise<IOdbcConnection> {
    if (this.unansweredDriverCalls > 0) {
      throw new OdbcTimeoutError('The ODBC driver has still not answered a previous call that timed out');
    }
    const connectionConfig = await this.createConnectionConfig(this.connector.settings);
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

  async queryOdbcData(
    item: SouthConnectorItemEntity<SouthODBCItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const logCtx = workUnitLogCtx([item]);
    let updatedStartTime: Instant | null = null;
    const startRequest = DateTime.now();
    const result = await this.queryData(item, startTime, endTime);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

    if (result.length > 0) {
      this.logger.info(logCtx, `Found ${result.length} results in ${requestDuration} ms`);

      const formattedResult = result.map(entry => {
        const formattedEntry: Record<string, string | number> = {};
        Object.entries(entry).forEach(([key, value]) => {
          const datetimeField = item.settings.dateTimeFields?.find(dateTimeField => dateTimeField.fieldName === key);
          if (!datetimeField) {
            formattedEntry[key] = value;
          } else {
            const entryDate = convertDateTimeToInstant(value, datetimeField);
            if (datetimeField.useAsReference && entryDate) {
              if (!updatedStartTime || entryDate > updatedStartTime) {
                updatedStartTime = entryDate;
              }
            }
            formattedEntry[key] = formatInstant(entryDate, {
              type: 'string',
              format: item.settings.serialization.outputTimestampFormat,
              timezone: item.settings.serialization.outputTimezone,
              locale: 'en-En'
            });
          }
        });
        return formattedEntry;
      });
      await persistResults(
        formattedResult,
        item.settings.serialization,
        this.connector.name,
        item,
        startRequest.toUTC().toISO(),
        this.tmpFolder,
        this.addContent.bind(this),
        this.logger
      );
    } else {
      this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
    }
    return { trackedInstant: updatedStartTime, value: result.length > 0 ? result[result.length - 1] : null };
  }

  async createConnectionConfig(settings: SouthODBCSettings): Promise<{
    connectionString: string;
    connectionTimeout?: number;
    loginTimeout?: number;
  }> {
    let connectionString = settings.connectionString;

    if (settings.password) {
      this.logger.debug(`Connecting with connection string ${connectionString}PWD=<secret>;`);
      if (!connectionString.endsWith(';')) {
        connectionString += ';';
      }
      connectionString += `PWD=${await encryptionService.decryptText(settings.password)};`;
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
      throw new Error(`Unable to connect to database`);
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

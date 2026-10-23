import { DateTime } from 'luxon';

import { OIBusContent } from '../../../shared/model/common/content.model';
import { Instant } from '../../../shared/model/common/types';
import { SouthItemSettings, SouthPIItemSettings, SouthPISettings } from '../../../shared/model/connector/south-settings.model';
import { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { HTTPRequest } from '../../service/http-request.utils';
import { getErrorMessage, NestedPointValue, toPointRecord, workUnitLogCtx } from '../../service/utils';
import SouthConnector from '../south-connector';
import { SouthHistoryQuery } from '../south-interface';

/**
 * Class SouthPI - Run a PI Agent to connect to a PI server.
 * This connector communicates with the Agent through a HTTP connection
 */
export default class SouthPI extends SouthConnector<SouthPISettings, SouthPIItemSettings> implements SouthHistoryQuery {
  private connected = false;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private disconnecting = false;
  // Changed by each connection and disconnection, so that a connection which fails once the connector is stopped is not retried
  private connectionAttempt = 0;

  constructor(
    connector: SouthConnectorEntity<SouthPISettings, SouthPIItemSettings>,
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

  async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    const attempt = ++this.connectionAttempt;
    try {
      this.logger.debug(`Connecting to PI agent at ${this.connector.settings.agentUrl}`);
      const connectStart = DateTime.now().toMillis();
      const fetchOptions = {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        timeout: AGENT_CONNECTION_TIMEOUT
      };

      const requestUrl = new URL(`/api/pi/${this.connector.id}/connect`, this.connector.settings.agentUrl);
      await checkAgentConnection(await HTTPRequest(requestUrl, fetchOptions));
      this.connected = true;
      this.logger.info(`Connected to PI agent at ${this.connector.settings.agentUrl} in ${DateTime.now().toMillis() - connectStart} ms`);
      await super.connect();
    } catch (error: unknown) {
      if (attempt !== this.connectionAttempt) return;
      this.logger.error(
        `Error while sending connection HTTP request into agent. Reconnecting in ${this.connector.settings.retryInterval} ms. ${getErrorMessage(error)}`
      );
      // Guarded together (not just the reschedule): disconnect() resets `disconnecting` to false at
      // its own end, so calling it re-entrantly while an outer disconnect()/stop() is still in
      // flight would cut that outer call's "disconnecting" state short.
      if (!this.disconnecting && this.connector.enabled && !this.reconnectTimeout) {
        await this.disconnect();
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    }
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    // Uses an isolated `${this.connector.id}-test` agent session (like testItem()) so a running
    // connector's own live session is never connected/disconnected by a connection test.
    const testSessionId = `${this.connector.id}-test`;
    this.logger.debug(`Connecting to PI agent at ${this.connector.settings.agentUrl}`);
    const connectStart = DateTime.now().toMillis();
    const fetchOptions = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      timeout: AGENT_CONNECTION_TIMEOUT
    };
    const requestUrl = new URL(`/api/pi/${testSessionId}/connect`, this.connector.settings.agentUrl);
    const response = await HTTPRequest(requestUrl, fetchOptions);
    if (response.statusCode === 200) {
      this.logger.info(`Connected to PI agent at ${this.connector.settings.agentUrl} in ${DateTime.now().toMillis() - connectStart} ms`);
      const disconnectUrl = new URL(`/api/pi/${testSessionId}/disconnect`, this.connector.settings.agentUrl);
      // Drain the response body so undici can return the connection to its pool.
      await (await HTTPRequest(disconnectUrl, { method: 'DELETE', timeout: AGENT_MARGIN })).body.dump();
    } else if (response.statusCode === 400) {
      const errorMessage = await readErrorBody(response);
      throw new Error(`Error occurred when sending connect command to remote agent with status ${response.statusCode}. ${errorMessage}`);
    } else {
      // Drain the response body so undici can return the connection to its pool.
      await response.body.dump();
      throw new Error(`Error occurred when sending connect command to remote agent with status ${response.statusCode}`);
    }
    return { items: [] };
  }

  /**
   * Test session id used to isolate testItem() from the live `${this.connector.id}` agent session.
   * This must never touch this.connect()/this.disconnect() nor the live connect/disconnect endpoints,
   * so a running connector isn't disrupted by a user testing an item from the UI.
   */
  override async testItem(
    item: SouthConnectorItemEntity<SouthPIItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const testSessionId = `${this.connector.id}-test`;
    const content: OIBusContent = { type: 'record-list', content: [] };
    const startTime = testingSettings.history!.startTime;
    const endTime = testingSettings.history!.endTime;

    try {
      const connectStart = DateTime.now().toMillis();
      const connectUrl = new URL(`/api/pi/${testSessionId}/connect`, this.connector.settings.agentUrl);
      // Drain the response body so undici can return the connection to its pool.
      await (
        await HTTPRequest(connectUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          timeout: AGENT_CONNECTION_TIMEOUT
        })
      ).body.dump();
      const connectionDuration = DateTime.now().toMillis() - connectStart;

      const fetchOptions = {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startTime,
          endTime,
          items: [
            {
              name: item.name,
              type: item.settings.type === 'point-id' ? 'pointId' : 'pointQuery',
              piPoint: item.settings.piPoint,
              piQuery: item.settings.piQuery
            }
          ]
        }),
        headersTimeout: AGENT_MIN_READ_TIMEOUT
      };
      const requestUrl = new URL(`/api/pi/${testSessionId}/read`, this.connector.settings.agentUrl);
      const queryStart = DateTime.now().toMillis();
      const response = await HTTPRequest(requestUrl, fetchOptions);
      if (response.statusCode === 200) {
        const result: {
          recordCount: number;
          content: Array<NestedPointValue>;
          maxInstantRetrieved: Instant;
        } = (await response.body.json()) as {
          recordCount: number;
          content: Array<NestedPointValue>;
          maxInstantRetrieved: string;
        };
        content.content = result.content.map(toPointRecord);
        const queryDuration = DateTime.now().toMillis() - queryStart;
        return { result: content, connectionDuration, queryDuration };
      }
      // Drain the response body so undici can return the connection to its pool.
      await response.body.dump();
      throw new Error(`Error occurred when sending connect command to remote agent. ${response.statusCode}`);
    } finally {
      const disconnectUrl = new URL(`/api/pi/${testSessionId}/disconnect`, this.connector.settings.agentUrl);
      await HTTPRequest(disconnectUrl, { method: 'DELETE', timeout: AGENT_MARGIN })
        // Drain the response body so undici can return the connection to its pool.
        .then(response => response.body.dump())
        .catch(error => {
          this.logger.error(`Error while sending disconnection HTTP request into agent for test session. ${error}`);
        });
    }
  }

  /**
   * Get entries from the database between startTime and endTime (if used in the SQL query)
   * and write them into the cache and send it to the engine.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthPIItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const logCtx = workUnitLogCtx(items);
    let updatedStartTime: Instant | null = null;
    this.logger.debug(logCtx, `Requesting ${items.length} items between ${startTime} and ${endTime}`);
    const startRequest = DateTime.now();

    const fetchOptions = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        startTime,
        endTime,
        items: items.map(item => ({
          name: item.name,
          type: item.settings.type === 'point-id' ? 'pointId' : 'pointQuery',
          piPoint: item.settings.piPoint,
          piQuery: item.settings.piQuery
        }))
      }),
      headersTimeout: AGENT_MIN_READ_TIMEOUT
    };
    const requestUrl = new URL(`/api/pi/${this.connector.id}/read`, this.connector.settings.agentUrl);
    const response = await HTTPRequest(requestUrl, fetchOptions);
    let result: {
      recordCount: number;
      content: Array<NestedPointValue>;
      logs: Array<string>;
      maxInstantRetrieved: Instant;
    } | null = null;
    if (response.statusCode === 200) {
      result = (await response.body.json()) as {
        recordCount: number;
        content: Array<NestedPointValue>;
        logs: Array<string>;
        maxInstantRetrieved: string;
      };
      const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

      if (result.logs.length > 0) {
        for (const log of result.logs) {
          this.logger.warn(logCtx, log);
        }
      }
      if (result.recordCount > 0) {
        this.logger.debug(logCtx, `Found ${result.recordCount} results for ${items.length} items in ${requestDuration} ms`);
        await this.addContent({ type: 'record-list', content: result.content.map(toPointRecord) }, startRequest.toUTC().toISO(), items);
        if (result.maxInstantRetrieved > startTime) {
          updatedStartTime = result.maxInstantRetrieved;
        }
      } else {
        this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
      }
    } else if (response.statusCode === 400) {
      const errorMessage = await readErrorBody(response);
      throw new Error(`Error occurred when querying remote agent with status ${response.statusCode}: ${errorMessage}`);
    } else {
      // Drain the response body so undici can return the connection to its pool.
      await response.body.dump();
      throw new Error(`Error occurred when querying remote agent with status ${response.statusCode}`);
    }
    return {
      trackedInstant: updatedStartTime,
      value: result?.content.length > 0 ? toPointRecord(result.content[result.content.length - 1]) : null
    };
  }

  async disconnect(): Promise<void> {
    this.disconnecting = true;
    this.connectionAttempt++;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.connected) {
      const disconnectStart = DateTime.now().toMillis();
      try {
        const fetchOptions = { method: 'DELETE', timeout: AGENT_MARGIN };
        const requestUrl = new URL(`/api/pi/${this.connector.id}/disconnect`, this.connector.settings.agentUrl);
        // Drain the response body so undici can return the connection to its pool.
        await (await HTTPRequest(requestUrl, fetchOptions)).body.dump();
        this.logger.info(
          `Disconnected from PI agent at ${this.connector.settings.agentUrl} in ${DateTime.now().toMillis() - disconnectStart} ms`
        );
      } catch (error) {
        this.logger.error(`Error while sending disconnection HTTP request into agent: ${getErrorMessage(error)}`);
      }
    }
    this.connected = false;
    await super.disconnect();
    this.disconnecting = false;
  }
}

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord, OIBusRecord } from '../../../shared/model/common/content.model';
import type { Aggregate, Instant, Resampling } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthOPCItemSettings, SouthOPCSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type {
  SouthConnectorExploreEntry,
  SouthConnectorItemQueryResult,
  SouthConnectorItemTestingSettings
} from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { getErrorMessage, workUnitLogCtx } from '../../service/utils';
import { toExploreError } from '../explore-error';
import SouthConnector from '../south-connector';
import type { SouthConfigurationDiscovery, SouthExplore, SouthHistoryQuery } from '../south-interface';
import type { OpcConnection, OpcNode, OpcRawValue } from './opc-classic-loader';
import { loadOpcClassic } from './opc-classic-loader';

const MAX_READ_VALUES = 3600;
const INTERVAL_READ_DELAY_MS = 200;
/** Time to connect to the server: DCOM can take more than one minute to give up on a machine that does not answer */
const CONNECTION_TIMEOUT_MS = 120_000;
/** Time the server may take to answer one call (a page of a read, a branch of a browse): past it, the connection is given up */
const REQUEST_TIMEOUT_MS = 300_000;

/**
 * Class SouthOPC - Retrieve data from an OPC Classic (DA/HDA) server.
 *
 * Windows-only: queries go through `@oibus/opc-classic` (https://github.com/OptimistikSAS/oibus-opc-classic),
 * a standalone package that spawns and multiplexes a bundled .NET child process wrapping the OPC
 * Foundation's OPC Classic .NET API (MIT) — see that package's README for why (DCOM/COM interop is
 * Windows-only, no maintained Node bridge). The OPC Core Components (proxy/stub, OpcEnum) are not
 * bundled: they must be installed on the machine running OIBus. Each connection gets its own real OPC server
 * object on the helper side (see the package's `OpcConnection`), since different OPC
 * connectors can genuinely target different hosts/servers/modes. `connection.read()` returns just
 * the raw values found, or rejects outright on failure — building the `record-list` content, tracking
 * the incremental cursor, and logging a read failure are this class's job. The package itself owns process lifecycle and
 * concurrency; this class only owns the connect/reconnect policy (`retryInterval`) for its own
 * connection.
 */
export default class SouthOPC
  extends SouthConnector<SouthOPCSettings, SouthOPCItemSettings>
  implements SouthHistoryQuery, SouthExplore, SouthConfigurationDiscovery
{
  private connection: OpcConnection | null = null;
  // The connection explore and discovery browse with, being opened or opened (see `browse()`)
  private browseConnection: Promise<OpcConnection> | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private disconnecting = false;
  // Changed by each connection and disconnection, so that a connection which ends once the connector is stopped is neither kept
  // nor retried
  private connectionAttempt = 0;

  constructor(
    connector: SouthConnectorEntity<SouthOPCSettings, SouthOPCItemSettings>,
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
      this.logger.debug(`Connecting to the OPC ${this.connector.settings.mode.toUpperCase()} server`);
      const connectStart = DateTime.now().toMillis();
      const connection = await this.openConnection();
      if (attempt !== this.connectionAttempt) {
        await connection.disconnect();
        return;
      }
      this.connection = connection;
      const { vendorInfo, productVersion } = this.connection.serverInfo;
      this.logger.info(`Connected to the OPC server ${vendorInfo} (v${productVersion}) in ${DateTime.now().toMillis() - connectStart} ms`);
      await super.connect();
    } catch (error: unknown) {
      // A connector not enabled is only connected to be explored (the engine starts the enabled ones): there is no
      // reconnect loop to drive, the failure is the caller's to tell
      if (!this.connector.enabled) {
        throw error;
      }
      if (attempt !== this.connectionAttempt) return;
      this.logger.error(
        `Error while connecting to the OPC server. Reconnecting in ${this.connector.settings.retryInterval} ms. ${getErrorMessage(error)}`
      );
      // Guarded together (not just the reschedule): disconnect() resets `disconnecting` to false at
      // its own end, so calling it re-entrantly while an outer disconnect()/stop() is still in
      // flight would cut that outer call's "disconnecting" state short.
      if (!this.disconnecting && !this.reconnectTimeout) {
        await this.disconnect();
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    }
  }

  /**
   * `@oibus/opc-classic` is an optional, Windows-only dependency (see opc-classic-loader.ts): it is not installed on
   * other platforms, where any connection attempt fails here.
   */
  private openConnection(): Promise<OpcConnection> {
    const opcClassic = loadOpcClassic();
    if (!opcClassic) {
      throw new Error('OPC Classic library not available: the OPC south connector only runs on Windows');
    }
    return opcClassic.OpcConnection.connect(
      this.connector.settings.host,
      this.connector.settings.serverName,
      this.connector.settings.mode,
      {
        connectionTimeout: CONNECTION_TIMEOUT_MS
      }
    );
  }

  /**
   * Browse the address space one level at a time for the interactive explore feature: the branches and items under
   * `parentId`, or the root when null. A node can be both an item and a branch.
   */
  async explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    const nodes = await this.browse(parentId ?? '', false);
    return nodes.map(node => ({
      id: node.nodeId,
      name: node.name,
      metadata: { nodeId: node.nodeId, type: node.isItem ? 'Item' : 'Branch' },
      hasChildren: node.hasChildren
    }));
  }

  /**
   * Retrieve step of a Configuration Workflow run: one record per item under the nodes of `scope.nodeIds` (picked in the
   * Explore modal), or under `scope.rootNodeId`, or in the whole address space - a picked item is recorded itself, a picked
   * branch walked. OPC Classic can neither read a node from its id nor browse up to its parents, so the whole address space
   * is browsed at once (one recursive browse of the helper) and the picked nodes are looked up in it.
   *
   * Each record's `path` is the names of the nodes from the root down to the item, joined by "/": an item id is an opaque
   * string of the server, the path names the item as the explore tree shows it. An item picked along with a branch holding
   * it is recorded once, as picked.
   */
  async discover(scope: Record<string, unknown>): Promise<Array<OIBusRecord>> {
    const nodeIds = Array.isArray(scope.nodeIds)
      ? scope.nodeIds.filter((nodeId): nodeId is string => typeof nodeId === 'string')
      : typeof scope.rootNodeId === 'string' && scope.rootNodeId
        ? [scope.rootNodeId]
        : null;
    if (nodeIds?.length === 0) {
      return [];
    }
    const tree = await this.browse('', true);
    const records = new Map<string, OIBusRecord>();
    if (nodeIds === null) {
      collectItems(tree, '', records);
      return Array.from(records.values());
    }

    const locatedNodes = locateNodes(tree);
    for (const nodeId of nodeIds) {
      const located = locatedNodes.get(nodeId);
      if (!located) {
        throw new Error(`Node "${nodeId}" not found on the OPC server`);
      }
      collectItems([located.node], located.parentPath, records);
    }
    return Array.from(records.values());
  }

  /**
   * Browses with a connection of its own, never the one of an enabled connector: the helper runs the requests of a
   * connection one after the other, so an explore would wait for the history query in progress, and the full browse of a
   * discovery would hold back the scheduled reads. A connector not enabled (connected to be explored) reads nothing: its
   * connection is used when it has one.
   *
   * That connection is opened at the first browse - once, the browses started meanwhile waiting for it - and kept for the
   * next ones (an explore session expands one level at a time). It is dropped when a browse fails, so that the next one
   * opens a new one, and closed with the connector.
   */
  private async browse(nodeId: string, recursive: boolean): Promise<Array<OpcNode>> {
    if (this.connection && !this.connector.enabled) {
      const connection = this.connection;
      try {
        return await connection.browse(nodeId, recursive, { timeout: REQUEST_TIMEOUT_MS });
      } catch (error: unknown) {
        // It may be lost for good: the next browse opens a connection of its own
        if (this.connection === connection) {
          this.connection = null;
          await connection.disconnect();
        }
        throw error;
      }
    }
    if (!this.browseConnection) {
      this.browseConnection = this.openBrowseConnection();
    }
    const opening = this.browseConnection;
    let connection: OpcConnection;
    try {
      connection = await opening;
    } catch (error: unknown) {
      if (this.browseConnection === opening) {
        this.browseConnection = null;
      }
      throw toExploreError(error, 'connection');
    }
    try {
      return await connection.browse(nodeId, recursive, { timeout: REQUEST_TIMEOUT_MS });
    } catch (error: unknown) {
      if (this.browseConnection === opening) {
        await this.closeBrowseConnection();
      }
      throw error;
    }
  }

  // Async, so that openConnection() failing at once (no OPC Classic library) rejects like a connection failure
  private async openBrowseConnection(): Promise<OpcConnection> {
    return await this.openConnection();
  }

  private async closeBrowseConnection(): Promise<void> {
    if (!this.browseConnection) {
      return;
    }
    const opening = this.browseConnection;
    this.browseConnection = null;
    let connection: OpcConnection;
    try {
      connection = await opening;
    } catch {
      // It was never opened: nothing to close, the browse waiting for it tells why
      return;
    }
    try {
      await connection.disconnect();
    } catch (error: unknown) {
      this.logger.error(`Error while disconnecting the browse connection: ${getErrorMessage(error)}`);
    }
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    // A throwaway connection, isolated from the live `this.connection` — a running connector's own
    // session is never touched by a connection test.
    this.logger.debug(`Testing connection to the OPC ${this.connector.settings.mode.toUpperCase()} server`);
    const connectStart = DateTime.now().toMillis();
    const connection = await this.openConnection();
    const { vendorInfo, productVersion, serverState } = connection.serverInfo;
    this.logger.info(`Connected to the OPC server ${vendorInfo} (v${productVersion}) in ${DateTime.now().toMillis() - connectStart} ms`);
    await connection.disconnect();
    return {
      items: [
        { key: 'Vendor', value: vendorInfo },
        { key: 'Version', value: productVersion },
        { key: 'State', value: serverState }
      ]
    };
  }

  /**
   * Uses a throwaway connection, isolated from `this.connection` — a running connector's own session
   * is never touched by testing an item from the UI.
   */
  override async testItem(
    item: SouthConnectorItemEntity<SouthOPCItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const startTime = testingSettings.history!.startTime;
    const endTime = testingSettings.history!.endTime;

    const connectStart = DateTime.now().toMillis();
    const connection = await this.openConnection();
    const connectionDuration = DateTime.now().toMillis() - connectStart;

    try {
      const queryStart = DateTime.now().toMillis();
      const values = await connection.read(startTime, endTime, [item.settings.nodeId], {
        aggregate: item.settings.aggregate,
        resampling: item.settings.resampling ?? 'none',
        maxReadValues: MAX_READ_VALUES,
        intervalReadDelay: INTERVAL_READ_DELAY_MS,
        timeout: REQUEST_TIMEOUT_MS
      });
      const queryDuration = DateTime.now().toMillis() - queryStart;
      return { result: { type: 'record-list', content: toPointRecords(values, [item]) }, connectionDuration, queryDuration };
    } finally {
      await connection.disconnect().catch(error => {
        this.logger.error(`Error while disconnecting the test connection: ${getErrorMessage(error)}`);
      });
    }
  }

  /**
   * Get entries from the OPC server between startTime and endTime and send them to the cache.
   *
   * A single `read()` call only accepts one aggregate/resampling pair (an HDA-only concept; ignored
   * for a DA connection), so items are grouped by their own (aggregate, resampling) pair first, same
   * as the original agent-based version did — one read per group, not one per item.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthOPCItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    if (!this.connection) {
      throw new Error('OPC server is not connected');
    }
    const logCtx = workUnitLogCtx(items);
    let updatedStartTime: Instant | null = null;
    let lastContent: Array<OIBusPointRecord> = [];

    try {
      for (const [aggregate, resampling, groupItems] of groupByAggregateAndResampling(items)) {
        this.logger.debug(
          logCtx,
          `Requesting ${groupItems.length} items with aggregate ${aggregate} and resampling ${resampling} between ${startTime} and ${endTime}`
        );
        const startRequest = DateTime.now();
        const values = await this.connection.read(startTime, endTime, Array.from(new Set(groupItems.map(item => item.settings.nodeId))), {
          aggregate,
          resampling,
          maxReadValues: MAX_READ_VALUES,
          intervalReadDelay: INTERVAL_READ_DELAY_MS,
          timeout: REQUEST_TIMEOUT_MS
        });
        const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

        const content = toPointRecords(values, groupItems);
        if (content.length > 0) {
          this.logger.debug(logCtx, `Found ${content.length} results for ${groupItems.length} items in ${requestDuration} ms`);

          // Join each returned value back to its item through the name-keyed map (toPointRecords sets
          // pointId to the item's name), then apply the item's per-item caching strategy against its
          // last cached state (batch-read once per sub-batch, not per value) before addContent. Only
          // items actually cached this cycle feed into lastContent/updatedStartTime below.
          const itemByName = new Map(groupItems.map(item => [item.name, item]));
          const valuePairs: Array<{ item: SouthConnectorItemEntity<SouthOPCItemSettings>; value: OIBusPointRecord }> = [];
          for (const value of content) {
            const item = itemByName.get(value.pointId);
            if (item) {
              valuePairs.push({ item, value });
            }
          }

          // applyCachingStrategy keeps its own in-call shadow up to date as entries are accepted, so
          // multiple points for the same pointId within one resampled/aggregate response batch
          // compare against each other correctly, not a stale pre-batch state.
          const cachedPairs = this.applyCachingStrategy(valuePairs, ({ item, value }) => ({
            item,
            value: value.value,
            timestamp: value.timestamp
          }));

          await this.addContent(
            { type: 'record-list', content: cachedPairs.map(({ value }) => value) },
            startRequest.toUTC().toISO(),
            cachedPairs.map(({ item }) => item)
          );
          const maxInstant = trackMaxInstant(values, startTime);
          if (maxInstant && maxInstant > startTime && (!updatedStartTime || maxInstant > updatedStartTime)) {
            updatedStartTime = maxInstant;
          }
          lastContent = cachedPairs.map(({ value }) => value);
        } else {
          this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
        }
      }
    } catch (error: unknown) {
      // The package never logs its own errors — see OpcConnection.read's doc comment — so this is
      // the only place a read failure's message actually reaches the logs. OPC/DCOM connections are
      // more prone to genuinely dropping than a typical DB/PI connection, so — matching the original
      // agent-based version's own resilience strategy — any read error here forces a reconnect rather
      // than assuming the connection is still good.
      this.logger.error(logCtx, `Error while querying the OPC server: ${getErrorMessage(error)}`);
      if (this.isRunAbandoned()) throw error;
      await this.disconnect();
      // Not when the connector is being stopped since: nothing would close the new connection
      if (!this.disconnecting && this.connector.enabled && !this.isRunCancelled()) {
        await this.connect();
      }
      throw error;
    }
    return { trackedInstant: updatedStartTime, value: lastContent.length > 0 ? lastContent[lastContent.length - 1] : null };
  }

  async disconnect(): Promise<void> {
    this.disconnecting = true;
    this.connectionAttempt++;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.connection) {
      const connection = this.connection;
      this.connection = null;
      const disconnectStart = DateTime.now().toMillis();
      try {
        await connection.disconnect();
        this.logger.info(`Disconnected from the OPC server in ${DateTime.now().toMillis() - disconnectStart} ms`);
      } catch (error) {
        this.logger.error(`Error while disconnecting from the OPC server: ${getErrorMessage(error)}`);
      }
    }
    await this.closeBrowseConnection();
    await super.disconnect();
    this.disconnecting = false;
  }
}

/**
 * Adds a record for each item of `nodes` and of their descendants (a recursive browse), unless one with the same id is
 * already recorded. `parentPath` is the names of the nodes from the root down to the parent of `nodes`, joined by "/".
 */
function collectItems(nodes: Array<OpcNode>, parentPath: string, records: Map<string, OIBusRecord>): void {
  for (const node of nodes) {
    const path = parentPath ? `${parentPath}/${node.name}` : node.name;
    if (node.isItem && !records.has(node.nodeId)) {
      records.set(node.nodeId, { id: node.nodeId, name: node.name, path, nodeId: node.nodeId });
    }
    collectItems(node.nodes, path, records);
  }
}

/** Each node of a recursive browse by its id, with the path of its parents - the first one met for a node met twice. */
function locateNodes(
  nodes: Array<OpcNode>,
  parentPath = '',
  located = new Map<string, { node: OpcNode; parentPath: string }>()
): Map<string, { node: OpcNode; parentPath: string }> {
  for (const node of nodes) {
    if (!located.has(node.nodeId)) {
      located.set(node.nodeId, { node, parentPath });
    }
    locateNodes(node.nodes, parentPath ? `${parentPath}/${node.name}` : node.name, located);
  }
  return located;
}

/**
 * Groups items by their (aggregate, resampling) pair, preserving each group's item order. A single
 * `read()` call only accepts one pair for the whole batch, so items with different pairs can't share
 * a call — same constraint the original agent-based version had (aggregate/resampling live at the
 * request level, not per-item, on both the old HTTP protocol and the new package's protocol).
 */
function groupByAggregateAndResampling(
  items: Array<SouthConnectorItemEntity<SouthOPCItemSettings>>
): Array<[Aggregate, Resampling, Array<SouthConnectorItemEntity<SouthOPCItemSettings>>]> {
  const groups = new Map<string, [Aggregate, Resampling, Array<SouthConnectorItemEntity<SouthOPCItemSettings>>]>();
  for (const item of items) {
    const resampling = item.settings.resampling ?? 'none';
    const key = `${item.settings.aggregate}\0${resampling}`;
    const existing = groups.get(key);
    if (existing) {
      existing[2].push(item);
    } else {
      groups.set(key, [item.settings.aggregate, resampling, [item]]);
    }
  }
  return Array.from(groups.values());
}

/**
 * The helper returns each value's `nodeId` as the exact OPC item id the read was issued for — OPC
 * Classic items are always exact references (never a mask, unlike PI's `piQuery`) — so mapping it
 * back to the item's own `name` is a plain lookup. A node read by several items gives a record to each.
 */
function toPointRecords(values: Array<OpcRawValue>, items: Array<SouthConnectorItemEntity<SouthOPCItemSettings>>): Array<OIBusPointRecord> {
  const namesByNodeId = new Map<string, Array<string>>();
  for (const item of items) {
    namesByNodeId.set(item.settings.nodeId, [...(namesByNodeId.get(item.settings.nodeId) ?? []), item.name]);
  }
  return values.flatMap(value =>
    (namesByNodeId.get(value.nodeId) ?? [value.nodeId]).map(pointId => ({
      pointId,
      timestamp: value.timestamp,
      value: value.value,
      quality: value.quality
    }))
  );
}

/**
 * Scans the raw values for the max timestamp found, bumped by 1ms — mirroring
 * OIBusAgentWindows/Web/OPC/OPCService.cs's own maxInstant handling, so the next incremental query's
 * start time (exclusive-by-convention here) doesn't re-fetch the same last value again.
 */
function trackMaxInstant(values: Array<OpcRawValue>, fallback: Instant): Instant | null {
  if (values.length === 0) return null;
  let max = fallback;
  for (const value of values) {
    if (value.timestamp > max) {
      max = value.timestamp;
    }
  }
  return DateTime.fromISO(max).plus({ milliseconds: 1 }).toUTC().toISO();
}

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord, OIBusRecord } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthPIItemSettings, SouthPISettings } from '../../../shared/model/connector/south-settings.model';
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
import type { AfAttributesResult, AfNode, PiConnection, PiPoint, PiPointValues, PiRequestOptions, PiValue } from './pi-loader';
import { loadPi } from './pi-loader';

/** Explore node of the PI Data Archive, whose children are its point sources */
const PI_NODE_ID = 'pi';
/** Explore node of the PI AF Server, whose children are its databases */
const AF_NODE_ID = 'af';
/** Explore nodes of the points of a point source whose name starts with a prefix: `pi-points:["<source>","<prefix>"]` */
const POINTS_NODE_PREFIX = 'pi-points:';
/** Explore node of a PI point: `pi-point:<name>` */
const POINT_NODE_PREFIX = 'pi-point:';
/** Explore node of a database, an element or an attribute of the PI AF Server: `af:<full AF path>` */
const AF_PATH_NODE_PREFIX = 'af:';

/** The most points an explore node lists: past it, its points are grouped by the next character of their name */
const MAX_EXPLORE_POINTS = 500;
/** The point attributes told of a point, in explore and discovery */
const POINT_ATTRIBUTES = ['descriptor', 'engunits', 'pointtype', 'pointsource'];
/** The wildcards of the point name and point source filters of PI */
const WILDCARDS = /[*?]/;
/** How long the point names of the point sources PI cannot filter on are kept, from the listing of the point sources */
const UNFILTERED_SOURCE_POINTS_TTL = 5 * 60_000;
/**
 * The errors of a connection lost, from `@oibus/pi`: closed, its helper process stopped or restarted (a new one does not
 * know the connection), or a request timed out (the helper still runs it)
 */
const CONNECTION_LOST = /^(Not connected|Connection is closed|PI helper )|timed out/;

/**
 * Class SouthPI - Read the recorded values of a PI Data Archive and send them to the cache as record-list content.
 *
 * Explore and discovery browse two trees: the points of the PI Data Archive, grouped by point source (and by the first
 * characters of their name when a point source has many), and the asset hierarchy of the PI AF Server, when there is one
 * (databases, elements and their attributes). Both give `point-id` items: an AF attribute with a PI Point data reference
 * is read through its PI point, named after the attribute's path on its PI AF Server. The attributes without one (formulas,
 * static values...) and the ones whose point is on another PI Data Archive are left out of discovery: the connector reads
 * the points of its own PI Data Archive only.
 *
 * Windows-only: reads go through `@oibus/pi` (https://github.com/OptimistikSAS/oibus-pi), a standalone package that
 * spawns and multiplexes a bundled .NET Framework helper process. The helper contains no AVEVA file: it loads the AF
 * SDK of the PI AF Client installed on the machine running OIBus, and connects to a PI Data Archive of its known servers
 * table (the default one when no server name is set) with the Windows account running OIBus. The package owns the
 * helper process; this class owns its connection and its reconnection policy (`retryInterval`).
 */
export default class SouthPI
  extends SouthConnector<SouthPISettings, SouthPIItemSettings>
  implements SouthHistoryQuery, SouthExplore, SouthConfigurationDiscovery
{
  private connection: PiConnection | null = null;
  // The connection explore and discovery browse with, being opened or opened (see `browse()`)
  private browseConnection: Promise<PiConnection> | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private disconnecting = false;
  // Changed by each connection and disconnection, so that a connection which ends once the connector is stopped is neither kept
  // nor retried
  private connectionAttempt = 0;
  // The point names of the point sources PI cannot filter on (none, or with a wildcard), found when listing the point
  // sources: exploring them level after level does not find all the points again (see `findSourcePoints()`)
  private unfilteredSourcePoints: { expiry: number; names: Map<string, Array<string>> } | null = null;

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

  override async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    const attempt = ++this.connectionAttempt;
    try {
      const connectStart = DateTime.now().toMillis();
      const connection = await this.openConnection();
      if (attempt !== this.connectionAttempt) {
        await connection.disconnect();
        return;
      }
      this.connection = connection;
      this.logger.info(`Connected to ${this.describe(this.connection)} in ${DateTime.now().toMillis() - connectStart} ms`);
      await super.connect();
    } catch (error: unknown) {
      // A connector not enabled is only connected to be explored (the engine starts the enabled ones): there is no
      // reconnect loop to drive, the failure is the caller's to tell
      if (!this.connector.enabled) {
        throw error;
      }
      if (attempt !== this.connectionAttempt) return;
      this.logger.error(
        `Error while connecting to the PI Data Archive. Reconnecting in ${this.connector.settings.retryInterval} ms. ${getErrorMessage(error)}`
      );
      // Guarded together (not just the reschedule): disconnect() resets `disconnecting` to false at its own end, so
      // calling it re-entrantly while an outer disconnect()/stop() is still in flight would cut that outer call's
      // "disconnecting" state short.
      if (!this.disconnecting && !this.reconnectTimeout) {
        await this.disconnect();
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    }
  }

  override async disconnect(): Promise<void> {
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
        this.logger.info(`Disconnected from the PI Data Archive in ${DateTime.now().toMillis() - disconnectStart} ms`);
      } catch (error: unknown) {
        this.logger.error(`Error while disconnecting from the PI Data Archive: ${getErrorMessage(error)}`);
      }
    }
    await this.closeBrowseConnection();
    await super.disconnect();
    this.disconnecting = false;
  }

  /**
   * A throwaway connection: a running connector's own connection is never touched by a connection test.
   */
  override async testConnection(): Promise<OIBusConnectionTestResult> {
    const connectStart = DateTime.now().toMillis();
    const connection = await this.openConnection();
    this.logger.info(`Connected to ${this.describe(connection)} in ${DateTime.now().toMillis() - connectStart} ms`);
    await connection.disconnect();
    const { name, version } = connection.info;
    return {
      items: [
        { key: 'Server', value: name },
        { key: 'Version', value: version }
      ].filter(item => item.value)
    };
  }

  /**
   * Uses a throwaway connection: a running connector's own connection is never touched by testing an item from the UI.
   * A point not found, a failed read or a query matching no point fails the test with its message, instead of showing no
   * values.
   */
  override async testItem(
    item: SouthConnectorItemEntity<SouthPIItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const connectStart = DateTime.now().toMillis();
    const connection = await this.openConnection();
    const connectionDuration = DateTime.now().toMillis() - connectStart;

    try {
      const queryStart = DateTime.now().toMillis();
      const { records, warnings } = await this.readRecords(
        connection,
        [item],
        testingSettings.history!.startTime,
        testingSettings.history!.endTime
      );
      if (warnings.length > 0) {
        throw new Error(warnings.join('\n'));
      }
      const queryDuration = DateTime.now().toMillis() - queryStart;
      return { result: { type: 'record-list', content: records }, connectionDuration, queryDuration };
    } finally {
      await connection.disconnect().catch((error: unknown) => {
        this.logger.error(`Error while disconnecting the test connection: ${getErrorMessage(error)}`);
      });
    }
  }

  /**
   * Browses one level at a time for the interactive explore feature. The root lists the PI Data Archive, and the PI AF
   * Server when one is set or the known servers table has a default one:
   * - the PI Data Archive lists its point sources, and a point source its points - grouped by the next character of their
   *   name, level after level, while there are more than `MAX_EXPLORE_POINTS`;
   * - the PI AF Server lists its databases, a database its root elements, an element its child elements then its
   *   attributes, an attribute its child attributes.
   */
  async explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    return await this.browse(async connection => {
      if (parentId === null) {
        return await this.exploreRoot(connection);
      }
      if (parentId === PI_NODE_ID) {
        return await this.explorePointSources(connection);
      }
      if (parentId.startsWith(POINTS_NODE_PREFIX)) {
        const { source, prefix } = parsePointsNodeId(parentId);
        return await this.explorePoints(connection, source, prefix);
      }
      if (parentId.startsWith(POINT_NODE_PREFIX)) {
        return [];
      }
      if (parentId === AF_NODE_ID) {
        return (await connection.afChildren(null, this.requestOptions)).map(toAfEntry);
      }
      if (parentId.startsWith(AF_PATH_NODE_PREFIX)) {
        return (await connection.afChildren(parentId.slice(AF_PATH_NODE_PREFIX.length), this.requestOptions)).map(toAfEntry);
      }
      throw new Error(`Unknown node "${parentId}"`);
    });
  }

  /**
   * Retrieve step of a Configuration Workflow run: one record per PI point under the nodes of `scope.nodeIds` (picked in
   * the Explore modal), or under `scope.rootNodeId`, or in the whole PI Data Archive and PI AF Server.
   *
   * A point gives a record named after the point. An AF attribute with a PI Point data reference gives a record named after
   * its path on its PI AF Server (`Database\Site\Pump 3|Flow`), with its PI point: the attributes without one (formulas, static
   * values...), whose point is not found, or whose point is on another PI Data Archive than the connector's are left out,
   * and logged. A point or an AF object picked that no longer exists fails the discovery.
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
    return await this.browse(async connection => {
      const records = new Map<string, OIBusRecord>();
      const pointNames: Array<string> = [];
      const afPaths: Array<string> = [];
      // The whole PI System: the PI AF Server is optional there, and one not reached is logged, not failing the discovery
      const wholeSystem = nodeIds === null;
      for (const nodeId of nodeIds ?? [PI_NODE_ID, ...((await this.findAfServer(connection)) ? [AF_NODE_ID] : [])]) {
        if (nodeId === PI_NODE_ID) {
          addPointRecords(records, await connection.findPoints({ attributes: POINT_ATTRIBUTES }, this.requestOptions));
        } else if (nodeId.startsWith(POINTS_NODE_PREFIX)) {
          const { source, prefix } = parsePointsNodeId(nodeId);
          addPointRecords(records, await this.findSourcePoints(connection, source, prefix, POINT_ATTRIBUTES));
        } else if (nodeId.startsWith(POINT_NODE_PREFIX)) {
          pointNames.push(nodeId.slice(POINT_NODE_PREFIX.length));
        } else if (nodeId === AF_NODE_ID) {
          afPaths.push('');
        } else if (nodeId.startsWith(AF_PATH_NODE_PREFIX)) {
          afPaths.push(nodeId.slice(AF_PATH_NODE_PREFIX.length));
        } else {
          throw new Error(`Unknown node "${nodeId}"`);
        }
      }

      if (pointNames.length > 0) {
        const points = await connection.findPoints({ names: pointNames, attributes: POINT_ATTRIBUTES }, this.requestOptions);
        const found = new Set(points.map(point => point.name.toUpperCase()));
        const notFound = pointNames.filter(name => !found.has(name.toUpperCase()));
        if (notFound.length > 0) {
          throw new Error(`PI points not found: ${notFound.join(', ')}`);
        }
        addPointRecords(records, points);
      }

      if (afPaths.length > 0) {
        let result: AfAttributesResult;
        try {
          result = await connection.afAttributes(afPaths, this.requestOptions);
        } catch (error: unknown) {
          if (!wholeSystem) {
            throw error;
          }
          this.logger.warn(`The PI AF Server could not be browsed, its attributes are left out: ${getErrorMessage(error)}`);
          result = { attributes: [], unresolved: [], errors: [] };
        }
        if (result.errors.length > 0) {
          const errors = result.errors.map(({ path, error }) => (!path || error.includes(path) ? error : `${path}: ${error}`)).join('\n');
          if (!wholeSystem) {
            throw new Error(errors);
          }
          this.logger.warn(`Parts of the PI AF Server could not be browsed, their attributes are left out: ${errors}`);
        }
        if (result.unresolved.length > 0) {
          this.logger.warn(`AF attributes left out, their PI point not being found: ${someOf(result.unresolved)}`);
        }
        const serverName = connection.info.name.toUpperCase();
        const otherServer: Array<string> = [];
        for (const attribute of result.attributes) {
          if (!attribute.piPoint) {
            continue;
          }
          if (attribute.piPoint.server && attribute.piPoint.server.toUpperCase() !== serverName) {
            otherServer.push(attribute.path);
            continue;
          }
          if (!records.has(attribute.path)) {
            records.set(
              attribute.path,
              compact({
                id: attribute.path,
                name: pathOnServer(attribute.path),
                path: attribute.path,
                piPoint: attribute.piPoint.name,
                description: attribute.description,
                unit: attribute.unit,
                type: attribute.valueType
              })
            );
          }
        }
        if (otherServer.length > 0) {
          this.logger.warn(
            `AF attributes left out, their PI point being on another PI Data Archive than ${connection.info.name}: ${someOf(otherServer)}`
          );
        }
      }
      return Array.from(records.values());
    });
  }

  private async exploreRoot(connection: PiConnection): Promise<Array<SouthConnectorExploreEntry>> {
    const { name, version } = connection.info;
    const entries: Array<SouthConnectorExploreEntry> = [
      { id: PI_NODE_ID, name, metadata: compact({ type: 'PI Data Archive', version }), hasChildren: true }
    ];
    const afServer = await this.findAfServer(connection);
    if (afServer) {
      entries.push({ id: AF_NODE_ID, name: afServer, metadata: { type: 'PI AF Server' }, hasChildren: true });
    }
    return entries;
  }

  /**
   * The name of the PI AF Server to browse: the one set - even when the known servers table does not have it, browsing it
   * then tells why - or else the default one of the known servers table, when there is one (many sites have none).
   */
  private async findAfServer(connection: PiConnection): Promise<string | null> {
    const afServerName = this.connector.settings.afServerName?.trim();
    if (afServerName) {
      return afServerName;
    }
    try {
      return (await connection.afServer())?.name ?? null;
    } catch (error: unknown) {
      this.logger.warn(`Could not look for the default PI AF Server: ${getErrorMessage(error)}`);
      return null;
    }
  }

  /** The point sources of the PI Data Archive, with how many points each has. Finds all the points: it takes time on a large one. */
  private async explorePointSources(connection: PiConnection): Promise<Array<SouthConnectorExploreEntry>> {
    const counts = new Map<string, number>();
    const unfiltered = new Map<string, Array<string>>();
    for (const point of await connection.findPoints({ attributes: ['pointsource'] }, this.requestOptions)) {
      const source = point.attributes.pointsource ?? '';
      counts.set(source, (counts.get(source) ?? 0) + 1);
      if (!isFilterableSource(source)) {
        unfiltered.set(source, [...(unfiltered.get(source) ?? []), point.name]);
      }
    }
    this.unfilteredSourcePoints = { expiry: Date.now() + UNFILTERED_SOURCE_POINTS_TTL, names: unfiltered };
    return Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([source, count]) => ({
        id: pointsNodeId(source, ''),
        name: source || '(no point source)',
        metadata: { type: 'Point source', points: count },
        hasChildren: true
      }));
  }

  /**
   * The points of a point source whose name starts with a prefix: the points themselves when there are at most
   * `MAX_EXPLORE_POINTS`, or else groups of points by the next character of their name (PI point names are not
   * case-sensitive: in upper case).
   */
  private async explorePoints(connection: PiConnection, source: string, prefix: string): Promise<Array<SouthConnectorExploreEntry>> {
    const names = (await this.findSourcePoints(connection, source, prefix, [])).map(point => point.name);
    if (names.length <= MAX_EXPLORE_POINTS) {
      const points = names.length > 0 ? await connection.findPoints({ names, attributes: POINT_ATTRIBUTES }, this.requestOptions) : [];
      return points.sort((a, b) => a.name.localeCompare(b.name)).map(toPointEntry);
    }

    const groups = new Map<string, number>();
    const prefixPoints: Array<string> = [];
    for (const name of names) {
      if (name.length === prefix.length) {
        prefixPoints.push(name);
        continue;
      }
      const group = name.slice(0, prefix.length + 1).toUpperCase();
      groups.set(group, (groups.get(group) ?? 0) + 1);
    }
    const points =
      prefixPoints.length > 0
        ? await connection.findPoints({ names: prefixPoints, attributes: POINT_ATTRIBUTES }, this.requestOptions)
        : [];
    return [
      ...points.map(toPointEntry),
      ...Array.from(groups.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([group, count]) => ({
          id: pointsNodeId(source, group),
          name: `${group}*`,
          metadata: { type: 'Point group', points: count },
          hasChildren: true
        }))
    ];
  }

  /**
   * The points of a point source whose name starts with a prefix (not case-sensitive), with the point attributes asked.
   * PI filters them with wildcards: a point source or a prefix holding one is matched here instead.
   *
   * PI cannot filter on no point source, nor on one holding a wildcard: the points of such a source are found among all
   * the points of the PI Data Archive. Explore, which asks for no attribute, takes their names from the listing of the
   * point sources, kept a few minutes, rather than finding all the points again at each level; discovery always asks PI.
   */
  private async findSourcePoints(
    connection: PiConnection,
    source: string,
    prefix: string,
    attributes: Array<string>
  ): Promise<Array<PiPoint>> {
    const upperPrefix = prefix.toUpperCase();
    const cached = attributes.length === 0 && !isFilterableSource(source) ? this.cachedSourcePoints(source) : null;
    if (cached) {
      return cached.filter(name => name.toUpperCase().startsWith(upperPrefix)).map(name => ({ name, attributes: { pointsource: source } }));
    }
    const points = await connection.findPoints(
      {
        nameFilter: prefix && !WILDCARDS.test(prefix) ? `${prefix}*` : '*',
        sourceFilter: isFilterableSource(source) ? source : '*',
        attributes: Array.from(new Set(['pointsource', ...attributes]))
      },
      this.requestOptions
    );
    return points.filter(point => (point.attributes.pointsource ?? '') === source && point.name.toUpperCase().startsWith(upperPrefix));
  }

  /** The point names of a point source PI cannot filter on, from the last listing of the point sources if recent enough */
  private cachedSourcePoints(source: string): Array<string> | null {
    if (!this.unfilteredSourcePoints || this.unfilteredSourcePoints.expiry < Date.now()) {
      this.unfilteredSourcePoints = null;
      return null;
    }
    return this.unfilteredSourcePoints.names.get(source) ?? null;
  }

  /**
   * Browses with a connection of its own, never the one of an enabled connector: the helper runs the requests of a
   * connection one after the other, so an explore would wait for the history query in progress, and a discovery walking a
   * large AF hierarchy would hold back the scheduled reads. A connector not enabled (connected to be explored) reads
   * nothing: its connection is used when it has one.
   *
   * That connection is opened at the first browse - once, the browses started meanwhile waiting for it - and kept for the
   * next ones (an explore session expands one level at a time). It is dropped when a browse finds it lost (the helper
   * stopped, a timeout), so that the next one opens a new one, but not when a browse fails on what it asked (a node no
   * longer found): the browses running alongside keep it. It is closed with the connector, and none is opened while the
   * connector disconnects, as nothing would close it.
   */
  private async browse<T>(run: (connection: PiConnection) => Promise<T>): Promise<T> {
    if (this.connection && !this.connector.enabled) {
      const connection = this.connection;
      try {
        return await run(connection);
      } catch (error: unknown) {
        // Lost for good: the next browse opens a connection of its own
        if (this.connection === connection && isConnectionLost(error)) {
          this.connection = null;
          await connection.disconnect();
        }
        throw error;
      }
    }
    if (this.disconnecting) {
      throw toExploreError(new Error('The connector is disconnecting'), 'connection');
    }
    if (!this.browseConnection) {
      this.browseConnection = this.openBrowseConnection();
    }
    const opening = this.browseConnection;
    let connection: PiConnection;
    try {
      connection = await opening;
    } catch (error: unknown) {
      if (this.browseConnection === opening) {
        this.browseConnection = null;
      }
      throw toExploreError(error, 'connection');
    }
    try {
      return await run(connection);
    } catch (error: unknown) {
      if (this.browseConnection === opening && isConnectionLost(error)) {
        await this.closeBrowseConnection();
      }
      throw error;
    }
  }

  // Async, so that openConnection() failing at once (no PI library) rejects like a connection failure
  private async openBrowseConnection(): Promise<PiConnection> {
    return await this.openConnection();
  }

  private async closeBrowseConnection(): Promise<void> {
    if (!this.browseConnection) {
      return;
    }
    const opening = this.browseConnection;
    this.browseConnection = null;
    this.unfilteredSourcePoints = null;
    let connection: PiConnection;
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

  /**
   * Reads the recorded values of the items between startTime and endTime (both included) and sends them to the cache
   * as record-list content.
   *
   * The helper connects a PI Data Archive that dropped the connection again by itself. A read that finds the connection
   * to the helper lost (it stopped, or the read timed out) opens a new one: the next reads would all fail otherwise.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthPIItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: OIBusPointRecord | null }> {
    if (!this.connection) {
      throw new Error('Not connected to the PI Data Archive');
    }
    const logCtx = workUnitLogCtx(items);
    this.logger.debug(logCtx, `Requesting ${items.length} items between ${startTime} and ${endTime}`);

    const startRequest = DateTime.now();
    const connection = this.connection;
    let result: Awaited<ReturnType<typeof this.readRecords>>;
    try {
      result = await this.readRecords(connection, items, startTime, endTime);
    } catch (error: unknown) {
      // Not when the connector was stopped, or connected again, in the meantime: the connection is not this read's any more
      if (isConnectionLost(error) && this.connection === connection && !this.isRunAbandoned()) {
        this.logger.warn(logCtx, `Connection to the PI Data Archive lost, connecting again: ${getErrorMessage(error)}`);
        await this.disconnect();
        // Not when the connector is being stopped since: nothing would close the new connection
        if (!this.disconnecting && this.connector.enabled && !this.isRunCancelled()) {
          await this.connect();
        }
      }
      throw error;
    }
    const { records, maxInstant, warnings } = result;
    for (const warning of warnings) {
      this.logger.warn(logCtx, warning);
    }
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

    if (records.length > 0) {
      this.logger.debug(logCtx, `Found ${records.length} results for ${items.length} items in ${requestDuration} ms`);
      await this.addContent({ type: 'record-list', content: records }, startRequest.toUTC().toISO(), items);
    } else {
      this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
    }

    // The values of the end of the time range are included: the next query starts just after the last value
    const trackedInstant = maxInstant ? DateTime.fromISO(maxInstant, { zone: 'utc' }).plus({ milliseconds: 1 }).toISO()! : null;
    return {
      trackedInstant: trackedInstant && trackedInstant > startTime ? trackedInstant : null,
      value: records.length > 0 ? records[records.length - 1] : null
    };
  }

  /**
   * Reads the values of the items in one call: the `point-id` items by point name, their records named after the item;
   * the `point-query` items by PI point query, their records named after each point found. Each item can have a value
   * filter, applied by the PI Data Archive. The points not found, the failed reads and the queries matching no point
   * are returned as warnings, the other values are kept.
   */
  private async readRecords(
    connection: PiConnection,
    items: Array<SouthConnectorItemEntity<SouthPIItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ records: Array<OIBusPointRecord>; maxInstant: Instant | null; warnings: Array<string> }> {
    const pointItems = items.filter(item => item.settings.type === 'point-id' && item.settings.piPoint);
    const queryItems = items.filter(item => item.settings.type === 'point-query' && item.settings.piQuery);
    const points = distinctRequests(
      pointItems.map(item => ({ name: item.settings.piPoint!, ...filterOf(item) })),
      point => point.name
    );
    const queries = distinctRequests(
      queryItems.map(item => ({ query: item.settings.piQuery!, ...filterOf(item) })),
      query => query.query
    );

    const result = await connection.recordedValues(startTime, endTime, { points, queries }, this.requestOptions);

    const warnings: Array<string> = [];
    if (result.notFound.length > 0) {
      warnings.push(`PI points not found: ${result.notFound.join(', ')}`);
    }
    for (const pointsError of result.pointsErrors) {
      warnings.push(
        `Error with the query of ${pointsError.names.length} items${pointsError.filter ? ` filtered by "${pointsError.filter}"` : ''}. ${pointsError.error}`
      );
    }
    const records: Array<OIBusPointRecord> = [];
    let maxInstant: Instant | null = null;
    const addRecords = (pointId: string, values: PiPointValues['values']) => {
      for (const { timestamp, value } of values) {
        records.push({ pointId, timestamp, value: toRecordValue(value) });
        if (!maxInstant || timestamp > maxInstant) {
          maxInstant = timestamp;
        }
      }
    };
    for (const pointValues of result.points) {
      const matchingItems = pointItems.filter(
        item => item.settings.piPoint === pointValues.name && filterOf(item).filter === pointValues.filter
      );
      for (const item of matchingItems) {
        addRecords(item.name, pointValues.values);
      }
    }
    for (const queryValues of result.queries) {
      const names = queryItems
        .filter(item => item.settings.piQuery === queryValues.query && filterOf(item).filter === queryValues.filter)
        .map(item => item.name)
        .join(', ');
      if (queryValues.error) {
        warnings.push(`Error with the query of item ${names}. ${queryValues.error}`);
      } else if (queryValues.points.length === 0) {
        // The driver returns every point a query matches, even one without values in the time range
        warnings.push(`No PI point matches the query "${queryValues.query}" of item ${names}`);
      }
      for (const pointValues of queryValues.points) {
        addRecords(pointValues.point, pointValues.values);
      }
    }
    return { records, maxInstant, warnings };
  }

  /**
   * `@oibus/pi` is an optional, Windows-only dependency (see pi-loader.ts): it is not installed on other platforms,
   * where any connection attempt fails here.
   */
  private openConnection(): Promise<PiConnection> {
    const pi = loadPi();
    if (!pi) {
      throw new Error('PI library not available: the PI south connector only runs on Windows');
    }
    const serverName = this.connector.settings.serverName?.trim();
    this.logger.debug(serverName ? `Connecting to the PI Data Archive "${serverName}"` : 'Connecting to the default PI Data Archive');
    return pi.PiConnection.connect({
      serverName: serverName || undefined,
      connectionTimeout: this.connector.settings.connectionTimeout,
      afServerName: this.connector.settings.afServerName?.trim() || undefined
    });
  }

  /** The read timeout is how long PI may go without giving anything: a long request goes on as long as it does */
  private get requestOptions(): PiRequestOptions {
    return { stallTimeout: this.connector.settings.readTimeout };
  }

  private describe(connection: PiConnection): string {
    const { name, version } = connection.info;
    return `the PI Data Archive ${name}${version ? ` (version ${version})` : ''}`;
  }
}

const AF_NODE_TYPES: Record<AfNode['kind'], string> = { database: 'Database', element: 'Element', attribute: 'Attribute' };

/** Whether PI can filter the points of a point source by its name: not when it has none, or holds a wildcard */
function isFilterableSource(source: string): boolean {
  return source !== '' && !WILDCARDS.test(source);
}

function isConnectionLost(error: unknown): boolean {
  return CONNECTION_LOST.test(getErrorMessage(error));
}

function pointsNodeId(source: string, prefix: string): string {
  return `${POINTS_NODE_PREFIX}${JSON.stringify([source, prefix])}`;
}

function parsePointsNodeId(nodeId: string): { source: string; prefix: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(nodeId.slice(POINTS_NODE_PREFIX.length));
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || parsed.some(part => typeof part !== 'string')) {
    throw new Error(`Unknown node "${nodeId}"`);
  }
  return { source: parsed[0], prefix: parsed[1] };
}

function toPointEntry(point: PiPoint): SouthConnectorExploreEntry {
  return {
    id: `${POINT_NODE_PREFIX}${point.name}`,
    name: point.name,
    metadata: compact({
      type: 'PI point',
      description: point.attributes.descriptor,
      unit: point.attributes.engunits,
      dataType: point.attributes.pointtype,
      pointSource: point.attributes.pointsource
    }),
    hasChildren: false
  };
}

function toAfEntry(node: AfNode): SouthConnectorExploreEntry {
  return {
    id: `${AF_PATH_NODE_PREFIX}${node.path}`,
    name: node.name,
    metadata: compact({
      type: AF_NODE_TYPES[node.kind],
      description: node.description,
      template: node.template,
      unit: node.unit,
      dataType: node.valueType,
      dataReference: node.dataReference,
      piPoint: node.piPoint?.name,
      excluded: node.excluded
    }),
    hasChildren: node.hasChildren
  };
}

/** Adds a record per point, unless one with the same id (the point name) is already recorded */
function addPointRecords(records: Map<string, OIBusRecord>, points: Array<PiPoint>): void {
  for (const point of points) {
    if (!records.has(point.name)) {
      records.set(
        point.name,
        compact({
          id: point.name,
          name: point.name,
          piPoint: point.name,
          description: point.attributes.descriptor,
          unit: point.attributes.engunits,
          type: point.attributes.pointtype,
          pointSource: point.attributes.pointsource
        })
      );
    }
  }
}

/**
 * `\\AFSERVER\Database\Site\Pump 3|Flow` -> `Database\Site\Pump 3|Flow`: the path of an AF attribute on its PI AF Server,
 * unique there (the same element path can be found in several databases)
 */
function pathOnServer(path: string): string {
  const match = /^\\\\[^\\]+\\(.+)$/.exec(path);
  return match ? match[1] : path;
}

/** The fields with a value: the missing and empty ones are left out */
function compact<T extends string | number | boolean>(fields: Record<string, T | undefined>): Record<string, T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== '')) as Record<string, T>;
}

/** The first items of a list, and how many others there are, for a log */
function someOf(items: Array<string>, count = 10): string {
  return items.length > count ? `${items.slice(0, count).join(', ')} and ${items.length - count} more` : items.join(', ');
}

/** Numbers and strings are kept; a missing value gives an empty string and a boolean its string */
function toRecordValue(value: PiValue): string | number {
  if (value === null) return '';
  return typeof value === 'boolean' ? String(value) : value;
}

/** The value filter of an item, trimmed, when set */
function filterOf(item: SouthConnectorItemEntity<SouthPIItemSettings>): { filter?: string } {
  const filter = item.settings.valueFilter?.trim();
  return filter ? { filter } : {};
}

/** The requests without duplicates: a same point or query is read once per filter */
function distinctRequests<T extends { filter?: string }>(requests: Array<T>, key: (request: T) => string): Array<T> {
  const seen = new Set<string>();
  return requests.filter(request => {
    const id = `${key(request)}\0${request.filter ?? ''}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

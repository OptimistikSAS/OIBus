import { DateTime } from 'luxon';
import type {
  ClientMonitoredItem,
  ClientSession,
  ClientSubscription,
  DataValue,
  LocalizedText,
  NodeId,
  ReferenceDescription,
  StatusCode
} from 'node-opcua';
import {
  accessLevelFlagToString,
  AttributeIds,
  BrowseDirection,
  DataTypeIds,
  MessageSecurityMode,
  NodeClass,
  OPCUAClient,
  readOperationLimits,
  ReferenceTypeIds,
  resolveNodeId,
  StatusCodes,
  TimestampsToReturn,
  UserTokenType
} from 'node-opcua';
import type { EUInformation, HistoryDataOptions, HistoryReadValueIdOptions, Range } from 'node-opcua-types';

import type { OIBusContent, OIBusPointRecord, OIBusRecord } from '../../../shared/model/common/content.model';
import type { Aggregate, Instant, Resampling } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthOPCUAItemSettings, SouthOPCUASettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type {
  SouthConnectorExploreEntry,
  SouthConnectorItemQueryResult,
  SouthConnectorItemTestingSettings
} from '../../../shared/model/domain/south-connector.model';

import HistoryQueryStoppedError from '../../engine/history-query-stopped-error';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { getItemCachingSettings, shouldCacheValue } from '../../service/south-caching-strategy.service';
import { getErrorMessage, workUnitLogCtx } from '../../service/utils';
import {
  createOPCUASession,
  createSessionConfigs,
  getHistoryReadRequest,
  getTimestamp,
  logMessages,
  logOPCUASecurityWarnings,
  OPCUAServerTrust,
  parseOPCUAValue,
  toOPCUASessionError
} from '../../service/utils-opcua';
import SouthConnector from '../south-connector';
import type { SouthConfigurationDiscovery, SouthDirectQuery, SouthExplore, SouthHistoryQuery, SouthSubscription } from '../south-interface';

// OPC-UA status codes that indicate a device/PLC-level failure. The OPC-UA session
// itself is still alive — only the device behind the server is unreachable. Do NOT
// disconnect the session for these; other groups reading from healthy devices can
// continue without a full reconnect cycle.
// Contrast with session-breaking codes (BadSessionClosed, BadSecureChannelClosed, …)
// and raw Node.js network errors (ECONNRESET, socket hang up) which are NOT in this
// set and therefore still trigger a disconnect + reconnect.
const DEVICE_ERROR_CODES = [
  'BadCommunicationError',
  'BadNoCommunication',
  'BadNotConnected',
  'BadDeviceFailure',
  'BadOutOfService',
  'BadTimeout'
];

// node-opcua's own secure-channel-layer request timeout — thrown by
// node-opcua-secure-channel's client_secure_channel_layer.js when the server never answers a single
// ReadRequest/HistoryReadRequest within the configured timeout — is functionally the same event as our
// own synthetic "BadTimeout" above: the server accepted the request but never replied, typically because
// it is itself stuck waiting on an unreachable device (e.g. Kepware polling a disconnected PLC). It just
// surfaces as plain wording instead of a Bad* status code, so it needs its own pattern match. Left
// unmatched, this device-level timeout used to be treated as a session-breaking error: it triggered a
// full reconnect that tore down the shared session for every other, healthy device on the same server.
const DEVICE_ERROR_MESSAGE_PATTERNS = [/Transaction has timed out/];

const MAX_CONCURRENT_MONITORED_ITEM_REQUESTS = 20;
// Beyond this number of items failing one after the other, each requested alone, the server is not requested for the next ones
const MAX_CONSECUTIVE_MONITORED_ITEM_FAILURES = 3;

function isDeviceError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    DEVICE_ERROR_CODES.some(code => error.message.includes(code)) ||
    DEVICE_ERROR_MESSAGE_PATTERNS.some(pattern => pattern.test(error.message))
  );
}

// OPC-UA status codes / errors meaning the session itself is no longer usable. When these
// happen during an interactive explore, the caller must restart the exploration.
const SESSION_ERROR_CODES = [
  'BadSessionIdInvalid',
  'BadSessionClosed',
  'BadSessionNotActivated',
  'BadSecureChannelClosed',
  'BadServerNotConnected'
];

function isSessionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return SESSION_ERROR_CODES.some(code => error.message.includes(code));
}

/**
 * Class SouthOPCUA - Connect to an OPCUA server
 */
// Fallback batch size for a multi-node read/browse when the server doesn't advertise a limit of its own
// (ServerCapabilities.OperationLimits), or advertises 0 - which the spec defines as "no limit", but
// even an unlimited server still caps the size of a single message, so a whole large level is never
// sent in one request regardless.
const DEFAULT_MAX_NODES_PER_REQUEST = 1000;

// The subscription lifetime, as a multiple of its keep alive period (the OPC UA specification requires at least 3)
const SUBSCRIPTION_LIFETIME_FACTOR = 10;

interface OperationLimits {
  maxNodesPerRead: number;
  maxNodesPerBrowse: number;
}

// The nodes a path stops at: the display names of a node's path start under the Objects folder, like the explore tree
const ADDRESS_SPACE_ROOTS = new Set(['ns=0;i=84', 'ns=0;i=85']);
// How many parents are looked up at most for a node's path - a guard against a server with an endless hierarchy
const MAX_PATH_DEPTH = 64;

/** A Variable node whose metadata is read: by its node id, and its display name for logs. */
interface VariableNode {
  nodeId: string;
  displayName: string;
}

function toVariableNodes(references: Array<ReferenceDescription>): Array<VariableNode> {
  return references
    .filter(reference => reference.nodeClass === NodeClass.Variable)
    .map(reference => ({ nodeId: reference.nodeId.toString(), displayName: reference.displayName?.text ?? reference.nodeId.toString() }));
}

/** Static (and, for explore, live) metadata read for one Variable - every field optional, since servers
 *  only expose what their information model declares (e.g. no unit/range on a plain BaseDataVariable).
 *  In the order the explore tree shows them. */
interface VariableMetadata {
  value?: string;
  description?: string;
  unit?: string;
  min?: number;
  max?: number;
  dataType?: string;
  typeDefinition?: string;
  accessLevel?: string;
  historizing?: boolean;
  minimumSamplingInterval?: number;
}

const VARIABLE_METADATA_KEYS: Array<keyof VariableMetadata> = [
  'value',
  'description',
  'unit',
  'min',
  'max',
  'dataType',
  'typeDefinition',
  'accessLevel',
  'historizing',
  'minimumSamplingInterval'
];

/** The name of a standard data type (`Double`, `UtcTime`...), the node id of one a server defines. */
function toDataTypeName(dataType: NodeId): string {
  // DataTypeIds is a numeric enum: indexed by a value, it gives its name
  return (dataType.namespace === 0 && typeof dataType.value === 'number' && DataTypeIds[dataType.value]) || dataType.toString();
}

const DISCOVERY_SESSION_EXPIRED = 'OPC UA discovery session expired, please restart the configuration workflow run';

function isReferenceType(referenceTypeId: NodeId | undefined, id: number): boolean {
  return referenceTypeId?.namespace === 0 && referenceTypeId.value === id;
}

/** A node's path, from its parents' path and its name */
function joinPath(parentPath: string, name: string): string {
  return parentPath ? `${parentPath}/${name}` : name;
}

/**
 * Sends `items` through `request` in consecutive chunks of at most `chunkSize`, concatenating the results
 * in the original order. Chunks run sequentially rather than in parallel: the point is to stay within
 * what the server accepts per request, and node-opcua itself warns against flooding one session with
 * simultaneous requests.
 */
export async function requestInChunks<T, R>(items: Array<T>, chunkSize: number, request: (chunk: Array<T>) => Promise<Array<R>>) {
  const results: Array<R> = [];
  for (let start = 0; start < items.length; start += chunkSize) {
    results.push(...(await request(items.slice(start, start + chunkSize))));
  }
  return results;
}

export default class SouthOPCUA
  extends SouthConnector<SouthOPCUASettings, SouthOPCUAItemSettings>
  implements SouthHistoryQuery, SouthDirectQuery, SouthSubscription, SouthExplore, SouthConfigurationDiscovery
{
  private disconnecting = false;
  private monitoredItems = new Map<string, ClientMonitoredItem>();
  private subscription: ClientSubscription | null = null;
  private flushTimeout: NodeJS.Timeout | null = null;
  private subscriptionWatchdog: NodeJS.Timeout | null = null;
  private bufferedValues: Array<{
    item: SouthConnectorItemEntity<SouthOPCUAItemSettings>;
    timestamp: Instant;
    value: number | string;
    quality: string;
  }> = [];
  // In-memory shadow of the last *cached* value per item for subscription-mode items, keyed by
  // item id. The subscription handler fires far more often than the flush cycle, so caching
  // strategy decisions can't afford a database read per event: this shadow is hydrated once from
  // `south_item_cache` (via getItemsLastValues) whenever subscribe() (re)registers items — never
  // created empty — and kept up to date optimistically at push time so it stays correct across
  // several changed-events between flush cycles. The database row itself (the durable "last
  // cached" state, e.g. for maxCachingInterval to survive a restart) is only written in
  // flushMessages(), via saveItemsLastValues, once a value has actually made it into addContent.
  private lastCachedValuesByItem = new Map<string, { value: unknown; instant: Instant }>();
  // Single persistent session shared by ad hoc DA/HA queries (directQuery/historyQuery) and, when
  // this connector has subscription-mode items, the OPC-UA subscription itself (see subscribe()).
  // One physical session — rather than a pool sized to getMaxParallelRun() plus a second dedicated
  // subscription session — because some OPC-UA servers (especially PLC-embedded ones) cap
  // concurrent sessions per client at a low number, sometimes exactly 1. A single ClientSession
  // already supports safely overlapping concurrent requests, so nothing is lost by sharing it.
  private session: ClientSession | null = null;
  // The opening of this session in progress, shared by the connection and the explorations (see openSession())
  private sessionOpening: Promise<ClientSession> | null = null;
  // Settled once the previous session is closed: the next one is opened afterwards
  private sessionClosed: Promise<void> = Promise.resolve();
  // Aborted, and replaced, at each disconnection: a connection or a reconnection started before it must not go on
  private connection = new AbortController();
  // Read once per session (a reconnect may land on a differently configured server), lazily - only
  // multi-node explore/discovery requests need it. Keyed by the session object itself, so a new session
  // naturally re-reads it without any reset bookkeeping in connect()/disconnect().
  private operationLimits = new WeakMap<ClientSession, Promise<OperationLimits>>();
  private reconnectTimeout: NodeJS.Timeout | null = null;

  private readonly certificateService: CertificateService;

  constructor(
    connector: SouthConnectorEntity<SouthOPCUASettings, SouthOPCUAItemSettings>,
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
    this.certificateService = certificateService;
    this.opcuaServerTrust = new OPCUAServerTrust(
      () => this.connector.settings,
      () => this.formServerIdentity,
      this.certificateService,
      this.serverIdentityVerifier
    );
  }

  /** The validation of the certificate of the server (see `OPCUAServerTrust`) */
  private readonly opcuaServerTrust: OPCUAServerTrust;

  override async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
    const { signal } = this.connection;
    // Opened by an exploration since the disconnection: replaced, as it may be lost without the connector being told
    this.releaseSession();
    try {
      await this.openSession();
      if (signal.aborted) {
        return;
      }
      // the connection of the connector only, not the sessions of explore
      logOPCUASecurityWarnings(this.connector.settings, this.logger);
      await super.connect();
    } catch (error: unknown) {
      // Disconnected while connecting: this connection did not fail, and must not start another one
      if (signal.aborted) {
        return;
      }
      this.logger.error(`Error while connecting to the OPC UA server: ${getErrorMessage(error)}`);
      // Wrap disconnect() so that its errors do not escape the catch block. If they did, connect()
      // would itself reject — and since connect() is invoked from setTimeout, that
      // rejection would be unhandled and kill the Node.js process silently.
      const disconnected = this.disconnect();
      const { signal: reconnectionSignal } = this.connection;
      try {
        await disconnected;
      } catch (disconnectError: unknown) {
        this.logger.error(`Error while disconnecting after failed connect: ${getErrorMessage(disconnectError)}`);
      }
      this.scheduleReconnect(reconnectionSignal);
    }
  }

  /**
   * The session of the connector: the current one, the one being opened, or a new one. There is never more than one, as the
   * server may refuse a second one. Fails when the connector is disconnected in the meantime: the session is then closed.
   */
  private openSession(): Promise<ClientSession> {
    if (this.session) {
      return Promise.resolve(this.session);
    }
    if (!this.sessionOpening) {
      const { signal } = this.connection;
      const opening = this.createSharedSession(signal).finally(() => {
        // Otherwise a disconnection has already reset it, and another opening may be in progress
        if (!signal.aborted) {
          this.sessionOpening = null;
        }
      });
      this.sessionOpening = opening;
    }
    return this.sessionOpening;
  }

  private async createSharedSession(signal: AbortSignal): Promise<ClientSession> {
    await this.sessionClosed;
    signal.throwIfAborted();
    const session = await this.createSession();
    if (signal.aborted) {
      await this.closeSession(null, session);
      throw signal.reason;
    }
    this.session = session;
    return session;
  }

  /** Schedule a reconnection, unless the connector was disconnected again since `signal` was read */
  private scheduleReconnect(signal: AbortSignal): void {
    // A server not trusted is not reconnected to: trusting its identity restarts the connector
    if (!signal.aborted && this.connector.enabled && !this.isServerNotTrusted()) {
      this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
    }
  }

  override async disconnect(): Promise<void> {
    this.disconnecting = true;
    this.connection.abort(new Error('OPC UA South connector disconnected'));
    this.connection = new AbortController();
    this.sessionOpening = null;
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    this.releaseSession();
    await this.sessionClosed;

    await super.disconnect();
    this.disconnecting = false;
  }

  /** Detach the current session and its subscription, then close them (see `sessionClosed`): they are never closed twice */
  private releaseSession(): void {
    this.clearSubscriptionWatchdog();
    this.monitoredItems.clear();
    if (this.subscription || this.session) {
      this.sessionClosed = this.closeSession(this.subscription, this.session);
      this.subscription = null;
      this.session = null;
    }
  }

  /** Close a session and its subscription. Never rejects: the connection may already be lost */
  private async closeSession(subscription: ClientSubscription | null, session: ClientSession | null): Promise<void> {
    if (subscription) {
      try {
        await subscription.terminate();
      } catch (error: unknown) {
        this.logger.error(`Error terminating OPC UA subscription: ${getErrorMessage(error)}`);
      }
    }
    if (session) {
      const disconnectStart = DateTime.now().toMillis();
      try {
        await session.close();
        this.logger.info(
          `Disconnected from OPCUA server ${this.connector.settings.url} in ${DateTime.now().toMillis() - disconnectStart} ms`
        );
      } catch (error: unknown) {
        this.logger.error(`Error closing OPC UA session: ${getErrorMessage(error)}`);
      }
    }
  }

  /** Concurrency ceiling for this connector — see SouthConnector.getMaxParallelRun(). All
   * concurrent work-units pipeline their requests over the single shared OPC-UA session (see
   * `session` above), which safely supports overlapping in-flight requests; this ceiling just
   * bounds how many requests get pipelined at once so a burst of triggers can't flood one
   * device/session. */
  protected override getMaxParallelRun(): number {
    const CEILING = 32;
    return Math.max(1, Math.min(this.connector.settings.maxParallelRun ?? 1, CEILING));
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.opcuaServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates against the certificate trusted (see `OPCUAServerTrust`) */
  override getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.opcuaServerTrust.status(presented);
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    const items: Array<{ key: string; value: string }> = [];
    // Reuse the already-open shared session when this instance is live and connected, instead of
    // opening a second one — some OPC-UA servers cap concurrent sessions per client, and testing
    // a connector while it's running shouldn't be able to exceed that cap.
    const reusingLiveSession = this.session !== null;
    let session: ClientSession | undefined = this.session ?? undefined;
    try {
      if (!session) {
        session = await this.createSession();
      }

      // Attempt to read server state and BuildInfo — gracefully degraded if unavailable
      // Standard OPC UA node IDs per node-opcua-constants (VariableIds enum):
      //   2259 = Server_ServerStatus_State
      //   2261 = Server_ServerStatus_BuildInfo_ProductName
      //   2263 = Server_ServerStatus_BuildInfo_ManufacturerName
      //   2264 = Server_ServerStatus_BuildInfo_SoftwareVersion
      //   2265 = Server_ServerStatus_BuildInfo_BuildNumber
      try {
        const SERVER_STATE_LABELS: Record<number, string> = {
          0: 'Running',
          1: 'Failed',
          2: 'No Configuration',
          3: 'Suspended',
          4: 'Shutdown',
          5: 'Test',
          6: 'Communication Fault',
          7: 'Unknown'
        };
        const nodesToRead = [
          { nodeId: resolveNodeId('ns=0;i=2259'), key: 'State' },
          { nodeId: resolveNodeId('ns=0;i=2263'), key: 'ManufacturerName' },
          { nodeId: resolveNodeId('ns=0;i=2261'), key: 'ProductName' },
          { nodeId: resolveNodeId('ns=0;i=2264'), key: 'SoftwareVersion' },
          { nodeId: resolveNodeId('ns=0;i=2265'), key: 'BuildNumber' }
        ];
        const dataValues = await session.read(nodesToRead.map(n => ({ nodeId: n.nodeId, attributeId: AttributeIds.Value })));
        for (let i = 0; i < nodesToRead.length; i++) {
          const dv = dataValues[i];
          if (dv && dv.statusCode.value === StatusCodes.Good.value && dv.value?.value != null) {
            const raw = dv.value.value;
            let value: string;
            if (nodesToRead[i].key === 'State') {
              value = SERVER_STATE_LABELS[raw as number] ?? String(raw);
            } else {
              value = raw instanceof Date ? raw.toISOString() : String(raw);
            }
            items.push({ key: nodesToRead[i].key, value });
          }
        }
      } catch {
        // Server does not expose BuildInfo — not an error, no diagnostic data added
      }

      try {
        const SECURITY_MODE_LABELS: Partial<Record<MessageSecurityMode, string>> = {
          [MessageSecurityMode.None]: 'None',
          [MessageSecurityMode.Sign]: 'Sign',
          [MessageSecurityMode.SignAndEncrypt]: 'SignAndEncrypt'
        };
        const AUTH_TYPE_LABELS: Partial<Record<UserTokenType, string>> = {
          [UserTokenType.Anonymous]: 'Anonymous',
          [UserTokenType.UserName]: 'Username/Password',
          [UserTokenType.Certificate]: 'X509 Certificate',
          [UserTokenType.IssuedToken]: 'IssuedToken'
        };

        const endpointClient = OPCUAClient.create({
          applicationName: 'OIBus',
          connectionStrategy: { initialDelay: 1000, maxRetry: 1 },
          transportTimeout: this.connector.settings.connectionTimeout,
          endpointMustExist: false
        });
        try {
          await endpointClient.connect(this.connector.settings.url);
          const endpoints = await endpointClient.getEndpoints();

          const securityModes = [...new Set(endpoints.map(e => SECURITY_MODE_LABELS[e.securityMode] ?? String(e.securityMode)))].filter(
            Boolean
          );
          items.push({ key: 'SecurityModes', value: securityModes.join(', ') });

          const securityPolicies = [
            ...new Set(
              endpoints
                .map(e => {
                  const uri = e.securityPolicyUri ?? '';
                  const hashIdx = uri.lastIndexOf('#');
                  return hashIdx >= 0 ? uri.substring(hashIdx + 1) : uri;
                })
                .filter(Boolean)
            )
          ];
          if (securityPolicies.length) items.push({ key: 'SecurityPolicies', value: securityPolicies.join(', ') });

          const authModes = [
            ...new Set(endpoints.flatMap(e => (e.userIdentityTokens ?? []).map(t => AUTH_TYPE_LABELS[t.tokenType] ?? String(t.tokenType))))
          ];
          if (authModes.length) items.push({ key: 'AuthenticationModes', value: authModes.join(', ') });
        } finally {
          await endpointClient.disconnect();
        }
      } catch {
        // Server may not expose endpoint details
      }

      try {
        const browseResult = await session.browse('ns=0;i=11201');
        const aggregates = (browseResult.references ?? [])
          .map(ref => ref.displayName?.text)
          .filter((text): text is string => Boolean(text));
        if (aggregates.length) items.push({ key: 'SupportedAggregates', value: aggregates.join(', ') });
      } catch {
        // Server does not expose aggregate functions
      }
    } finally {
      if (session && !reusingLiveSession) {
        await session.close();
      }
    }

    return { items };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthOPCUAItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    // Reuse the already-open shared session when this instance is live and connected, instead of
    // opening a second one — some OPC-UA servers cap concurrent sessions per client, and testing
    // an item while the connector is running shouldn't be able to exceed that cap.
    const reusingLiveSession = this.session !== null;
    let session: ClientSession | undefined = this.session ?? undefined;
    let connectionDuration = 0;
    try {
      if (!session) {
        const connectStart = DateTime.now().toMillis();
        session = await this.createSession();
        connectionDuration = DateTime.now().toMillis() - connectStart;
      }
      const queryStart = DateTime.now().toMillis();
      let result: OIBusContent;
      if (item.settings.mode === 'da') {
        const nodeId = resolveNodeId(item.settings.nodeId);
        const daValues = await this.getDAValues([{ nodeId, name: item.name, settings: item.settings }], session, workUnitLogCtx([item]));
        result = { type: 'record-list', content: daValues };
      } else {
        const haResult = await this.getHAValues(
          [item],
          testingSettings.history!.startTime,
          testingSettings.history!.endTime,
          session,
          true
        );
        result = { type: 'record-list', content: haResult.value ? [haResult.value] : [] };
      }
      return { result, connectionDuration, queryDuration: DateTime.now().toMillis() - queryStart };
    } finally {
      if (session && !reusingLiveSession) {
        await session.close();
      }
    }
  }

  override filterHistoryItems(
    items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>
  ): Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>> {
    return items.filter(item => item.settings.mode === 'ha' && (item.group ? item.group.scanMode : item.scanMode!).id !== 'subscription');
  }

  override filterDirectItems(
    items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>
  ): Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>> {
    return items.filter(item => item.settings.mode === 'da' && (item.group ? item.group.scanMode : item.scanMode!).id !== 'subscription');
  }

  async createSession(): Promise<ClientSession> {
    const { options, userIdentity } = await createSessionConfigs(
      this.connector.id,
      this.connector.name,
      this.connector.settings,
      this.connector.settings.readTimeout,
      this.certificateService,
      this.opcuaServerTrust.connectionCheck()
    );
    this.logger.debug(`Connecting to OPC UA on ${this.connector.settings.url}`);
    const connectStart = DateTime.now().toMillis();
    let session: ClientSession;
    try {
      session = await createOPCUASession(this.connector.settings.url, userIdentity, options, this.connector.settings.connectionTimeout);
    } catch (error: unknown) {
      throw toOPCUASessionError(error, this.connector.settings, this.certificateService);
    }
    this.logger.info(`Connected to OPC UA server ${this.connector.settings.url} in ${DateTime.now().toMillis() - connectStart} ms`);
    return session;
  }

  /**
   * Browse the OPC-UA address space one level at a time for the interactive explore feature. For every
   * Variable found in the level, also fetches its static metadata (see `readVariableMetadata()`) plus its
   * current value — done eagerly, before returning, so the tree shows this metadata immediately rather
   * than requiring a separate step. The live value is deliberately exclusive to this interactive,
   * one-off, human-driven browse — see `browseForDiscovery()`'s own doc comment for why the
   * Configuration Workflow's `discover()` must never read live values. Best-effort: a metadata read
   * failure degrades to plain entries rather than failing the browse.
   * @param parentId - the node id to expand, or null to browse the Objects folder root (ns=0;i=85)
   */
  async explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    return await this.withSession('OPC UA explore session expired, please restart the exploration', async session => {
      const references = await this.browseReferences(session, parentId);
      const variables = toVariableNodes(references);
      let metadata = new Map<string, VariableMetadata>();
      try {
        metadata = await this.readVariableMetadata(session, variables, true);
      } catch (error) {
        // Never let a metadata read failure (unsupported server, timeout, ...) fail the browse itself.
        this.logger.debug(`Could not read variable metadata while exploring: ${getErrorMessage(error)}`);
      }
      return this.mapReferencesToEntries(references, metadata);
    });
  }

  /**
   * Browse the OPC-UA address space one level at a time for the Configuration Workflow's `discover()` -
   * structure (NodeId, DisplayName, NodeClass/"type") plus each Variable's static metadata (description,
   * unit, range, data type... - see `readVariableMetadata()`), deliberately never reading live values, unlike
   * `explore()`. `discover()`'s result feeds an identity-key diff against the *previous* run: a
   * Variable's live value changes constantly, so reading it here would make every discovered entry look
   * "changed" on every single run, even when nothing about the tag itself actually changed - whereas a
   * changed unit or range is exactly the kind of change the diff exists to catch.
   *
   * Unlike `explore()`, a metadata read failure fails the run instead of degrading: silently dropping a
   * unit that is really there would make every affected record look "changed" (and its mapped items
   * lose that field) until the next successful run.
   * @param parentId - the node id to expand, or null to browse the Objects folder root (ns=0;i=85)
   */
  async browseForDiscovery(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    return await this.withSession(DISCOVERY_SESSION_EXPIRED, async session => {
      const references = await this.browseReferences(session, parentId);
      const variables = toVariableNodes(references);
      return this.mapReferencesToEntries(references, await this.readVariableMetadata(session, variables, false));
    });
  }

  /**
   * Runs `request` on the connector's session - created lazily, since connect() swallows connection errors to drive the
   * streaming reconnect loop, and explore/discovery must surface the real connection failure instead of a generic "not
   * connected" one (they also run against a disabled connector, or right after a scheduled tick starts). A session error
   * releases the dead session, so that a later request reconnects instead of repeatedly hitting a broken client, and is
   * rethrown with `expiredMessage`.
   */
  private async withSession<T>(expiredMessage: string, request: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.openSession();
    try {
      return await request(session);
    } catch (error) {
      if (isSessionError(error)) {
        // Otherwise the connector has already released this session: its reconnection must go on
        if (this.session === session) {
          await this.disconnect();
        }
        throw new Error(`${expiredMessage}: ${(error as Error).message}`);
      }
      throw error;
    }
  }

  /** The raw browse+browseNext loop shared by `explore()` and `browseForDiscovery()` - one level's
   *  references, with no interpretation of what they mean (that's `mapReferencesToEntries()`'s job). */
  private async browseReferences(session: ClientSession, parentId: string | null): Promise<Array<ReferenceDescription>> {
    const nodeToBrowse = parentId ?? 'ns=0;i=85';
    const references: Array<ReferenceDescription> = [];
    const browseResult = await session.browse(nodeToBrowse);
    references.push(...(browseResult.references ?? []));
    let continuationPoint = browseResult.continuationPoint;
    while (continuationPoint && continuationPoint.length > 0) {
      const nextResult = await session.browseNext(continuationPoint, false);
      references.push(...(nextResult.references ?? []));
      continuationPoint = nextResult.continuationPoint;
    }
    return references;
  }

  /** Maps raw browse references to explore entries, merging in each Variable's `metadata`. */
  private mapReferencesToEntries(
    references: Array<ReferenceDescription>,
    metadata: Map<string, VariableMetadata>
  ): Array<SouthConnectorExploreEntry> {
    return references.map(reference => {
      const nodeIdString = reference.nodeId.toString();
      return {
        id: nodeIdString,
        name: reference.displayName?.text ?? reference.browseName?.toString() ?? nodeIdString,
        metadata: {
          nodeId: nodeIdString,
          type: NodeClass[reference.nodeClass] ?? String(reference.nodeClass),
          ...metadata.get(nodeIdString)
        },
        hasChildren: reference.nodeClass === NodeClass.Object || reference.nodeClass === NodeClass.Variable
      };
    });
  }

  /**
   * For every browsed Variable, batch-fetch its static metadata and, when `includeValue`, its current value:
   *  - `description`: the node's own Description attribute (OPC-UA Part 3), a LocalizedText.
   *  - `unit`: the display name of the `EngineeringUnits` Property (an EUInformation, Part 8 DataAccess).
   *  - `min`/`max`: the `EURange` Property (a Range, Part 8) - the variable's normal operating range.
   *  - `dataType`: the DataType attribute - the name of a standard type (`Double`, `Boolean`...), the node id of a
   *    server-defined one.
   *  - `typeDefinition`: the browse name of its VariableType (`AnalogItemType`, `BaseDataVariableType`...).
   *  - `accessLevel`: the AccessLevel attribute, as its flags (`CurrentRead | HistoryRead`...) - whether the value can
   *    be read, written, or its history read.
   *  - `historizing`: the Historizing attribute - whether the server is currently archiving the value.
   *  - `minimumSamplingInterval`: the MinimumSamplingInterval attribute, in ms - how fast the server can sample the
   *    value (0: continuously, -1: unknown).
   * Units/ranges/type definitions are not plain node attributes: they only exist as child Property nodes (or a
   * HasTypeDefinition reference), so finding them costs one extra browse before they can be read.
   * Regardless of how many variables are in the level, this is 3 logical requests (1 attribute read + 1
   * reference browse, run in parallel, then 1 property-value read) — never a per-node round trip — each
   * split into chunks within the server's own operation limits (see `getOperationLimits()`).
   *
   * A per-node bad status (e.g. a Description the server doesn't expose) just leaves that field out; a
   * failed request as a whole throws, for the caller to decide whether to degrade or fail.
   */
  private async readVariableMetadata(
    session: ClientSession,
    variables: Array<VariableNode>,
    includeValue: boolean
  ): Promise<Map<string, VariableMetadata>> {
    const result = new Map<string, VariableMetadata>();
    if (variables.length === 0) {
      return result;
    }
    const variableNodeIds = variables.map(variable => variable.nodeId);
    const limits = await this.getOperationLimits(session);

    const attributeIds = [
      AttributeIds.Description,
      AttributeIds.DataType,
      AttributeIds.AccessLevel,
      AttributeIds.Historizing,
      AttributeIds.MinimumSamplingInterval,
      ...(includeValue ? [AttributeIds.Value] : [])
    ];
    const attributesToRead = variableNodeIds.flatMap(nodeId => attributeIds.map(attributeId => ({ nodeId, attributeId })));
    // Every forward reference, not only the hierarchical ones: the HasTypeDefinition one too
    const referencesToBrowse = variableNodeIds.map(nodeId => ({
      nodeId,
      browseDirection: BrowseDirection.Forward,
      referenceTypeId: null,
      includeSubtypes: true,
      nodeClassMask: 0,
      resultMask: 63
    }));
    const [attributeDataValues, referenceBrowseResults] = await Promise.all([
      requestInChunks(attributesToRead, limits.maxNodesPerRead, chunk => session.read(chunk)),
      requestInChunks(referencesToBrowse, limits.maxNodesPerBrowse, chunk => session.browse(chunk))
    ]);

    variables.forEach((variable, index) => {
      const entry: VariableMetadata = {};
      const attributeValue = (attributeId: AttributeIds): DataValue | null => {
        const dataValue = attributeDataValues[index * attributeIds.length + attributeIds.indexOf(attributeId)];
        return isGood(dataValue) ? dataValue : null;
      };
      const description = (attributeValue(AttributeIds.Description)?.value.value as LocalizedText | undefined)?.text;
      if (description) {
        entry.description = description;
      }
      const dataType = attributeValue(AttributeIds.DataType)?.value.value as NodeId | undefined;
      if (dataType) {
        entry.dataType = toDataTypeName(dataType);
      }
      const accessLevel = attributeValue(AttributeIds.AccessLevel)?.value.value;
      if (typeof accessLevel === 'number') {
        entry.accessLevel = accessLevelFlagToString(accessLevel);
      }
      const historizing = attributeValue(AttributeIds.Historizing)?.value.value;
      if (typeof historizing === 'boolean') {
        entry.historizing = historizing;
      }
      const minimumSamplingInterval = attributeValue(AttributeIds.MinimumSamplingInterval)?.value.value;
      if (typeof minimumSamplingInterval === 'number') {
        entry.minimumSamplingInterval = minimumSamplingInterval;
      }
      if (includeValue) {
        const valueDataValue = attributeValue(AttributeIds.Value);
        if (valueDataValue) {
          const parsedValue = parseOPCUAValue(variable.displayName, valueDataValue.value, this.logger);
          if (parsedValue) {
            entry.value = parsedValue;
          }
        }
      }
      result.set(variableNodeIds[index], entry);
    });

    // EngineeringUnits/EURange live as child Property nodes (HasProperty), not as attributes of the
    // variable itself — locate them per variable from the batched browse above before they can be read.
    const propertyLookups: Array<{ variableNodeId: string; kind: 'unit' | 'range'; propertyNodeId: string }> = [];
    referenceBrowseResults.forEach((referenceBrowseResult, index) => {
      for (const reference of referenceBrowseResult.references ?? []) {
        if (isReferenceType(reference.referenceTypeId, ReferenceTypeIds.HasTypeDefinition)) {
          const typeDefinition = reference.browseName?.name || reference.displayName?.text;
          if (typeDefinition) {
            result.get(variableNodeIds[index])!.typeDefinition = typeDefinition;
          }
          continue;
        }
        const propertyName = reference.browseName?.name;
        if (propertyName === 'EngineeringUnits' || propertyName === 'EURange') {
          propertyLookups.push({
            variableNodeId: variableNodeIds[index],
            kind: propertyName === 'EngineeringUnits' ? 'unit' : 'range',
            propertyNodeId: reference.nodeId.toString()
          });
        }
      }
    });

    if (propertyLookups.length > 0) {
      const propertyDataValues = await requestInChunks(
        propertyLookups.map(lookup => ({ nodeId: lookup.propertyNodeId, attributeId: AttributeIds.Value })),
        limits.maxNodesPerRead,
        chunk => session.read(chunk)
      );
      propertyLookups.forEach((lookup, index) => {
        const dataValue = propertyDataValues[index];
        if (!isGood(dataValue)) {
          return;
        }
        const entry = result.get(lookup.variableNodeId)!;
        if (lookup.kind === 'unit') {
          const euInformation = dataValue.value.value as EUInformation;
          if (euInformation.displayName?.text) {
            entry.unit = euInformation.displayName.text;
          }
        } else {
          const range = dataValue.value.value as Range;
          entry.min = range.low;
          entry.max = range.high;
        }
      });
    }

    // In the order the explore tree shows them
    for (const [nodeId, entry] of result) {
      result.set(
        nodeId,
        Object.fromEntries(VARIABLE_METADATA_KEYS.filter(key => entry[key] !== undefined).map(key => [key, entry[key]])) as VariableMetadata
      );
    }
    return result;
  }

  /**
   * The server's own per-request node limits (ServerCapabilities.OperationLimits), read once per session.
   * A limit the server doesn't advertise (or can't be read at all - it's optional in the address space),
   * or advertises as 0 ("no limit"), falls back to DEFAULT_MAX_NODES_PER_REQUEST.
   */
  private getOperationLimits(session: ClientSession): Promise<OperationLimits> {
    let limits = this.operationLimits.get(session);
    if (!limits) {
      limits = readOperationLimits(session)
        .catch((error): { maxNodesPerRead?: number; maxNodesPerBrowse?: number } => {
          this.logger.debug(`Could not read OPC UA server operation limits, using defaults: ${getErrorMessage(error)}`);
          return {};
        })
        .then(advertised => ({
          maxNodesPerRead: toRequestLimit(advertised.maxNodesPerRead),
          maxNodesPerBrowse: toRequestLimit(advertised.maxNodesPerBrowse)
        }));
      this.operationLimits.set(session, limits);
    }
    return limits;
  }

  /**
   * Retrieve step of a Configuration Workflow run: a full recursive walk of the address space under
   * the nodes of `scope.nodeIds` (picked in the Explore modal) - or under `scope.rootNodeId`, or the Objects folder
   * root, matching `explore()`'s own default - flattened into one record per Variable node: a picked Variable is
   * recorded itself, any other node walked into, never recorded itself. Structure plus static metadata only
   * (NodeId/DisplayName/NodeClass, description, unit, min/max...), via `browseForDiscovery()` rather than `explore()`
   * itself - a Variable's live value changes on every run, so reading it here would make the node look "changed"
   * against the previous run's identity-key diff every single time, even though nothing about the monitored node
   * itself changed.
   *
   * Each record's `path` is the display names of the nodes from under the Objects folder down to the Variable, joined
   * by "/" - the parents of a picked node included, whatever node is picked: the path tells apart the records of two
   * folders, and names the Variable as the explore tree shows it.
   */
  async discover(scope: Record<string, unknown>): Promise<Array<OIBusRecord>> {
    const records: Array<OIBusRecord> = [];
    const nodeIds = Array.isArray(scope.nodeIds)
      ? scope.nodeIds.filter(nodeId => typeof nodeId === 'string')
      : typeof scope.rootNodeId === 'string' && scope.rootNodeId
        ? [scope.rootNodeId]
        : null;
    if (nodeIds === null) {
      await this.walkForDiscovery(null, '', records);
      return records;
    }

    const nodes = await this.readNodesForDiscovery(nodeIds);
    const parentPaths = await this.readParentPaths(nodeIds);
    for (const node of nodes) {
      const path = joinPath(parentPaths.get(node.id) ?? '', node.name);
      if (node.metadata.type === 'Variable') {
        records.push({ id: node.id, name: node.name, path, ...node.metadata });
      } else {
        await this.walkForDiscovery(node.id, path, records);
      }
    }
    // A Variable picked along with a folder holding it is recorded once, as picked
    const uniqueRecords = new Map<OIBusRecord[string], OIBusRecord>();
    for (const record of records) {
      if (!uniqueRecords.has(record.id)) {
        uniqueRecords.set(record.id, record);
      }
    }
    return Array.from(uniqueRecords.values());
  }

  /**
   * The nodes picked as discovery scope, as discovery entries (see `browseForDiscovery()`): their display name
   * and node class are read as attributes, since they are not browsed from a parent. A node that does not
   * exist fails the run.
   */
  async readNodesForDiscovery(nodeIds: Array<string>): Promise<Array<SouthConnectorExploreEntry>> {
    if (nodeIds.length === 0) {
      return [];
    }
    return await this.withSession(DISCOVERY_SESSION_EXPIRED, async session => {
      const limits = await this.getOperationLimits(session);
      const attributesToRead = nodeIds.flatMap(nodeId => [
        { nodeId, attributeId: AttributeIds.DisplayName },
        { nodeId, attributeId: AttributeIds.NodeClass }
      ]);
      const dataValues = await requestInChunks(attributesToRead, limits.maxNodesPerRead, chunk => session.read(chunk));
      const nodes = nodeIds.map((nodeId, index) => {
        const displayNameDataValue = dataValues[index * 2];
        const nodeClassDataValue = dataValues[index * 2 + 1];
        if (!isGood(nodeClassDataValue)) {
          throw new Error(`Node ${nodeId} could not be read: ${nodeClassDataValue?.statusCode.name ?? 'no response'}`);
        }
        const displayName = isGood(displayNameDataValue) ? (displayNameDataValue.value.value as LocalizedText).text : null;
        return { nodeId, displayName: displayName || nodeId, nodeClass: nodeClassDataValue.value.value as NodeClass };
      });
      const metadata = await this.readVariableMetadata(
        session,
        nodes.filter(node => node.nodeClass === NodeClass.Variable),
        false
      );
      return nodes.map(node => ({
        id: node.nodeId,
        name: node.displayName,
        metadata: { nodeId: node.nodeId, type: NodeClass[node.nodeClass] ?? String(node.nodeClass), ...metadata.get(node.nodeId) },
        hasChildren: node.nodeClass === NodeClass.Object || node.nodeClass === NodeClass.Variable
      }));
    });
  }

  /**
   * The path of the parents of each node: the display names of its ancestors from under the Objects folder, joined by
   * "/" - empty for a node right under the Objects folder. The parents are browsed up one level at a time, for all the
   * nodes at once (each ancestor once, however many nodes it holds). A node with several parents (a node organized in
   * two folders) takes the first one the server returns; a node out of the Objects folder has the path of its
   * ancestors up to the top of its hierarchy.
   */
  async readParentPaths(nodeIds: Array<string>): Promise<Map<string, string>> {
    if (nodeIds.length === 0) {
      return new Map();
    }
    return await this.withSession(DISCOVERY_SESSION_EXPIRED, async session => {
      const limits = await this.getOperationLimits(session);
      const parents = new Map<string, { nodeId: string; name: string } | null>();
      let toBrowse = Array.from(new Set(nodeIds));
      for (let depth = 0; toBrowse.length > 0 && depth < MAX_PATH_DEPTH; depth++) {
        const browseResults = await requestInChunks(
          toBrowse.map(nodeId => ({
            nodeId,
            browseDirection: BrowseDirection.Inverse,
            referenceTypeId: 'HierarchicalReferences',
            includeSubtypes: true,
            nodeClassMask: NodeClass.Object | NodeClass.Variable,
            resultMask: 63
          })),
          limits.maxNodesPerBrowse,
          chunk => session.browse(chunk)
        );
        toBrowse.forEach((nodeId, index) => {
          const reference = browseResults[index]?.references?.[0];
          const parentId = reference?.nodeId.toString();
          if (!reference || !parentId || ADDRESS_SPACE_ROOTS.has(parentId)) {
            parents.set(nodeId, null);
            return;
          }
          parents.set(nodeId, { nodeId: parentId, name: reference.displayName?.text || reference.browseName?.name || parentId });
        });
        toBrowse = Array.from(new Set(Array.from(parents.values(), parent => parent?.nodeId))).filter(
          (parentId): parentId is string => !!parentId && !parents.has(parentId)
        );
      }

      return new Map(
        nodeIds.map(nodeId => {
          const names: Array<string> = [];
          const visited = new Set([nodeId]);
          let parent = parents.get(nodeId);
          while (parent && !visited.has(parent.nodeId)) {
            names.unshift(parent.name);
            visited.add(parent.nodeId);
            parent = parents.get(parent.nodeId);
          }
          return [nodeId, names.join('/')];
        })
      );
    });
  }

  /** `parentPath` is the display names from under the Objects folder down to `parentId`, joined by "/": each record's
   *  `path` makes a readable item name that, unlike its display name alone, is unique across folders. */
  private async walkForDiscovery(parentId: string | null, parentPath: string, records: Array<OIBusRecord>): Promise<void> {
    const entries = await this.browseForDiscovery(parentId);
    for (const entry of entries) {
      const path = joinPath(parentPath, entry.name);
      if (entry.metadata.type === 'Variable') {
        records.push({ id: entry.id, name: entry.name, path, ...entry.metadata });
      } else if (entry.hasChildren) {
        await this.walkForDiscovery(entry.id, path, records);
      }
    }
  }

  /**
   * Get values from the OPCUA server between startTime and endTime and write them into the cache.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const session = this.session;
    if (!session) {
      this.logger.debug('No OPC UA session available, skipping history query');
      return { trackedInstant: null, value: null };
    }
    try {
      return await this.getHAValues(items, startTime, endTime, session);
    } catch (error: unknown) {
      // Not a session failure: the history query is stopping, no reconnection
      if (error instanceof HistoryQueryStoppedError) {
        throw error;
      }
      if (isDeviceError(error)) {
        this.logger.warn(
          workUnitLogCtx(items),
          `HA read failed for ${items.length} item(s) (device/PLC error, session kept): ${getErrorMessage(error)}`
        );
        return { trackedInstant: null, value: null };
      }
      this.triggerReconnect();
      throw error;
    }
  }

  async getHAValues(
    items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>,
    startTime: Instant,
    endTime: Instant,
    session: ClientSession,
    testingItem = false
  ): Promise<{ trackedInstant: Instant | null; value: OIBusPointRecord | null }> {
    // One work-unit (single item, or a group) can still fan out into several
    // aggregate/resampling sub-batches below — logCtx identifies the work-unit as a whole and is
    // reused across all of them rather than recomputed per sub-batch.
    const logCtx = workUnitLogCtx(items);
    let lastValue: OIBusPointRecord | null = null;
    // Track the most-recent timestamp in epoch-ms so we can compare numerically
    // and avoid re-parsing lastValue.timestamp ISO string on every history value.
    let lastValueTimestampMs = -Infinity;
    const itemsByAggregates = new Map<
      Aggregate,
      Map<Resampling | undefined, Array<{ nodeId: NodeId; item: SouthConnectorItemEntity<SouthOPCUAItemSettings> }>>
    >();

    // Batch-read previous cached state once for the whole work-unit (not once per round-trip) so
    // per-value comparisons below don't hit the database repeatedly.
    const lastValues = this.southCacheRepository.getItemsLastValues(
      this.connector.id,
      items.map(item => item.id)
    );

    for (const item of items) {
      let nodeId;
      try {
        nodeId = resolveNodeId(item.settings.nodeId);
      } catch (error: unknown) {
        this.logger.error(logCtx, `Error when parsing node ID ${item.settings.nodeId} for item ${item.name}: ${getErrorMessage(error)}`);
        continue;
      }

      // Normalise resampling: null and undefined both mean "no resampling" and must
      // map to the same bucket so items aren't split into separate historyRead requests.
      const aggregate = item.settings.haMode!.aggregate;
      const resampling = item.settings.haMode!.resampling ?? undefined;

      if (!itemsByAggregates.has(aggregate)) {
        itemsByAggregates.set(
          aggregate,
          new Map<
            Resampling,
            Array<{
              nodeId: NodeId;
              item: SouthConnectorItemEntity<SouthOPCUAItemSettings>;
            }>
          >()
        );
      }
      const resamplingMap = itemsByAggregates.get(aggregate)!;
      if (!resamplingMap.has(resampling)) {
        resamplingMap.set(resampling, [{ nodeId, item }]);
      } else {
        resamplingMap.get(resampling)!.push({ nodeId, item });
      }
    }

    for (const [aggregate, aggregatedItems] of itemsByAggregates.entries()) {
      for (const [resampling, resampledItems] of aggregatedItems.entries()) {
        const logs = new Map<string, { description: string; affectedNodes: Array<string> }>();

        // Each entry carries its associated item alongside the node descriptor so
        // we can look up the item by index (O(1)) instead of via .find() per result
        // (which was O(N²) per response). The .filter() below preserves the pairing
        // for continuation-point round-trips.
        let nodesToRead: Array<{
          nodeToRead: HistoryReadValueIdOptions;
          item: SouthConnectorItemEntity<SouthOPCUAItemSettings>;
        }> = resampledItems.map(({ nodeId, item }) => ({
          nodeToRead: {
            continuationPoint: undefined,
            dataEncoding: undefined,
            indexRange: undefined,
            nodeId
          },
          item
        }));
        const totalNodes = resampledItems.length;
        this.logger.trace(logCtx, `Reading ${totalNodes} items with aggregate ${aggregate} and resampling ${resampling}`);
        // Accumulated across every continuation-point round-trip below so we can log one debug
        // summary per sub-batch instead of one line per round-trip (a wide HA backfill can need many).
        let totalValuesAdded = 0;
        let roundTripCount = 0;
        const subBatchStart = DateTime.now();
        do {
          roundTripCount++;
          const batchValues: Array<OIBusPointRecord> = [];
          // A Set, not an array: a single item can produce several history values in one round-trip
          // (multiple timestamps for the same node), and each must only appear once in the item list
          // passed to addContent — same "one entry per item" shape as resampledItemsAsItems before.
          const itemsToCacheSet = new Set<SouthConnectorItemEntity<SouthOPCUAItemSettings>>();
          const cachedEntries: Array<{ itemId: string; value: unknown; instant: string }> = [];
          const startRequest = DateTime.now();
          const request = getHistoryReadRequest(
            startTime,
            endTime,
            aggregate,
            resampling,
            nodesToRead.map(n => n.nodeToRead)
          );
          const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
          this.logger.trace(logCtx, `HA request done in ${requestDuration} ms`);
          request.requestHeader.timeoutHint = this.connector.settings.readTimeout;

          const response = await session.historyRead(request);
          if (response.responseHeader.serviceResult.isNot(StatusCodes.Good)) {
            this.logger.error(logCtx, `Error while reading history: ${response.responseHeader.serviceResult.description}`);
          }

          if (response.results) {
            this.logger.trace(
              logCtx,
              `Received a response of ${response.results.length}/${totalNodes} nodes` +
                (response.results.length < totalNodes ? ` (${totalNodes - response.results.length} completed in a previous batch)` : '')
            );

            nodesToRead = nodesToRead
              .map(({ nodeToRead: node, item: associatedItem }, i) => {
                const result = response.results![i];

                if (
                  ![StatusCodes.Good.value, StatusCodes.GoodNoData.value, StatusCodes.GoodMoreData.value].includes(result.statusCode.value)
                ) {
                  if (!logs.has(result.statusCode.name)) {
                    logs.set(result.statusCode.name, {
                      description: result.statusCode.description,
                      affectedNodes: [associatedItem.name]
                    });
                  } else {
                    logs.get(result.statusCode.name)!.affectedNodes.push(associatedItem.name);
                  }
                } else if (result.historyData && (result.historyData as HistoryDataOptions).dataValues) {
                  const historyDataValues = (result.historyData as HistoryDataOptions).dataValues!.filter(
                    value => value
                  ) as Array<DataValue>;
                  // Per-node-per-batch hot path inside HistoryRead loop. Gate the
                  // template-literal interpolation (including NodeId.toString) so it
                  // only runs when a transport actually accepts trace.
                  if (this.logger.isLevelEnabled('trace')) {
                    this.logger.trace(
                      `Result for node "${node.nodeId}" (number ${i}) contains ` +
                        `${historyDataValues.length} values and has status code ` +
                        `${result.statusCode.name}, continuation point is ${result.continuationPoint}`
                    );
                  }
                  for (const historyValue of historyDataValues) {
                    const value = parseOPCUAValue(associatedItem.name, historyValue.value, this.logger);
                    if (!value) {
                      continue;
                    }
                    const selectedTimestamp = historyValue.sourceTimestamp ?? historyValue.serverTimestamp;
                    const selectedTimestampMs = selectedTimestamp!.getTime();
                    const timeValue: OIBusPointRecord = {
                      pointId: associatedItem.name,
                      timestamp: selectedTimestamp!.toISOString(),
                      value,
                      quality: historyValue.statusCode.name
                    };
                    const previous = lastValues.get(associatedItem.id) ?? null;
                    const shouldCache = shouldCacheValue({
                      ...getItemCachingSettings(associatedItem),
                      previousCachedValue: previous?.value ?? null,
                      previousCachedInstant: previous?.trackedInstant ?? null,
                      newValue: value,
                      newQueryTime: timeValue.timestamp
                    });
                    if (shouldCache) {
                      batchValues.push(timeValue);
                      itemsToCacheSet.add(associatedItem);
                      cachedEntries.push({ itemId: associatedItem.id, value, instant: timeValue.timestamp });
                      // Keep the shadow up to date so a later value within the same round-trip for
                      // the same item is compared against the value that was actually cached, not
                      // the stale pre-cycle state.
                      lastValues.set(associatedItem.id, { value, trackedInstant: timeValue.timestamp });
                    }
                    if (selectedTimestampMs > lastValueTimestampMs) {
                      lastValue = timeValue;
                      lastValueTimestampMs = selectedTimestampMs;
                    }
                  }
                }

                return {
                  nodeToRead: { ...node, continuationPoint: result.continuationPoint },
                  item: associatedItem,
                  status: result.statusCode,
                  hasData:
                    result.historyData &&
                    (result.historyData as HistoryDataOptions).dataValues &&
                    (result.historyData as HistoryDataOptions).dataValues!.length > 0
                };
              })
              .filter(
                entry =>
                  entry.hasData &&
                  [StatusCodes.Good.value, StatusCodes.GoodNoData.value, StatusCodes.GoodMoreData.value].includes(entry.status.value) &&
                  entry.nodeToRead.continuationPoint &&
                  entry.nodeToRead.continuationPoint.length > 0
              );

            totalValuesAdded += batchValues.length;
            if (!testingItem) {
              // addContent errors (cache/disk) must not propagate: they are unrelated
              // to the OPC-UA session and would trigger a needless disconnect+reconnect.
              try {
                await this.addContent(
                  { type: 'record-list', content: batchValues },
                  startRequest.toUTC().toISO(),
                  Array.from(itemsToCacheSet)
                );
                this.saveLastCachedValues(cachedEntries);
              } catch (addError: unknown) {
                // Except a stopping history query: going on would discard the rest of the interval and save its progress
                if (addError instanceof HistoryQueryStoppedError) {
                  throw addError;
                }
                this.logger.error(logCtx, `Error saving HA values to cache: ${getErrorMessage(addError)}`);
              }
              this.logger.trace(logCtx, `Continue read for ${nodesToRead.length}/${totalNodes} nodes with pending data`);
            }
          } else {
            this.logger.error(logCtx, 'No result found in response');
            nodesToRead = [];
          }
        } while (nodesToRead.length > 0);
        const subBatchDuration = DateTime.now().toMillis() - subBatchStart.toMillis();
        this.logger.debug(
          logCtx,
          `Added ${totalValuesAdded} values for ${totalNodes} items between ${startTime} and ${endTime} ` +
            `in ${roundTripCount} request(s) (${subBatchDuration} ms)`
        );

        // If all is retrieved, clear continuation points
        const releaseRequest = getHistoryReadRequest(
          startTime,
          endTime,
          aggregate,
          resampling,
          resampledItems.map(({ nodeId }) => ({
            continuationPoint: undefined,
            dataEncoding: undefined,
            indexRange: undefined,
            nodeId
          }))
        );
        releaseRequest.releaseContinuationPoints = true;
        const response = await session.historyRead(releaseRequest);

        if (response.responseHeader.serviceResult.isNot(StatusCodes.Good)) {
          this.logger.error(logCtx, `Error while releasing continuation points: ${response.responseHeader.serviceResult.description}`);
        }
        logMessages(logs, this.logger, logCtx);
      }
    }

    // TypeScript's control-flow analysis can't see assignments inside the .map()
    // callback above, so it narrows lastValue to its initial type (null) here.
    // The `as` cast disables narrowing for the use site.
    const result = lastValue as OIBusPointRecord | null;
    return {
      trackedInstant: result?.timestamp ?? null,
      value: result
    };
  }

  async directQuery(items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<OIBusPointRecord | null> {
    const logCtx = workUnitLogCtx(items);
    const nodesToRead: Array<{ nodeId: NodeId; name: string; settings: SouthOPCUAItemSettings }> = [];
    let content: Array<OIBusPointRecord>;
    for (const item of items) {
      if (item.settings.mode === 'da') {
        let nodeId;
        try {
          nodeId = resolveNodeId(item.settings.nodeId);
          nodesToRead.push({ nodeId, name: item.name, settings: item.settings });
        } catch (error: unknown) {
          this.logger.error(logCtx, `Error when parsing node ID ${item.settings.nodeId} for item ${item.name}: ${getErrorMessage(error)}`);
        }
      }
    }
    if (nodesToRead.length === 0) {
      return null;
    }
    this.logger.debug(logCtx, `Reading ${nodesToRead.length} node(s)`);
    const session = this.session;
    if (!session) {
      this.logger.debug('No OPC UA session available, skipping direct query');
      return null;
    }
    // addContent is outside the try so that a cache/disk error never causes a
    // session reconnect. For the read itself: per-node unavailability
    // (BadNodeIdUnknown, BadNotConnected, …) is normally returned as individual
    // DataValue status codes and never reaches this catch. If the server raises a
    // service-level error (e.g. Kepware reporting a device/PLC offline as
    // BadCommunicationError), that is a device error — log it and skip this group
    // without touching the session so other PLC groups keep working. Only genuine
    // session/transport failures (BadSessionClosed, ECONNRESET, …) trigger a reconnect.
    const queryTime = DateTime.now().toUTC().toISO();
    try {
      content = await this.getDAValues(nodesToRead, session, logCtx);
    } catch (error) {
      if (isDeviceError(error)) {
        this.logger.warn(
          logCtx,
          `DA read failed for ${nodesToRead.length} node(s) (device/PLC error, session kept): ${getErrorMessage(error)}`
        );
        return null;
      }
      this.triggerReconnect();
      throw error;
    }

    // getDAValues doesn't carry the full item entity at push time (only nodeId/name/settings), so
    // join back to the full entities here (item name is unique within a direct-query batch) and
    // apply the caching strategy in a single post-processing step before addContent.
    const itemsByName = new Map(items.map(item => [item.name, item]));
    const candidates = content.flatMap(timeValue => {
      const item = itemsByName.get(timeValue.pointId);
      return item ? [{ item, value: timeValue }] : [];
    });
    const cachedPairs = this.applyCachingStrategy(candidates, ({ item, value }) => ({
      item,
      value: value.value,
      timestamp: value.timestamp
    }));

    await this.addContent(
      { type: 'record-list', content: cachedPairs.map(({ value }) => value) },
      queryTime,
      cachedPairs.map(({ item }) => item)
    );
    return content && content.length > 0 ? content[content.length - 1] : null;
  }

  async getDAValues(
    nodesToRead: Array<{ nodeId: NodeId; name: string; settings: SouthOPCUAItemSettings }>,
    session: ClientSession,
    logCtx: Record<string, string> = {}
  ): Promise<Array<OIBusPointRecord>> {
    const startRequest = DateTime.now().toMillis();
    const timeoutMs = this.connector.settings.readTimeout;

    // Mirror the HA path: cap the read so a hanging PLC/server cannot leave the
    // connector stuck in run() indefinitely (runProgress$ set but never resolved).
    // BadTimeout is classified as a device error → session kept, no reconnect.
    //
    // Wired through a single Promise with manual resolve/reject (rather than
    // Promise.race([readPromise, timeoutPromise])) so neither branch is ever left
    // permanently pending: with Promise.race, whichever promise loses the race never
    // settles once the timer that would have rejected it is cleared, and V8 only
    // reclaims a pending Promise's closure (and whatever it keeps reachable — here,
    // the resolved DataValue array) on a full GC pass, not eagerly. Called on every
    // scheduled DA read across every group, this leaked a little off-heap memory per
    // call — small per call, but adding up steadily across many groups polled
    // frequently, until an eventual full GC released it all at once.
    const dataValues = await new Promise<Array<DataValue>>((resolve, reject) => {
      const readPromise = session.read(nodesToRead) as Promise<Array<DataValue>>;
      const timeoutId = setTimeout(() => {
        reject(new Error(`BadTimeout: DA read timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      readPromise.then(
        result => {
          clearTimeout(timeoutId);
          resolve(result);
        },
        error => {
          clearTimeout(timeoutId);
          reject(error);
        }
      );
    });
    const requestDuration = DateTime.now().toMillis() - startRequest;
    this.logger.debug(logCtx, `Found ${dataValues.length} results for ${nodesToRead.length} items (DA mode) in ${requestDuration} ms`);
    if (dataValues.length !== nodesToRead.length) {
      this.logger.error(
        logCtx,
        `Received ${dataValues.length} node results, requested ${nodesToRead.length} nodes. Request done in ${requestDuration} ms`
      );
    }

    const oibusTimestamp = DateTime.now().toUTC().toISO();
    return dataValues
      .map((dataValue: DataValue, i) => {
        const selectedTimestamp = getTimestamp(dataValue, nodesToRead[i].settings, oibusTimestamp);
        return {
          pointId: nodesToRead[i].name,
          timestamp: selectedTimestamp,
          value: parseOPCUAValue(nodesToRead[i].name, dataValue.value, this.logger),
          quality: dataValue.statusCode.name
        };
      })
      .filter(parsedValue => parsedValue.value);
  }

  async subscribe(
    items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>
  ): Promise<Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>> {
    if (!items.length) {
      return [];
    }
    // Hydrate the in-memory shadow from the persisted table for any of these items not already
    // known in-memory, so maxCachingInterval's clock correctly resumes across restarts instead of
    // starting from a cold, empty shadow.
    const itemsToHydrate = items.filter(item => !this.lastCachedValuesByItem.has(item.id));
    if (itemsToHydrate.length > 0) {
      const lastValues = this.southCacheRepository.getItemsLastValues(
        this.connector.id,
        itemsToHydrate.map(item => item.id)
      );
      for (const [itemId, entry] of lastValues) {
        if (entry.trackedInstant) {
          this.lastCachedValuesByItem.set(itemId, { value: entry.value, instant: entry.trackedInstant });
        }
      }
    }
    const { signal } = this.connection;
    const { subscription: subscriptionSettings } = this.connector.settings;
    if (!this.subscription) {
      const newSubscription = await this.session!.createSubscription2({
        requestedPublishingInterval: subscriptionSettings.publishingInterval,
        // The server drops the subscription after this many publishing intervals without a publish request, and requires at
        // least 3 times the keep alive count: 10 times it gives the connection time to recover from a short network issue
        requestedLifetimeCount: subscriptionSettings.maxKeepAliveCount * SUBSCRIPTION_LIFETIME_FACTOR,
        requestedMaxKeepAliveCount: subscriptionSettings.maxKeepAliveCount,
        // No limit: a cap would let the server fall behind a burst of changes and lose values
        maxNotificationsPerPublish: 0,
        publishingEnabled: true,
        priority: 10
      });
      // Disconnected in the meantime: the subscription was closed with its session
      signal.throwIfAborted();
      this.subscription = newSubscription;
      this.subscription.on('terminated', () => {
        if (!this.disconnecting) {
          this.logger.error('OPC UA subscription terminated by server. Triggering reconnect');
          this.triggerReconnect();
        }
      });
      this.subscription.on('keepalive', () => {
        this.resetSubscriptionWatchdog();
      });
      this.subscription.on('status_changed', (status: StatusCode) => {
        this.logger.warn(`OPC UA subscription status changed: ${status}`);
      });
      this.flushTimeout = setTimeout(this.flushMessages.bind(this), this.connector.settings.subscription.delayBetweenFlush);
      this.resetSubscriptionWatchdog();
    }

    // One request per item, so that the failure of an item has no effect on the others, but several requests at a time: with
    // thousands of items, waiting for each answer before sending the next request takes a long time on a slow network.
    const subscription = this.subscription;
    const { failedEntries, lastError } = await this.requestMonitoredItems(
      items,
      item => this.monitorItem(subscription, item),
      () => {
        // The caller must know that these items are not subscribed, to subscribe to them again at the next connection
        signal.throwIfAborted();
        if (this.disconnecting || this.subscription !== subscription) {
          throw new Error('OPC-UA subscription closed while creating the monitored items');
        }
      }
    );
    if (failedEntries.length > 0) {
      this.logger.error(`Could not subscribe to ${failedEntries.length} of ${items.length} items: ${getErrorMessage(lastError)}`);
    }
    return failedEntries;
  }

  /**
   * Sends a request for each entry, several at a time. The ones which fail are requested again alone, and the failure of an
   * entry has no effect on the others. Once several entries in a row fail alone, the server most likely does not answer
   * anymore: the next ones are not requested, and fail too.
   * @param assertOpen throws when the subscription is closed: no other request is sent then, and the failures are due to it
   */
  private async requestMonitoredItems<E>(
    entries: Array<E>,
    request: (entry: E) => Promise<void>,
    assertOpen: () => void
  ): Promise<{ failedEntries: Array<E>; lastError: unknown }> {
    const failedEntries: Array<E> = [];
    let lastError: unknown = null;
    let consecutiveFailures = 0;
    let concurrency = MAX_CONCURRENT_MONITORED_ITEM_REQUESTS;
    let i = 0;
    while (i < entries.length && consecutiveFailures < MAX_CONSECUTIVE_MONITORED_ITEM_FAILURES) {
      assertOpen();
      const batch = entries.slice(i, i + concurrency);
      i += batch.length;
      const results = await Promise.allSettled(batch.map(request));
      const failures = batch.filter((_entry, index) => results[index].status === 'rejected');
      if (failures.length === 0) {
        consecutiveFailures = 0;
        continue;
      }
      lastError = results.find(result => result.status === 'rejected')!.reason;
      if (batch.length === 1) {
        consecutiveFailures++;
        failedEntries.push(...failures);
        continue;
      }
      this.logger.debug(`Several monitored item requests at a time failed, sending them one by one: ${getErrorMessage(lastError)}`);
      for (const entry of failures) {
        if (consecutiveFailures >= MAX_CONSECUTIVE_MONITORED_ITEM_FAILURES) {
          failedEntries.push(entry);
          continue;
        }
        assertOpen();
        try {
          await request(entry);
          consecutiveFailures = 0;
          // Some servers do not accept that many requests at a time
          concurrency = 1;
        } catch (error: unknown) {
          consecutiveFailures++;
          lastError = error;
          failedEntries.push(entry);
        }
      }
      // The server answered for the other entries: the next ones are requested
      if (failures.length < batch.length) {
        consecutiveFailures = 0;
      }
    }
    failedEntries.push(...entries.slice(i));
    if (failedEntries.length > 0) {
      assertOpen();
    }
    return { failedEntries, lastError };
  }

  private async monitorItem(subscription: ClientSubscription, item: SouthConnectorItemEntity<SouthOPCUAItemSettings>): Promise<void> {
    if (this.monitoredItems.has(item.id)) {
      return;
    }
    let nodeId;
    try {
      nodeId = resolveNodeId(item.settings.nodeId);
    } catch (error: unknown) {
      this.logger.error(`Error when parsing node ID ${item.settings.nodeId} for item ${item.name}: ${getErrorMessage(error)}`);
      return;
    }
    const monitoredItem = await subscription.monitor(
      {
        nodeId,
        attributeId: AttributeIds.Value
      },
      {
        samplingInterval: -1,
        discardOldest: true,
        queueSize: 10
      },
      TimestampsToReturn.Neither
    );
    // Disconnected in the meantime: registering the item would prevent it from being monitored at the next connection
    if (this.subscription !== subscription) {
      throw new Error('OPC-UA subscription closed while creating the monitored items');
    }
    monitoredItem.on('changed', (dataValue: DataValue) => {
      this.resetSubscriptionWatchdog();
      const parsedValue = parseOPCUAValue(item.name, dataValue.value, this.logger);
      if (parsedValue) {
        const timestamp = DateTime.now().toUTC().toISO();
        const previous = this.lastCachedValuesByItem.get(item.id) ?? null;
        const shouldCache = shouldCacheValue({
          ...getItemCachingSettings(item),
          previousCachedValue: previous?.value ?? null,
          previousCachedInstant: previous?.instant ?? null,
          newValue: parsedValue,
          newQueryTime: timestamp
        });
        if (!shouldCache) {
          return;
        }
        this.lastCachedValuesByItem.set(item.id, { value: parsedValue, instant: timestamp });
        this.bufferedValues.push({
          item: item,
          timestamp,
          value: parsedValue,
          quality: dataValue.statusCode.name
        });
        if (this.bufferedValues.length >= this.connector.settings.subscription.numberOfMessageBeforeFlush) {
          // flushMessages() is async; keep the event handler synchronous so any
          // rejection from flush is handled inside flushMessages itself rather than
          // becoming an unhandled rejection from an async event handler.
          this.flushMessages().catch((err: unknown) => {
            this.logger.error(`Error flushing messages from subscription: ${getErrorMessage(err)}`);
          });
        }
      }
    });
    this.monitoredItems.set(item.id, monitoredItem);
  }

  async flushMessages(): Promise<void> {
    // Swap-and-walk: take ownership of the current buffer in O(1) and let the
    // subscription handler accumulate into a fresh one. Avoids the Array.from copy.
    const valuesToSend = this.bufferedValues;
    this.bufferedValues = [];
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
    if (valuesToSend.length) {
      this.logger.debug(`Flushing ${valuesToSend.length} messages`);
      try {
        const content = new Array<OIBusPointRecord>(valuesToSend.length);
        const uniqueItems = new Set<SouthConnectorItemEntity<SouthOPCUAItemSettings>>();
        // Every buffered value already passed shouldCacheValue at push time (see subscribe()), so
        // the whole flushed batch is what actually gets cached this cycle. Dedupe to one row per
        // item (keeping the most recent value/instant) since south_item_cache is keyed by item id.
        const cachedEntriesByItem = new Map<string, { itemId: string; value: unknown; instant: string }>();
        for (let i = 0; i < valuesToSend.length; i++) {
          const element = valuesToSend[i];
          content[i] = {
            pointId: element.item.name,
            timestamp: element.timestamp,
            value: element.value,
            quality: element.quality
          };
          uniqueItems.add(element.item);
          cachedEntriesByItem.set(element.item.id, { itemId: element.item.id, value: element.value, instant: element.timestamp });
        }
        await this.addContent({ type: 'record-list', content }, DateTime.now().toUTC().toISO(), Array.from(uniqueItems));
        // Subscription mode never wrote to south_item_cache before this feature: this is the first
        // path that persists the per-item "last cached" row for push-based items.
        this.saveLastCachedValues(Array.from(cachedEntriesByItem.values()));
      } catch (error: unknown) {
        this.logger.error(`Error when flushing messages: ${getErrorMessage(error)}`);
      }
    }
    this.flushTimeout = setTimeout(this.flushMessages.bind(this), this.connector.settings.subscription.delayBetweenFlush);
  }

  /**
   * The server sends a keep alive when it has no data to publish for `publishingInterval * maxKeepAliveCount` (the values it
   * revised, see the subscription), and drops the subscription after `SUBSCRIPTION_LIFETIME_FACTOR` times that: once it is
   * silent for as long, the server has given up on it, and the connector reconnects.
   */
  private getSubscriptionWatchdogTimeout(): number {
    const { publishingInterval, maxKeepAliveCount } = this.connector.settings.subscription;
    const revisedPeriod = (this.subscription?.publishingInterval ?? NaN) * (this.subscription?.maxKeepAliveCount ?? NaN);
    return (revisedPeriod > 0 ? revisedPeriod : publishingInterval * maxKeepAliveCount) * SUBSCRIPTION_LIFETIME_FACTOR;
  }

  private resetSubscriptionWatchdog(): void {
    if (this.subscriptionWatchdog) {
      clearTimeout(this.subscriptionWatchdog);
    }
    const timeout = this.getSubscriptionWatchdogTimeout();
    this.subscriptionWatchdog = setTimeout(() => {
      if (!this.disconnecting) {
        this.logger.error(`OPC UA subscription watchdog: no keepalive or data received for ${timeout} ms. Triggering reconnect`);
        this.triggerReconnect();
      }
    }, timeout);
  }

  private clearSubscriptionWatchdog(): void {
    if (this.subscriptionWatchdog) {
      clearTimeout(this.subscriptionWatchdog);
      this.subscriptionWatchdog = null;
    }
  }

  private triggerReconnect(): void {
    if (this.disconnecting || this.isRunAbandoned()) return;
    const disconnected = this.disconnect();
    const { signal } = this.connection;
    disconnected
      .then(() => this.scheduleReconnect(signal))
      .catch((err: unknown) => {
        this.logger.error(`Error during reconnect after subscription issue: ${getErrorMessage(err)}`);
      });
  }

  /** Never rejects: an item which could not be removed from the server is not listened to anymore, and can be subscribed again */
  async unsubscribe(items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> {
    const subscription = this.subscription;
    // Removed before any request: a reconnection in the meantime monitors the same items again, with other monitored items
    const monitoredItems = items.flatMap(item => {
      const monitoredItem = this.monitoredItems.get(item.id);
      this.monitoredItems.delete(item.id);
      monitoredItem?.removeAllListeners();
      return monitoredItem ? [monitoredItem] : [];
    });
    const { failedEntries, lastError } = await this.requestMonitoredItems(
      monitoredItems,
      async monitoredItem => await monitoredItem.terminate(),
      () => undefined
    );
    if (failedEntries.length > 0 && this.subscription === subscription) {
      this.logger.error(
        `Could not remove ${failedEntries.length} of ${monitoredItems.length} items from the OPC UA subscription: ${getErrorMessage(lastError)}`
      );
    }
  }
}

function isGood(dataValue: DataValue | undefined): dataValue is DataValue & { value: { value: unknown } } {
  return !!dataValue && dataValue.statusCode.value === StatusCodes.Good.value && dataValue.value?.value != null;
}

function toRequestLimit(advertised: number | undefined): number {
  return advertised && advertised > 0 ? advertised : DEFAULT_MAX_NODES_PER_REQUEST;
}

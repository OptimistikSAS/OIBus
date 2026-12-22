import type { Readable } from 'node:stream';

import type { ClientSession } from 'node-opcua';
import { AttributeIds, DataType, MessageSecurityMode, OPCUAClient, resolveNodeId, StatusCodes, UserTokenType } from 'node-opcua';

import type { NorthOPCUASettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { streamToString } from '../../service/utils';
import { createOPCUASession, createSessionConfigs, logOPCUASecurityWarnings, OPCUAServerTrust } from '../../service/utils-opcua';
import type { OIBusOPCUAValue } from '../../transformers/connector-types.model';
import NorthConnector from '../north-connector';

// Server_ServerCapabilities_OperationLimits_MaxNodesPerRead
const MAX_NODES_PER_READ_NODE_ID = 'ns=0;i=11705';
const MAX_NODES_PER_READ = 100;

interface ResolvedValue {
  nodeId: NodeId;
  nodeKey: string;
  source: OIBusOPCUAValue;
}

type DataTypeResult = { dataType: DataType; error?: undefined } | { dataType?: undefined; error: string };

/**
 * node-opcua keeps the answer of the server on the error when the server refused the request. There is none when the request
 * timed out or when the connection was lost.
 */
const isRefusedByServer = (error: unknown): boolean => (error as { response?: unknown }).response !== undefined;

const isNodeError = (error: unknown): boolean => {
  const message = (error as Error).message;
  return message.includes('BadNodeId') || message.includes('BadAttributeId');
};

/**
 * Class NorthOPCUA - Write values in an OPCUA server
 */
export default class NorthOPCUA extends NorthConnector<NorthOPCUASettings> {
  client: ClientSession | null = null;
  // Aborted when the connection ends, established or not: whatever comes from this connection afterwards is ignored
  private connection = new AbortController();
  // Settled once the previous session is closed: the next one is opened afterwards, so that there is a single session
  private sessionClosed: Promise<void> = Promise.resolve();
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private maxNodesPerRead: number | null = null;
  // False after a read of the data types without answer: the next attempt reads them one by one, in case the server could not
  // process a large request in time
  private batchReads = true;

  private readonly certificateService: CertificateService;

  constructor(connector: NorthConnectorEntity<NorthOPCUASettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(connector, cacheService);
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

  supportedTypes(): Array<string> {
    return ['opcua'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    const items: Array<{ key: string; value: string }> = [];
    let session;
    try {
      session = await this.createSession();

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
    } finally {
      if (session) {
        await session.close();
      }
    }
    return { items };
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.opcuaServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates against the certificate trusted (see `OPCUAServerTrust`) */
  override getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.opcuaServerTrust.status(presented);
  }

  override async connect(): Promise<void> {
    const sessionClosed = this.closeConnection();
    this.connection = new AbortController();
    const { signal } = this.connection;
    try {
      await sessionClosed;
      if (signal.aborted) {
        return;
      }
      const session = await this.createSession();
      if (signal.aborted) {
        // Disconnected while connecting: nothing else references this session
        await this.closeSession(session);
        return;
      }
      this.client = session;
      this.logger.info(`OPC UA North connector "${this.connector.name}" connected`);
      logOPCUASecurityWarnings(this.connector.settings, this.logger);
      await super.connect();
    } catch (error: unknown) {
      // Disconnected while connecting: this connection did not fail, and must not start another one
      if (signal.aborted) {
        return;
      }
      this.logger.error(`Error while connecting to the OPC UA server: ${(error as Error).message}`);
      await this.triggerReconnect();
    }
  }

  /**
   * End the current connection, established or not, and cancel the next one. The state is updated synchronously, so that a
   * stop and a reconnection never interleave. The promise returned is settled once the session is closed, and never rejects.
   */
  private closeConnection(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.connection.abort(new Error('Connection closed'));
    if (this.client) {
      this.sessionClosed = this.closeSession(this.client);
      this.client = null;
    }
    return this.sessionClosed;
  }

  private async closeSession(session: ClientSession): Promise<void> {
    try {
      await session.close();
    } catch (error: unknown) {
      this.logger.error(`Error closing OPC UA session: ${(error as Error).message}`);
    }
  }

  override async disconnect(): Promise<void> {
    await this.closeConnection();
    await super.disconnect();
  }

  async createSession(): Promise<ClientSession> {
    const { options, userIdentity } = await createSessionConfigs(
      this.connector.id,
      this.connector.name,
      this.connector.settings,
      this.connector.settings.writeTimeout,
      this.certificateService,
      this.opcuaServerTrust.connectionCheck()
    );
    this.logger.debug(`Connecting to OPC UA on ${this.connector.settings.url}`);
    return await createOPCUASession(this.connector.settings.url, userIdentity, options, this.connector.settings.connectionTimeout);
  }

  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    if (this.reconnectTimeout) {
      throw new OIBusError('Connector is reconnecting...', true);
    }
    const client = this.client;
    const { signal } = this.connection;
    if (!client) {
      // The connection in progress is about to succeed, or to schedule the next one: starting another one would break it
      throw new OIBusError('OPC UA client not connected yet. The connector cannot write values', true);
    }
    const values = JSON.parse(await streamToString(contentStream)) as Array<OIBusOPCUAValue>;
    for (const value of values) {
      try {
        try {
          nodeId = resolveNodeId(value.nodeId);
        } catch (error: unknown) {
          this.logger.error(`Error when parsing node ID ${value.nodeId}: ${(error as Error).message}`);
          continue;
        }

        // Read DataType
        const dataValue = await client.read({
          nodeId,
          attributeId: AttributeIds.DataType
        });

        // Extract and Validate Type
        if (!dataValue.value || !dataValue.value.value) {
          this.logger.error(`Could not read DataType for node ID "${nodeId}"`);
          continue;
        }

        // Handling Variant/DataType complexities might need casting, simplified here
        const dataType = dataValue.value.value.value as DataType;

        // Basic check if it's a valid enum value (might need stricter check depending on node-opcua version)
        if (!Object.values(DataType).includes(dataType)) {
          this.logger.error(`Invalid data type for node ID "${nodeId}"`);
          continue;
        }

        // Write the value to the node
        const writeResult = await client.write({
          nodeId,
          attributeId: AttributeIds.Value,
          value: {
            value: {
              dataType,
              value: value.value
            }
          }
        });

        if (writeResult.isGood()) {
          this.logger.trace(`Value "${value.value}" written successfully on node ID "${value.nodeId}"`);
        } else {
          this.logger.error(`Failed to write value "${value.value}" for node ID "${value.nodeId}": ${writeResult.name}`);
        }
      } catch (error: unknown) {
        const message = (error as Error).message;

        // Check for specific write errors
        if (message.includes('BadNodeId') || message.includes('BadAttributeId')) {
          this.logger.error(`Write error on node ID "${nodeId}": ${message}`);
          continue;
        }

        const oibusError = new OIBusError((error as Error).message, true);
        this.logger.error(`Unexpected OPC UA error: ${oibusError.message}`);
        // Otherwise the connection has already ended: the connector is stopping, or the reconnection is scheduled
        if (!signal.aborted) {
          await this.triggerReconnect();
        }
        throw oibusError;
      }
    }

    const dataTypes = await this.readDataTypes(resolvedValues);
    for (const value of resolvedValues) {
      const { dataType, error } = dataTypes.get(value.nodeKey)!;
      if (dataType === undefined) {
        this.logger.error(error);
      } else {
        await this.writeValue(value, dataType);
      }
    }
  }

  private async writeValue({ nodeId, source }: ResolvedValue, dataType: DataType): Promise<void> {
    try {
      const writeResult = await this.getClient().write({
        nodeId,
        attributeId: AttributeIds.Value,
        value: { value: { dataType, value: source.value } }
      });
      if (writeResult.isGood()) {
        this.logger.trace(`Value "${source.value}" written successfully on node ID "${source.nodeId}"`);
      } else {
        this.logger.error(`Failed to write value "${source.value}" for node ID "${source.nodeId}": ${writeResult.name}`);
      }
    } catch (error: unknown) {
      if (!isNodeError(error)) {
        throw error;
      }
      this.logger.error(`Write error on node ID "${nodeId}": ${(error as Error).message}`);
    }
  }

  /**
   * Read the data type of each node once, even when the content has several values for it. A node whose data type can not be
   * used is associated with the error to log for each of its values.
   */
  private async readDataTypes(values: Array<ResolvedValue>): Promise<Map<string, DataTypeResult>> {
    const dataTypes = new Map<string, DataTypeResult>();
    const nodes = Array.from(new Map(values.map(value => [value.nodeKey, value])).values());
    try {
      const batchSize = this.batchReads && nodes.length > 1 ? await this.getMaxNodesPerRead() : 1;
      for (let i = 0; i < nodes.length; i += batchSize) {
        await this.readDataTypeBatch(nodes.slice(i, i + batchSize), dataTypes);
      }
      this.batchReads = true;
    } catch (error: unknown) {
      this.batchReads = false;
      throw error;
    }
    return dataTypes;
  }

  /**
   * If the server refuses the request (because of one of its nodes, too many nodes...), send one request per node instead, so
   * that a node only fails because of itself. Without answer from the server, the error is thrown at once: sending other
   * requests would only delay the reconnection.
   */
  private async readDataTypeBatch(batch: Array<ResolvedValue>, dataTypes: Map<string, DataTypeResult>): Promise<void> {
    let dataValues: Array<DataValue>;
    try {
      dataValues = await this.getClient().read(batch.map(({ nodeId }) => ({ nodeId, attributeId: AttributeIds.DataType })));
    } catch (error: unknown) {
      if (batch.length > 1 && isRefusedByServer(error)) {
        this.logger.debug(`Read request on ${batch.length} nodes refused, sending one request per node: ${(error as Error).message}`);
        for (const value of batch) {
          await this.readDataTypeBatch([value], dataTypes);
        }
        return;
      }
      if (batch.length === 1 && isNodeError(error)) {
        dataTypes.set(batch[0].nodeKey, { error: `Write error on node ID "${batch[0].nodeId}": ${(error as Error).message}` });
        return;
      }
      throw error;
    }
    batch.forEach(({ nodeId, nodeKey }, index) => {
      const dataValue = dataValues[index];
      // Extract and Validate Type
      if (!dataValue?.value || !dataValue.value.value) {
        dataTypes.set(nodeKey, { error: `Could not read DataType for node ID "${nodeId}"` });
        return;
      }
      // Handling Variant/DataType complexities might need casting, simplified here
      const dataType = dataValue.value.value.value as DataType;
      // Basic check if it's a valid enum value (might need stricter check depending on node-opcua version)
      if (!Object.values(DataType).includes(dataType)) {
        dataTypes.set(nodeKey, { error: `Invalid data type for node ID "${nodeId}"` });
        return;
      }
      dataTypes.set(nodeKey, { dataType });
    });
  }

  /**
   * Number of nodes accepted by the server in a read request, read once per session. A server which has no limit (0), or does
   * not give it, gets batches of MAX_NODES_PER_READ nodes.
   */
  private async getMaxNodesPerRead(): Promise<number> {
    if (this.maxNodesPerRead === null) {
      let limit: unknown;
      try {
        const [dataValue] = await this.getClient().read([
          { nodeId: resolveNodeId(MAX_NODES_PER_READ_NODE_ID), attributeId: AttributeIds.Value }
        ]);
        limit = dataValue?.value?.value;
      } catch (error: unknown) {
        if (!isRefusedByServer(error)) {
          throw error;
        }
        this.logger.debug(`Could not read the operation limits of the OPCUA server: ${(error as Error).message}`);
      }
      this.maxNodesPerRead = typeof limit === 'number' && limit > 0 ? Math.min(limit, MAX_NODES_PER_READ) : MAX_NODES_PER_READ;
    }
    return this.maxNodesPerRead;
  }

  private async triggerReconnect(): Promise<void> {
    const sessionClosed = this.closeConnection();
    // Scheduled before the session is closed, for a stop in the meantime to cancel it. A server not trusted is not
    // reconnected to: trusting its identity restarts the connector
    if (this.connector.enabled && !this.isServerNotTrusted()) {
      this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
    }
    await sessionClosed;
    await super.disconnect();
  }
}

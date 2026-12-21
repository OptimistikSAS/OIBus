import NorthConnector from '../north-connector';
import { NorthOPCUASettings } from '../../../shared/model/north-settings.model';
import { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/engine.model';
import { NorthConnectorEntity } from '../../model/north-connector.model';
import {
  AttributeIds,
  ClientSession,
  DataType,
  DataValue,
  MessageSecurityMode,
  NodeId,
  OPCUAClient,
  resolveNodeId,
  StatusCodes,
  UserTokenType
} from 'node-opcua';
import { OIBusOPCUAValue } from '../../transformers/connector-types.model';
import type { ICacheService } from '../../model/cache.service.model';
import { createSessionConfigs } from '../../service/utils-opcua';
import { OIBusError } from '../../model/engine.model';
import { ReadStream } from 'node:fs';
import { streamToString } from '../../service/utils';

// Server_ServerCapabilities_OperationLimits_MaxNodesPerRead and MaxNodesPerWrite
const MAX_NODES_PER_READ_NODE_ID = 'ns=0;i=11705';
const MAX_NODES_PER_WRITE_NODE_ID = 'ns=0;i=11707';
const MAX_NODES_PER_REQUEST = 100;

interface OperationLimits {
  maxNodesPerRead: number;
  maxNodesPerWrite: number;
}

interface ResolvedValue {
  nodeId: NodeId;
  nodeKey: string;
  source: OIBusOPCUAValue;
}

interface ValueToWrite extends ResolvedValue {
  dataType: DataType;
}

type DataTypeResult = { dataType: DataType; error?: undefined } | { dataType?: undefined; error: string };

/**
 * Class NorthOPCUA - Write values in an OPCUA server
 */
export default class NorthOPCUA extends NorthConnector<NorthOPCUASettings> {
  private disconnecting = false;
  client: ClientSession | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private operationLimits: OperationLimits | null = null;

  constructor(connector: NorthConnectorEntity<NorthOPCUASettings>, cacheService: ICacheService) {
    super(connector, cacheService);
  }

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
        session = null;
      }
    }
    return { items };
  }

  override async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    try {
      this.client = await this.createSession();
      this.logger.info(`OPCUA North connector "${this.connector.name}" connected`);
      await super.connect();
    } catch (error: unknown) {
      this.logger.error(`Error while connecting to the OPCUA server: ${(error as Error).message}`);
      await this.triggerReconnect();
    }
  }

  override async disconnect(): Promise<void> {
    this.disconnecting = true;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    if (this.client) {
      await this.client.close();
      this.client = null;
    }
    this.operationLimits = null;

    await super.disconnect();
    this.disconnecting = false;
  }

  async createSession(): Promise<ClientSession> {
    const { options, userIdentity } = await createSessionConfigs(
      this.connector.id,
      this.connector.name,
      this.connector.settings,
      undefined
    );
    this.logger.debug(`Connecting to OPCUA on ${this.connector.settings.url}`);
    return await OPCUAClient.createSession(this.connector.settings.url, userIdentity, options);
  }

  async handleContent(fileStream: ReadStream, _cacheMetadata: CacheMetadata): Promise<void> {
    if (this.reconnectTimeout) {
      throw new OIBusError('Connector is reconnecting...', true);
    }
    const values = JSON.parse(await streamToString(fileStream)) as Array<OIBusOPCUAValue>;
    if (values.length === 0) {
      return;
    }
    try {
      await this.writeValues(values);
    } catch (error: unknown) {
      const oibusError = new OIBusError((error as Error).message, true);
      this.logger.error(`Unexpected OPCUA error: ${oibusError.message}`);
      await this.triggerReconnect();
      throw oibusError;
    }
  }

  private getClient(): ClientSession {
    if (!this.client) {
      throw new OIBusError('OPCUA client not set. The connector cannot write values', true);
    }
    return this.client;
  }

  /**
   * Write the values in batches: the data types of all the nodes are read first, then the values are written in their
   * original order. A value which cannot be written is logged and does not prevent the others from being written.
   */
  private async writeValues(values: Array<OIBusOPCUAValue>): Promise<void> {
    this.getClient();
    const resolvedValues: Array<ResolvedValue> = [];
    for (const value of values) {
      try {
        const nodeId = resolveNodeId(value.nodeId);
        resolvedValues.push({ nodeId, nodeKey: nodeId.toString(), source: value });
      } catch (error: unknown) {
        this.logger.error(`Error when parsing node ID ${value.nodeId}: ${(error as Error).message}`);
      }
    }

    const { maxNodesPerRead, maxNodesPerWrite } = await this.getOperationLimits();
    const dataTypes = await this.readDataTypes(resolvedValues, maxNodesPerRead);

    let batch: Array<ValueToWrite> = [];
    const nodesInBatch = new Set<string>();
    for (const value of resolvedValues) {
      const { dataType, error } = dataTypes.get(value.nodeKey)!;
      if (dataType === undefined) {
        this.logger.error(error);
        continue;
      }
      // OPC UA does not say in which order a server processes the values of a request, so the successive values of a node
      // are always sent in successive requests
      if (batch.length >= maxNodesPerWrite || nodesInBatch.has(value.nodeKey)) {
        await this.writeBatch(batch);
        batch = [];
        nodesInBatch.clear();
      }
      batch.push({ ...value, dataType });
      nodesInBatch.add(value.nodeKey);
    }
    await this.writeBatch(batch);
  }

  /**
   * Read the data type of each node once, even when the content has several values for it. A node whose data type can not be
   * used is associated with the error to log for each of its values.
   */
  private async readDataTypes(values: Array<ResolvedValue>, maxNodesPerRead: number): Promise<Map<string, DataTypeResult>> {
    const dataTypes = new Map<string, DataTypeResult>();
    const nodes = Array.from(new Map(values.map(value => [value.nodeKey, value])).values());
    for (let i = 0; i < nodes.length; i += maxNodesPerRead) {
      await this.runBatch(
        nodes.slice(i, i + maxNodesPerRead),
        batch => this.getClient().read(batch.map(({ nodeId }) => ({ nodeId, attributeId: AttributeIds.DataType }))),
        ({ nodeId, nodeKey }, dataValue) => {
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
        },
        ({ nodeKey }, error) => dataTypes.set(nodeKey, { error })
      );
    }
    return dataTypes;
  }

  private async writeBatch(values: Array<ValueToWrite>): Promise<void> {
    await this.runBatch(
      values,
      batch =>
        this.getClient().write(
          batch.map(({ nodeId, dataType, source }) => ({
            nodeId,
            attributeId: AttributeIds.Value,
            value: { value: { dataType, value: source.value } }
          }))
        ),
      ({ source }, writeResult) => {
        if (writeResult.isGood()) {
          this.logger.trace(`Value "${source.value}" written successfully on node ID "${source.nodeId}"`);
        } else {
          this.logger.error(`Failed to write value "${source.value}" for node ID "${source.nodeId}": ${writeResult.name}`);
        }
      },
      (_value, error) => this.logger.error(error)
    );
  }

  /**
   * Send one request for several nodes. If the request fails as a whole (request refused because of one of its nodes, too
   * large for the server, too long...), send one request per node instead, so that a node only fails because of itself.
   *
   * An error specific to a node is given to `onNodeError`, any other one is thrown.
   */
  private async runBatch<T extends ResolvedValue, R>(
    batch: Array<T>,
    request: (batch: Array<T>) => Promise<Array<R>>,
    onResult: (element: T, result: R) => void,
    onNodeError: (element: T, error: string) => void
  ): Promise<void> {
    if (batch.length === 0) {
      return;
    }
    let results: Array<R>;
    try {
      results = await request(batch);
    } catch (error: unknown) {
      const message = (error as Error).message;
      if (batch.length > 1) {
        this.logger.debug(`Request on ${batch.length} nodes failed, sending one request per node: ${message}`);
        for (const element of batch) {
          await this.runBatch([element], request, onResult, onNodeError);
        }
        return;
      }
      // Check for specific write errors
      if (message.includes('BadNodeId') || message.includes('BadAttributeId')) {
        onNodeError(batch[0], `Write error on node ID "${batch[0].nodeId}": ${message}`);
        return;
      }
      throw error;
    }
    batch.forEach((element, index) => onResult(element, results[index]));
  }

  /**
   * Number of nodes accepted by the server in a request, read once per session. A server which has no limit (0), or does not
   * give it, gets batches of MAX_NODES_PER_REQUEST nodes.
   */
  private async getOperationLimits(): Promise<OperationLimits> {
    if (!this.operationLimits) {
      const toLimit = (dataValue: DataValue | undefined): number => {
        const limit = dataValue?.value?.value;
        return typeof limit === 'number' && limit > 0 ? Math.min(limit, MAX_NODES_PER_REQUEST) : MAX_NODES_PER_REQUEST;
      };
      let dataValues: Array<DataValue> = [];
      try {
        dataValues = await this.getClient().read(
          [MAX_NODES_PER_READ_NODE_ID, MAX_NODES_PER_WRITE_NODE_ID].map(nodeId => ({
            nodeId: resolveNodeId(nodeId),
            attributeId: AttributeIds.Value
          }))
        );
      } catch (error: unknown) {
        this.logger.debug(`Could not read the operation limits of the OPCUA server: ${(error as Error).message}`);
      }
      this.operationLimits = { maxNodesPerRead: toLimit(dataValues[0]), maxNodesPerWrite: toLimit(dataValues[1]) };
    }
    return this.operationLimits;
  }

  private async triggerReconnect(): Promise<void> {
    await this.disconnect();
    if (!this.disconnecting && this.connector.enabled && !this.reconnectTimeout) {
      this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
    }
  }
}

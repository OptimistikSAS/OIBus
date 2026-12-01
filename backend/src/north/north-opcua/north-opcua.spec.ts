import assert from 'node:assert/strict';
import type { ReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { ClientSession, OPCUAClient } from 'node-opcua';
// The enums come from the node-opcua sub-packages: loading the whole node-opcua costs ~0.7 s
import { AttributeIds } from 'node-opcua-data-model';
import { StatusCodes } from 'node-opcua-status-code';
import { MessageSecurityMode, UserTokenType } from 'node-opcua-types';
import { DataType } from 'node-opcua-variant';

import type { NorthOPCUASettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import type CertificateService from '../../service/certificate.service';
import type * as Utils from '../../service/utils';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { buildNorthEntity, createMock, mockModule, reloadModule, seq } from '../../tests/utils/test-utils';
import type { OIBusOPCUAValue } from '../../transformers/connector-types.model';
import type NorthOPCUAClass from './north-opcua';

const nodeRequire = createRequire(import.meta.url);

// The stream is only handed to the (mocked) streamToString
const readStream = {} as ReadStream;
const metadata: CacheMetadata = {
  contentFile: 'file.json',
  contentSize: 100,
  numberOfElement: 1,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'opcua'
};

type AsyncMock = Mock<(...args: Array<unknown>) => Promise<unknown>>;

describe('NorthOPCUA', () => {
  let certificateService: CertificateService;
  let NorthOPCUA: typeof NorthOPCUAClass;
  let north: NorthOPCUAClass;
  let logger: PinoLogger;
  let session: ClientSession;
  let sessionClose: AsyncMock;
  let sessionRead: AsyncMock;
  let sessionWrite: AsyncMock;
  let createSessionConfigs: AsyncMock;
  let createOPCUASession: AsyncMock;
  // The validation of the certificate of the server (tested in utils-opcua.spec.ts): the connector delegates to it
  let opcuaServerTrust: {
    retrieveServerIdentity: Mock<() => Promise<ServerIdentity | null>>;
    status: Mock<(presented: ServerIdentity) => ServerIdentityTrustStatus>;
    connectionCheck: Mock<() => (chain: Array<Buffer>) => boolean>;
  };
  let opcuaServerTrustArgs: Array<unknown>;
  let resolveNodeId: Mock<(id: unknown) => unknown>;
  let createOPCUAClient: Mock<() => unknown>;
  let streamToString: Mock<typeof Utils.streamToString>;

  // Real enums, mocked client and node id resolution
  const nodeOpcuaExports: Record<string, unknown> = {
    __esModule: true,
    AttributeIds,
    DataType,
    MessageSecurityMode,
    StatusCodes,
    UserTokenType
  };
  const utilsOpcuaExports: Record<string, unknown> = {};
  const utilsExports: typeof Utils = { ...nodeRequire('../../service/utils') };

  before(() => {
    mockModule(nodeRequire, 'node-opcua', nodeOpcuaExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/utils-opcua', utilsOpcuaExports);
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    NorthOPCUA = reloadModule<{ default: typeof NorthOPCUAClass }>(nodeRequire, './north-opcua').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    sessionClose = mock.fn(async () => undefined);
    sessionRead = mock.fn(async () => ({}));
    sessionWrite = mock.fn(async () => ({ isGood: () => true, name: 'Good' }));
    session = createMock<ClientSession>({ close: sessionClose, read: sessionRead, write: sessionWrite });
    createSessionConfigs = mock.fn(async () => ({ options: {}, userIdentity: {} }));
    createOPCUASession = mock.fn(async () => session);
    opcuaServerTrust = {
      retrieveServerIdentity: mock.fn(async (): Promise<ServerIdentity | null> => null),
      status: mock.fn((_presented: ServerIdentity): ServerIdentityTrustStatus => 'unknown'),
      connectionCheck: mock.fn(() => (_chain: Array<Buffer>) => true)
    };
    resolveNodeId = mock.fn((id: unknown) => id);
    createOPCUAClient = mock.fn(() => null);
    streamToString = mock.fn(async () => '[]');

    Object.assign(nodeOpcuaExports, { resolveNodeId, OPCUAClient: { create: createOPCUAClient } });
    Object.assign(utilsOpcuaExports, {
      createSessionConfigs,
      createOPCUASession,
      OPCUAServerTrust: function (...args: Array<unknown>) {
        opcuaServerTrustArgs = args;
        return opcuaServerTrust;
      }
    });
    // delay: super.connect() waits for runMinDelay before checking the cache, and setTimeout is mocked
    Object.assign(utilsExports, { streamToString, delay: async () => undefined });
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    certificateService = createMock<CertificateService>();
    north = new NorthOPCUA(
      buildNorthEntity<NorthOPCUASettings>('opcua', {
        url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
        connectionTimeout: 15000,
        writeTimeout: 15000,
        retryInterval: 10000,
        authentication: { type: 'none', password: null },
        securityMode: 'none',
        securityPolicy: 'none',
        keepSessionAlive: false
      }),
      createCacheServiceMock(),
      certificateService
    );
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  /** Makes handleContent read these values and write them with the mocked session */
  const prepareContent = (values: Array<OIBusOPCUAValue>) => {
    streamToString.mock.mockImplementation(async () => JSON.stringify(values));
    north.client = session;
  };

  /** Makes testConnection discover these endpoints */
  const mockEndpoints = (endpoints: Array<unknown>) => {
    const endpointClient = createMock<OPCUAClient>({ getEndpoints: async () => endpoints });
    createOPCUAClient.mock.mockImplementation(() => endpointClient);
    return endpointClient;
  };

  it('should return correct types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['opcua']);
  });

  it('should properly connect', async () => {
    north['reconnectTimeout'] = setTimeout(() => null);
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.strictEqual(createSessionConfigs.mock.calls.length, 1);
    assert.strictEqual(createSessionConfigs.mock.calls[0].arguments[3], north['connector'].settings.writeTimeout);
    // the certificate of the store selected in the settings
    assert.strictEqual(createSessionConfigs.mock.calls[0].arguments[4], certificateService);
    assert.strictEqual(createOPCUASession.mock.calls.length, 1);
    assert.strictEqual(createOPCUASession.mock.calls[0].arguments[3], north['connector'].settings.connectionTimeout);
    assert.ok(logger.info.mock.calls.some(c => (c.arguments[0] as string).includes('connected')));
    // reconnectTimeout cleared — should be null after successful connect
    assert.strictEqual(north['reconnectTimeout'], null);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should handle connection error and trigger reconnect', async () => {
    createOPCUASession.mock.mockImplementationOnce(async () => {
      throw new Error('Session creation failed');
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error while connecting to the OPC UA server: Session creation failed'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // reconnect timeout should be set
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  it('should not reconnect if disconnecting', async () => {
    createOPCUASession.mock.mockImplementationOnce(async () => {
      throw new Error('Fail');
    });
    north['disconnecting'] = true;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // No reconnect timeout set because disconnecting is true
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  describe('server identity trust', () => {
    const presented: ServerIdentity = {
      type: 'x509',
      fingerprint: 'AB:CD:EF',
      details: {
        subject: 'CN=server',
        issuer: 'CN=server',
        serialNumber: '01',
        validFrom: testData.constants.dates.DATE_1,
        validTo: testData.constants.dates.DATE_2,
        uris: ['urn:server'],
        dnsNames: [],
        ipAddresses: [],
        selfSigned: true
      }
    };
    const getConnectionCheck = () => createSessionConfigs.mock.calls[0].arguments[5] as (chain: Array<Buffer>) => boolean;

    it('should validate the certificate of the server with its settings, the store and the identity trusted in its form', () => {
      const [getSettings, getFormIdentity, store, verifier] = opcuaServerTrustArgs as [
        () => NorthOPCUASettings,
        () => ServerIdentity | null,
        CertificateService,
        unknown
      ];
      assert.strictEqual(getSettings(), north['connector'].settings);
      assert.strictEqual(store, certificateService);
      assert.strictEqual(verifier, north.serverIdentityVerifier);
      assert.strictEqual(getFormIdentity(), null);
      north.trustFormServerIdentity(presented);
      assert.strictEqual(getFormIdentity(), presented);
    });

    it('should check the certificate of the server when creating a session', async () => {
      const check = (_chain: Array<Buffer>) => false;
      opcuaServerTrust.connectionCheck.mock.mockImplementationOnce(() => check);

      await north.createSession();

      assert.strictEqual(opcuaServerTrust.connectionCheck.mock.calls.length, 1);
      assert.strictEqual(getConnectionCheck(), check);
    });

    it('should retrieve the identity of the server, and how it compares with the certificate trusted', async () => {
      opcuaServerTrust.retrieveServerIdentity.mock.mockImplementationOnce(async () => presented);
      opcuaServerTrust.status.mock.mockImplementationOnce(() => 'changed');

      assert.deepStrictEqual(await north.retrieveServerIdentity(), presented);
      assert.strictEqual(north.getServerIdentityTrustStatus(presented), 'changed');
      assert.deepStrictEqual(opcuaServerTrust.status.mock.calls[0].arguments, [presented]);
    });

    it('should not schedule a reconnect after a connection refused for a server not trusted', async () => {
      // The server certificate is checked during the session creation, before any credential is sent
      createOPCUASession.mock.mockImplementationOnce(async () => {
        north.serverIdentityVerifier.verify(presented, null);
        throw new Error('server certificate refused');
      });
      const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

      await north.connect();

      assert.ok(
        logger.error.mock.calls.some(c => c.arguments[0] === 'Error while connecting to the OPC UA server: server certificate refused')
      );
      assert.strictEqual(disconnectMock.mock.calls.length, 1);
      assert.strictEqual(north.isServerNotTrusted(), true);
      assert.deepStrictEqual(north.getPendingServerIdentity(), { identity: presented, status: 'unknown' });
      assert.strictEqual(north['reconnectTimeout'], null);
    });
  });

  it('should properly disconnect', async () => {
    north.client = session;
    north['reconnectTimeout'] = setTimeout(() => null);

    await north.disconnect();

    assert.strictEqual(sessionClose.mock.calls.length, 1);
    assert.strictEqual(north.client, null);
  });

  it('should throw error if connector is in reconnecting state', async () => {
    north['reconnectTimeout'] = setTimeout(() => null);

    await assert.rejects(north.handleContent(readStream, metadata), /Connector is reconnecting\.\.\./);
  });

  it('should throw error if client is not set', async () => {
    prepareContent([
      { nodeId: 'ns=1;s=Tag1', value: 123 },
      { nodeId: 'ns=1;s=Tag2', value: 456 }
    ]);
    north.client = null;

    await assert.rejects(north.handleContent(readStream, metadata), /OPC UA client not set/);
  });

  it('should handle content success', async () => {
    prepareContent([
      { nodeId: 'ns=1;s=Tag1', value: 123 },
      { nodeId: 'ns=1;s=Tag2', value: 456 },
      { nodeId: 'ns=1;s=Tag2', value: 456 },
      { nodeId: 'ns=1;s=Tag3', value: 789 },
      { nodeId: 'ns=1;s=Tag4', value: 111 }
    ]);
    // Tag1: returns {value: 'bad'} → dataValue.value = 'bad', dataValue.value.value = undefined → "Could not read DataType"
    // Tag2: returns value but DataType string not in enum → "Invalid data type"
    // Tag3: valid DataType.Double but write fails
    // Tag4: valid DataType.Double and write succeeds
    sessionRead.mock.mockImplementation(
      seq<Promise<{ value: unknown }>>(
        async () => ({ value: 'bad' }),
        async () => ({ value: { value: { value: 'Bad' } } }),
        async () => ({ value: { value: { value: DataType.Double } } }),
        async () => ({ value: { value: { value: DataType.Double } } })
      )
    );
    sessionWrite.mock.mockImplementation(
      seq(
        async () => ({ isGood: () => false, name: 'Bad' }),
        async () => ({ isGood: () => true, name: 'Good' })
      )
    );

    await north.handleContent(readStream, metadata);

    // Tag1: read called with correct args
    assert.deepStrictEqual(sessionRead.mock.calls[0].arguments[0], { nodeId: 'ns=1;s=Tag1', attributeId: AttributeIds.DataType });
    // Tag4: write called with correct args (second write call, index 1)
    assert.deepStrictEqual(sessionWrite.mock.calls[1].arguments[0], {
      nodeId: 'ns=1;s=Tag4',
      attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType.Double, value: 111 } }
    });
    assert.ok(logger.error.mock.calls.some(c => (c.arguments[0] as string).includes('Could not read DataType for node ID "ns=1;s=Tag1"')));
    assert.ok(logger.error.mock.calls.some(c => (c.arguments[0] as string).includes('Invalid data type for node ID "ns=1;s=Tag2"')));
    assert.ok(
      logger.error.mock.calls.some(c => (c.arguments[0] as string).includes('Failed to write value "789" for node ID "ns=1;s=Tag3"'))
    );
    assert.ok(
      logger.trace.mock.calls.some(c => (c.arguments[0] as string).includes('Value "111" written successfully on node ID "ns=1;s=Tag4"'))
    );
  });

  it('should handle bad node IDs without disconnecting', async () => {
    prepareContent([{ nodeId: 'bad-node', value: 123 }]);
    resolveNodeId.mock.mockImplementationOnce(() => {
      throw new Error('BadNodeId');
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.handleContent(readStream, metadata);

    assert.ok(logger.error.mock.calls.some(c => (c.arguments[0] as string).includes('Error when parsing node ID')));
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should handle write error without disconnecting', async () => {
    prepareContent([{ nodeId: 'bad-node', value: 123 }]);
    sessionRead.mock.mockImplementation(async () => {
      throw new Error('BadNodeId');
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.handleContent(readStream, metadata);

    assert.ok(logger.error.mock.calls.some(c => (c.arguments[0] as string).includes('Write error on node ID "bad-node": BadNodeId')));
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should handle critical errors and trigger reconnect', async () => {
    prepareContent([{ nodeId: 'tag1', value: 123 }]);
    sessionRead.mock.mockImplementation(async () => {
      throw new Error('Connection Lost');
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await assert.rejects(north.handleContent(readStream, metadata), /Connection Lost/);

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Unexpected OPC UA error: Connection Lost'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // reconnect timeout should be set
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  describe('batches', () => {
    interface NodeRequest {
      nodeId: string;
      attributeId: AttributeIds;
      value?: { value: { value: unknown } };
    }
    const metadata = { contentFile: 'f', contentSize: 0, numberOfElement: 0, createdAt: '', contentType: 'opcua' };
    const good = { isGood: () => true, name: 'Good' };

    /** Serve the operation limits and a Double data type for each node, and return the nodes of the other read requests */
    const mockReads = (
      limits: Array<unknown> | Error,
      onRead: (nodeIds: Array<string>) => void = () => undefined
    ): Array<Array<string>> => {
      const requests: Array<Array<string>> = [];
      sessionReadMock.mock.mockImplementation(async (nodes: Array<NodeRequest>) => {
        if (nodes[0].attributeId === AttributeIds.Value) {
          if (limits instanceof Error) throw limits;
          return limits.map(value => ({ value: { value } }));
        }
        const nodeIds = nodes.map(node => node.nodeId);
        requests.push(nodeIds);
        onRead(nodeIds);
        return nodes.map(() => ({ value: { value: { value: DataType.Double } } }));
      });
      return requests;
    };

    /** Error of node-opcua when the server answers that it refuses the request */
    const refusal = (message: string) => Object.assign(new Error(message), { response: {} });

    /** Accept each write request, and return the values written, in order */
    const mockWrites = (onWrite: (nodeId: string) => void = () => undefined): Array<string> => {
      const requests: Array<string> = [];
      sessionWriteMock.mock.mockImplementation(async (node: NodeRequest) => {
        requests.push(`${node.nodeId}=${node.value!.value.value}`);
        onWrite(node.nodeId);
        return good;
      });
      return requests;
    };

    const send = async (values: Array<{ nodeId: string; value: unknown }>) => {
      streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));
      await north.handleContent({} as ReadStream, metadata);
    };

    const errors = () => logger.error.mock.calls.map(c => c.arguments[0]);
    const range = (length: number) => Array.from({ length }, (_, i) => ({ nodeId: `n${i}`, value: i }));

    beforeEach(() => {
      (north as unknown as { client: ClientSession })['client'] = mockSession;
    });

    it('should not send any request for an empty content', async () => {
      await send([]);
      assert.strictEqual(sessionReadMock.mock.calls.length, 0);
      assert.strictEqual(sessionWriteMock.mock.calls.length, 0);
    });

    const readLimits = () =>
      sessionReadMock.mock.calls.filter(c => (c.arguments[0] as Array<NodeRequest>)[0].attributeId === AttributeIds.Value).length;

    it('should respect the operation limits of the server, read once per session', async () => {
      const reads = mockReads([4]);
      const writes = mockWrites();

      await send(range(10));
      assert.deepStrictEqual(
        reads.map(request => request.length),
        [4, 4, 2]
      );
      assert.deepStrictEqual(
        writes,
        range(10).map(({ nodeId, value }) => `${nodeId}=${value}`)
      );

      await send(range(2));
      assert.strictEqual(readLimits(), 1);

      await north.disconnect();
      (north as unknown as { client: ClientSession })['client'] = mockSession;
      await send(range(2));
      assert.strictEqual(readLimits(), 2);
    });

    it('should not read the operation limits for a single node', async () => {
      const reads = mockReads([4]);
      const writes = mockWrites();
      await send([
        { nodeId: 'a', value: 1 },
        { nodeId: 'a', value: 2 }
      ]);
      assert.strictEqual(readLimits(), 0);
      assert.deepStrictEqual(reads, [['a']]);
      assert.deepStrictEqual(writes, ['a=1', 'a=2']);
    });

    it('should use batches of 100 nodes when the server has no limit, a higher one, or does not give it', async () => {
      for (const limits of [[0], [5000], [null], [], refusal('BadNodeIdUnknown')]) {
        const reads = mockReads(limits);
        mockWrites();
        await send(range(250));
        assert.deepStrictEqual(
          reads.map(request => request.length),
          [100, 100, 50]
        );
        await north.disconnect();
        (north as unknown as { client: ClientSession })['client'] = mockSession;
      }
      assert.deepStrictEqual(errors(), []);
    });

    it('should write each value after the answer to the previous one, in the order of the content', async () => {
      const reads = mockReads([0]);
      const writes: Array<string> = [];
      let writing = false;
      sessionWriteMock.mock.mockImplementation(async (node: NodeRequest) => {
        assert.strictEqual(writing, false);
        writing = true;
        await Promise.resolve();
        writes.push(`${node.nodeId}=${node.value!.value.value}`);
        writing = false;
        return good;
      });

      await send([
        { nodeId: 'a', value: 1 },
        { nodeId: 'b', value: 1 },
        { nodeId: 'a', value: 2 },
        { nodeId: 'c', value: 1 },
        { nodeId: 'b', value: 2 },
        { nodeId: 'b', value: 3 }
      ]);

      assert.deepStrictEqual(reads, [['a', 'b', 'c']]);
      assert.deepStrictEqual(writes, ['a=1', 'b=1', 'a=2', 'c=1', 'b=2', 'b=3']);
    });

    it('should send one request per node when the server refuses a read request because of one of them', async () => {
      const failOn = (badNode: string) => (nodeIds: Array<string> | string) => {
        if (nodeIds.includes(badNode)) throw refusal('BadNodeIdInvalid');
      };
      const reads = mockReads([0], failOn('n1'));
      const writes = mockWrites(failOn('n2'));
      const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

      await send([...range(4), { nodeId: 'n1', value: 10 }]);

      assert.deepStrictEqual(reads, [['n0', 'n1', 'n2', 'n3'], ['n0'], ['n1'], ['n2'], ['n3']]);
      assert.deepStrictEqual(writes, ['n0=0', 'n2=2', 'n3=3']);
      assert.deepStrictEqual(errors(), [
        'Write error on node ID "n1": BadNodeIdInvalid',
        'Write error on node ID "n2": BadNodeIdInvalid',
        'Write error on node ID "n1": BadNodeIdInvalid'
      ]);
      assert.strictEqual(disconnectMock.mock.calls.length, 0);
    });

    it('should reconnect at the first read without answer, then read the data types one by one', async () => {
      const timeout = new Error('Transaction has timed out');
      const disconnectMock = mock.method(north, 'disconnect', async () => undefined);
      const reconnected = () => {
        clearTimeout(north['reconnectTimeout']!);
        north['reconnectTimeout'] = null;
      };
      const writes = mockWrites();

      // The server cannot answer in time to a request on several nodes
      const reads = mockReads([0], nodeIds => {
        if (nodeIds.length > 1) throw timeout;
      });
      await assert.rejects(send(range(3)), /timed out/);
      assert.deepStrictEqual(reads, [['n0', 'n1', 'n2']]);
      assert.deepStrictEqual(writes, []);
      assert.strictEqual(disconnectMock.mock.calls.length, 1);

      reconnected();
      await send(range(3));
      assert.deepStrictEqual(reads.slice(1), [['n0'], ['n1'], ['n2']]);
      assert.deepStrictEqual(writes, ['n0=0', 'n1=1', 'n2=2']);

      // Batches are used again after a success
      const nextReads = mockReads([0]);
      await send(range(3));
      assert.deepStrictEqual(nextReads, [['n0', 'n1', 'n2']]);
    });

    it('should reconnect without any other request when the operation limits get no answer', async () => {
      const reads = mockReads(new Error('Transaction has timed out'));
      const writes = mockWrites();
      const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

      await assert.rejects(send(range(3)), /timed out/);

      assert.strictEqual(sessionReadMock.mock.calls.length, 1);
      assert.deepStrictEqual(reads, []);
      assert.deepStrictEqual(writes, []);
      assert.strictEqual(disconnectMock.mock.calls.length, 1);
    });

    it('should not send a value again, nor the next ones, when a write gets no answer', async () => {
      mockReads([0]);
      const writes = mockWrites(nodeId => {
        if (nodeId === 'n1') throw new Error('Transaction has timed out');
      });
      const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

      await assert.rejects(send(range(3)), /timed out/);

      assert.deepStrictEqual(writes, ['n0=0', 'n1=1']);
      assert.deepStrictEqual(errors(), ['Unexpected OPCUA error: Transaction has timed out']);
      assert.strictEqual(disconnectMock.mock.calls.length, 1);
    });

    it('should fail when the connector is disconnected between two requests', async () => {
      mockReads([0]);
      const writes = mockWrites(() => {
        (north as unknown as { client: ClientSession | null })['client'] = null;
      });

      await assert.rejects(send(range(4)), /OPCUA client not set/);

      assert.deepStrictEqual(writes, ['n0=0']);
    });
  });

  it('should properly test connection', async () => {
    await north.testConnection();

    assert.strictEqual(createOPCUASession.mock.calls.length, 1);
    assert.strictEqual(sessionClose.mock.calls.length, 1);
  });

  it('should discover endpoints and populate security info in test connection', async () => {
    const endpointClient = mockEndpoints([
      {
        securityMode: MessageSecurityMode.None,
        securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
        userIdentityTokens: [{ tokenType: UserTokenType.Anonymous }, { tokenType: UserTokenType.UserName }]
      },
      {
        securityMode: MessageSecurityMode.SignAndEncrypt,
        securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
        userIdentityTokens: [{ tokenType: UserTokenType.Certificate }]
      }
    ]);

    const result = await north.testConnection();

    assert.ok(result.items.some(item => item.key === 'SecurityModes'));
    assert.ok(result.items.some(item => item.key === 'SecurityPolicies'));
    assert.ok(result.items.some(item => item.key === 'AuthenticationModes'));
    assert.strictEqual(endpointClient.connect.mock.calls.length, 1);
    assert.strictEqual(endpointClient.getEndpoints.mock.calls.length, 1);
    assert.strictEqual(endpointClient.disconnect.mock.calls.length, 1);
  });

  it('should populate server build info items when dataValues report Good status', async () => {
    const buildInfoDate = new Date('2024-01-01T00:00:00.000Z');
    const good = (value: unknown) => ({ statusCode: { value: StatusCodes.Good.value }, value: { value } });
    sessionRead.mock.mockImplementation(async () => [
      good(0), // State -> Running
      good('Acme Corp'), // ManufacturerName
      good('OIBus Simulation Server'), // ProductName
      good(buildInfoDate), // SoftwareVersion (Date branch)
      good('42') // BuildNumber
    ]);

    const result = await north.testConnection();

    assert.deepStrictEqual(
      result.items.find(item => item.key === 'State'),
      { key: 'State', value: 'Running' }
    );
    assert.deepStrictEqual(
      result.items.find(item => item.key === 'ManufacturerName'),
      { key: 'ManufacturerName', value: 'Acme Corp' }
    );
    assert.deepStrictEqual(
      result.items.find(item => item.key === 'ProductName'),
      { key: 'ProductName', value: 'OIBus Simulation Server' }
    );
    assert.deepStrictEqual(
      result.items.find(item => item.key === 'SoftwareVersion'),
      { key: 'SoftwareVersion', value: buildInfoDate.toISOString() }
    );
    assert.deepStrictEqual(
      result.items.find(item => item.key === 'BuildNumber'),
      { key: 'BuildNumber', value: '42' }
    );
    assert.strictEqual(sessionRead.mock.calls.length, 1);
    assert.strictEqual(sessionClose.mock.calls.length, 1);
  });

  it('should fall back to raw value when server state is not in the known labels', async () => {
    // State -> unknown, falls back to String(raw)
    sessionRead.mock.mockImplementation(async () => [{ statusCode: { value: StatusCodes.Good.value }, value: { value: 42 } }]);

    const result = await north.testConnection();

    assert.deepStrictEqual(
      result.items.find(item => item.key === 'State'),
      { key: 'State', value: '42' }
    );
  });

  it('should still test the connection when the server build info cannot be read', async () => {
    sessionRead.mock.mockImplementation(async () => {
      throw new Error('BadNodeIdUnknown');
    });

    const result = await north.testConnection();

    const buildInfoKeys = ['State', 'ManufacturerName', 'ProductName', 'SoftwareVersion', 'BuildNumber'];
    assert.ok(!result.items.some(item => buildInfoKeys.includes(item.key)));
    assert.strictEqual(sessionRead.mock.calls.length, 1);
  });

  it('should fall back to raw values for endpoint discovery when security mode, policy uri and identity tokens are unmapped or missing', async () => {
    mockEndpoints([
      { securityMode: MessageSecurityMode.Invalid, securityPolicyUri: undefined, userIdentityTokens: undefined },
      { securityMode: MessageSecurityMode.None, securityPolicyUri: 'no-hash-policy-uri', userIdentityTokens: [{ tokenType: 99 }] }
    ]);

    const result = await north.testConnection();

    const securityModes = result.items.find(item => item.key === 'SecurityModes');
    assert.ok(securityModes?.value.includes(String(MessageSecurityMode.Invalid)));
    const securityPolicies = result.items.find(item => item.key === 'SecurityPolicies');
    assert.ok(securityPolicies?.value.includes('no-hash-policy-uri'));
    const authModes = result.items.find(item => item.key === 'AuthenticationModes');
    assert.ok(authModes?.value.includes('99'));
  });

  it('should throw error if test fails', async () => {
    createOPCUASession.mock.mockImplementation(async () => {
      throw new Error('Auth failed');
    });

    await assert.rejects(north.testConnection(), /Auth failed/);
  });
});

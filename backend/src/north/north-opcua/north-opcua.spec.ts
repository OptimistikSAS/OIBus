import assert from 'node:assert/strict';
import { ReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { ClientSession } from 'node-opcua';
import { AttributeIds, DataType, MessageSecurityMode, SecurityPolicy, StatusCodes, UserTokenType } from 'node-opcua';

import type { NorthOPCUASettings } from '../../../shared/model/connector/north-settings.model';

import type { NorthConnectorEntity } from '../../model/north-connector.model';
import nodeOPCUAMock from '../../tests/__mocks__/node-opcua.mock';
import CacheServiceMock from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import OIBusTransformerMock from '../../tests/__mocks__/service/transformers/oibus-transformer.mock';
import testData from '../../tests/utils/test-data';
import { buildNorthEntity, mockModule, reloadModule, seq } from '../../tests/utils/test-utils';
import type { OIBusOPCUAValue } from '../../transformers/connector-types.model';
import type NorthOPCUAClass from './north-opcua';

const nodeRequire = createRequire(import.meta.url);

const resolveNodeIdMock = mock.fn((id: unknown) => id);

const nodeOpcuaExports = {
  __esModule: true,
  ...nodeOPCUAMock,
  DataType,
  StatusCodes,
  SecurityPolicy,
  AttributeIds,
  MessageSecurityMode,
  UserTokenType,
  resolveNodeId: resolveNodeIdMock
};

const opcuaOptions = {
  applicationName: 'OIBus',
  clientName: 'connectorName-connectorId',
  connectionStrategy: { initialDelay: 1000, maxRetry: 1 },
  securityMode: 1,
  securityPolicy: 'none',
  endpointMustExist: false,
  keepSessionAlive: false
};
const opcuaUserIdentity = { type: 0 };

describe('NorthOPCUA', () => {
  let NorthOPCUA: typeof NorthOPCUAClass;
  let north: NorthOPCUAClass;
  let configuration: NorthConnectorEntity<NorthOPCUASettings>;
  let mockSession: ClientSession;
  let sessionCloseMock: ReturnType<typeof mock.fn>;
  let sessionReadMock: ReturnType<typeof mock.fn>;
  let sessionWriteMock: ReturnType<typeof mock.fn>;

  const logger = new PinoLogger();
  const cacheService = new CacheServiceMock();
  const oiBusTransformer = new OIBusTransformerMock();

  const createSessionConfigsFn = mock.fn(() => ({ options: opcuaOptions, userIdentity: opcuaUserIdentity }));
  const streamToStringFn = mock.fn(async () => '[]');

  const transformerExports = {
    createTransformer: mock.fn(() => oiBusTransformer)
  };

  const utilsExports = {
    streamToString: streamToStringFn,
    checkAge: mock.fn(() => true),
    compress: mock.fn(async () => undefined),
    delay: mock.fn(async () => undefined),
    generateIntervals: mock.fn(() => []),
    groupItemsByGroup: mock.fn(() => []),
    validateCronExpression: mock.fn(() => ({ expression: '' }))
  };

  const utilsOpcuaExports = {
    createSessionConfigs: createSessionConfigsFn,
    createOPCUASession: mock.fn(async (..._args: Array<unknown>): Promise<unknown> => ({}))
  };

  before(() => {
    mockModule(nodeRequire, 'node-opcua', nodeOpcuaExports);
    // crypto is used with randomUUID — mock via mock.method in beforeEach
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/utils-opcua', utilsOpcuaExports);
    mockModule(nodeRequire, '../../service/transformer.service', transformerExports);
    mockModule(nodeRequire, '../../service/cache/cache.service', {
      __esModule: true,
      default: function () {
        return cacheService;
      }
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    NorthOPCUA = reloadModule<{ default: typeof NorthOPCUAClass }>(nodeRequire, './north-opcua').default;
  });

  beforeEach(() => {
    // Reset all mock calls
    resolveNodeIdMock.mock.resetCalls();
    resolveNodeIdMock.mock.mockImplementation((id: unknown) => id);

    createSessionConfigsFn.mock.resetCalls();
    createSessionConfigsFn.mock.mockImplementation(() => ({ options: opcuaOptions, userIdentity: opcuaUserIdentity }));

    streamToStringFn.mock.resetCalls();
    streamToStringFn.mock.mockImplementation(async () => '[]');

    transformerExports.createTransformer.mock.resetCalls();
    transformerExports.createTransformer.mock.mockImplementation(() => oiBusTransformer);

    utilsOpcuaExports.createOPCUASession.mock.resetCalls();
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => mockSession);
    nodeOPCUAMock.OPCUAClient.create.mock.resetCalls();
    nodeOPCUAMock.OPCUAClient.create.mock.mockImplementation(() => null as unknown);

    logger.trace.mock.resetCalls();
    logger.debug.mock.resetCalls();
    logger.info.mock.resetCalls();
    logger.warn.mock.resetCalls();
    logger.error.mock.resetCalls();

    // Mock crypto.randomUUID in-place
    mock.method(nodeRequire('crypto'), 'randomUUID', () => 'randomUUID');

    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    configuration = buildNorthEntity<NorthOPCUASettings>('opcua', {
      url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
      retryInterval: 10000,
      authentication: { type: 'none', password: null },
      securityMode: 'none',
      securityPolicy: 'none',
      keepSessionAlive: false
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sessionCloseMock = mock.fn(async (..._args: Array<any>) => undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sessionReadMock = mock.fn(async (..._args: Array<any>) => ({}));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sessionWriteMock = mock.fn(async (..._args: Array<any>) => ({ isGood: () => true, name: 'Good' }));
    mockSession = {
      close: sessionCloseMock,
      read: sessionReadMock,
      write: sessionWriteMock
    } as unknown as ClientSession;

    // Re-apply createSession to pick up the new mockSession
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => mockSession);

    north = new NorthOPCUA(configuration, cacheService);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
    cacheService.cacheSizeEventEmitter.removeAllListeners();
  });

  it('should return correct types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['opcua']);
  });

  it('should properly connect', async () => {
    (north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'] = setTimeout(() => null);
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.strictEqual(createSessionConfigsFn.mock.calls.length, 1);
    assert.strictEqual(utilsOpcuaExports.createOPCUASession.mock.calls.length, 1);
    assert.ok(logger.info.mock.calls.some(c => (c.arguments[0] as string).includes('connected')));
    // reconnectTimeout cleared — should be null after successful connect
    assert.strictEqual((north as unknown as { reconnectTimeout: null })['reconnectTimeout'], null);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should handle connection error and trigger reconnect', async () => {
    const error = new Error('Session creation failed');
    utilsOpcuaExports.createOPCUASession.mock.mockImplementationOnce(async () => {
      throw error;
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error while connecting to the OPCUA server: Session creation failed'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // reconnect timeout should be set
    assert.notStrictEqual((north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'], null);
  });

  it('should not reconnect if disconnecting', async () => {
    utilsOpcuaExports.createOPCUASession.mock.mockImplementationOnce(async () => {
      throw new Error('Fail');
    });
    (north as unknown as { disconnecting: boolean })['disconnecting'] = true;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // No reconnect timeout set because disconnecting is true
    assert.strictEqual((north as unknown as { reconnectTimeout: null })['reconnectTimeout'], null);
  });

  it('should properly disconnect', async () => {
    (north as unknown as { client: ClientSession })['client'] = mockSession;
    (north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'] = setTimeout(() => null);

    await north.disconnect();

    assert.strictEqual(sessionCloseMock.mock.calls.length, 1);
    assert.strictEqual((north as unknown as { client: null })['client'], null);
  });

  it('should throw error if connector is in reconnecting state', async () => {
    (north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'] = setTimeout(() => null);
    const readStream = {} as ReadStream;

    await assert.rejects(
      async () =>
        north.handleContent(readStream, {
          contentFile: 'file.json',
          contentSize: 100,
          numberOfElement: 1,
          createdAt: '2020-02-02T02:02:02.222Z',
          contentType: 'opcua'
        }),
      /Connector is reconnecting\.\.\./
    );
  });

  it('should throw error if client is not set', async () => {
    const values: Array<OIBusOPCUAValue> = [
      { nodeId: 'ns=1;s=Tag1', value: 123 },
      { nodeId: 'ns=1;s=Tag2', value: 456 }
    ];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));
    const readStream = {} as ReadStream;

    await assert.rejects(
      async () =>
        north.handleContent(readStream, {
          contentFile: 'file.json',
          contentSize: 100,
          numberOfElement: 1,
          createdAt: '2020-02-02T02:02:02.222Z',
          contentType: 'opcua'
        }),
      /OPCUA client not set/
    );
  });

  it('should handle content success', async () => {
    const values: Array<OIBusOPCUAValue> = [
      { nodeId: 'ns=1;s=Tag1', value: 123 },
      { nodeId: 'ns=1;s=Tag2', value: 456 },
      { nodeId: 'ns=1;s=Tag2', value: 456 },
      { nodeId: 'ns=1;s=Tag3', value: 789 },
      { nodeId: 'ns=1;s=Tag4', value: 111 }
    ];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));

    // Tag1: returns {value: 'bad'} → dataValue.value = 'bad', dataValue.value.value = undefined → "Could not read DataType"
    // Tag2: returns value but DataType string not in enum → "Invalid data type"
    // Tag3: valid DataType.Double but write fails
    // Tag4: valid DataType.Double and write succeeds
    sessionReadMock.mock.mockImplementation(
      seq<Promise<Array<unknown>>>(
        async () => [], // operation limits
        async () => [
          { value: 'bad' },
          { value: { value: { value: 'Bad' } } },
          { value: { value: { value: DataType.Double } } },
          { value: { value: { value: DataType.Double } } }
        ]
      )
    );

    sessionWriteMock.mock.mockImplementation(
      seq(
        async () => ({ isGood: () => false, name: 'Bad' }),
        async () => ({ isGood: () => true, name: 'Good' })
      )
    );

    (north as unknown as { client: ClientSession })['client'] = mockSession;
    const readStream = {} as ReadStream;

    await north.handleContent(readStream, {
      contentFile: 'file.json',
      contentSize: 100,
      numberOfElement: 1,
      createdAt: '2020-02-02T02:02:02.222Z',
      contentType: 'opcua'
    });

    // The data type of each node is read once, in a single request
    assert.strictEqual(sessionReadMock.mock.calls.length, 2);
    assert.deepStrictEqual(
      sessionReadMock.mock.calls[1].arguments[0],
      ['ns=1;s=Tag1', 'ns=1;s=Tag2', 'ns=1;s=Tag3', 'ns=1;s=Tag4'].map(nodeId => ({ nodeId, attributeId: AttributeIds.DataType }))
    );

    // Only the values with a valid data type are written
    assert.deepStrictEqual(
      sessionWriteMock.mock.calls.map(call => call.arguments[0]),
      [
        { nodeId: 'ns=1;s=Tag3', attributeId: AttributeIds.Value, value: { value: { dataType: DataType.Double, value: 789 } } },
        { nodeId: 'ns=1;s=Tag4', attributeId: AttributeIds.Value, value: { value: { dataType: DataType.Double, value: 111 } } }
      ]
    );

    // Each value has its own log, even when several values have the same node
    assert.strictEqual(logger.error.mock.calls.filter(c => c.arguments[0] === 'Invalid data type for node ID "ns=1;s=Tag2"').length, 2);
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
    const values = [{ nodeId: 'bad-node', value: 123 }];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));

    resolveNodeIdMock.mock.mockImplementationOnce(() => {
      throw new Error('BadNodeId');
    });

    (north as unknown as { client: ClientSession })['client'] = mockSession;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.handleContent({} as ReadStream, {
      contentFile: 'f',
      contentSize: 0,
      numberOfElement: 0,
      createdAt: '',
      contentType: 'opcua'
    });

    assert.ok(logger.error.mock.calls.some(c => (c.arguments[0] as string).includes('Error when parsing node ID')));
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should handle write error without disconnecting', async () => {
    const values = [{ nodeId: 'bad-node', value: 123 }];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));

    sessionReadMock.mock.mockImplementation(async () => {
      throw new Error('BadNodeId');
    });
    (north as unknown as { client: ClientSession })['client'] = mockSession;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.handleContent({} as ReadStream, {
      contentFile: 'f',
      contentSize: 0,
      numberOfElement: 0,
      createdAt: '',
      contentType: 'opcua'
    });

    assert.ok(logger.error.mock.calls.some(c => (c.arguments[0] as string).includes('Write error on node ID "bad-node": BadNodeId')));
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should handle critical errors and trigger reconnect', async () => {
    const values = [{ nodeId: 'tag1', value: 123 }];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));

    sessionReadMock.mock.mockImplementation(async () => {
      throw new Error('Connection Lost');
    });

    (north as unknown as { client: ClientSession })['client'] = mockSession;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await assert.rejects(
      async () =>
        north.handleContent({} as ReadStream, {
          contentFile: 'f',
          contentSize: 0,
          numberOfElement: 0,
          createdAt: '',
          contentType: 'opcua'
        }),
      /Connection Lost/
    );

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Unexpected OPCUA error: Connection Lost'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // reconnect timeout should be set
    assert.notStrictEqual((north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'], null);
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
    const mockSessionClose = mock.fn(async () => undefined);
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => ({ close: mockSessionClose }));

    await north.testConnection();

    assert.strictEqual(utilsOpcuaExports.createOPCUASession.mock.calls.length, 1);
    assert.strictEqual(mockSessionClose.mock.calls.length, 1);
  });

  it('should discover endpoints and populate security info in test connection', async () => {
    const mockSessionClose = mock.fn(async () => undefined);
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => ({ close: mockSessionClose, read: sessionReadMock }));

    const mockEndpointClient = {
      connect: mock.fn(async () => undefined),
      getEndpoints: mock.fn(async () => [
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
      ]),
      disconnect: mock.fn(async () => undefined)
    };
    nodeOPCUAMock.OPCUAClient.create.mock.mockImplementation(() => mockEndpointClient as unknown);

    const result = await north.testConnection();

    assert.ok(result.items.some(item => item.key === 'SecurityModes'));
    assert.ok(result.items.some(item => item.key === 'SecurityPolicies'));
    assert.ok(result.items.some(item => item.key === 'AuthenticationModes'));
    assert.strictEqual(mockEndpointClient.connect.mock.calls.length, 1);
    assert.strictEqual(mockEndpointClient.getEndpoints.mock.calls.length, 1);
    assert.strictEqual(mockEndpointClient.disconnect.mock.calls.length, 1);
  });

  it('should populate server build info items when dataValues report Good status', async () => {
    const mockSessionClose = mock.fn(async () => undefined);
    const buildInfoDate = new Date('2024-01-01T00:00:00.000Z');
    const goodDataValues = [
      { statusCode: { value: StatusCodes.Good.value }, value: { value: 0 } }, // State -> Running
      { statusCode: { value: StatusCodes.Good.value }, value: { value: 'Acme Corp' } }, // ManufacturerName
      { statusCode: { value: StatusCodes.Good.value }, value: { value: 'OIBus Simulation Server' } }, // ProductName
      { statusCode: { value: StatusCodes.Good.value }, value: { value: buildInfoDate } }, // SoftwareVersion (Date branch)
      { statusCode: { value: StatusCodes.Good.value }, value: { value: '42' } } // BuildNumber
    ];
    const buildInfoReadMock = mock.fn(async () => goodDataValues);
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => ({ close: mockSessionClose, read: buildInfoReadMock }));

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
      {
        key: 'ProductName',
        value: 'OIBus Simulation Server'
      }
    );
    assert.deepStrictEqual(
      result.items.find(item => item.key === 'SoftwareVersion'),
      {
        key: 'SoftwareVersion',
        value: buildInfoDate.toISOString()
      }
    );
    assert.deepStrictEqual(
      result.items.find(item => item.key === 'BuildNumber'),
      { key: 'BuildNumber', value: '42' }
    );
    assert.strictEqual(buildInfoReadMock.mock.calls.length, 1);
    assert.strictEqual(mockSessionClose.mock.calls.length, 1);
  });

  it('should fall back to raw value when server state is not in the known labels', async () => {
    const mockSessionClose = mock.fn(async () => undefined);
    const unknownStateDataValues = [
      { statusCode: { value: StatusCodes.Good.value }, value: { value: 42 } } // State -> unknown, falls back to String(raw)
    ];
    const buildInfoReadMock = mock.fn(async () => unknownStateDataValues);
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => ({ close: mockSessionClose, read: buildInfoReadMock }));

    const result = await north.testConnection();

    assert.deepStrictEqual(
      result.items.find(item => item.key === 'State'),
      { key: 'State', value: '42' }
    );
  });

  it('should fall back to raw values for endpoint discovery when security mode, policy uri and identity tokens are unmapped or missing', async () => {
    const mockSessionClose = mock.fn(async () => undefined);
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => ({ close: mockSessionClose, read: sessionReadMock }));

    const mockEndpointClient = {
      connect: mock.fn(async () => undefined),
      getEndpoints: mock.fn(async () => [
        {
          securityMode: MessageSecurityMode.Invalid,
          securityPolicyUri: undefined,
          userIdentityTokens: undefined
        },
        {
          securityMode: MessageSecurityMode.None,
          securityPolicyUri: 'no-hash-policy-uri',
          userIdentityTokens: [{ tokenType: 99 as unknown as UserTokenType }]
        }
      ]),
      disconnect: mock.fn(async () => undefined)
    };
    nodeOPCUAMock.OPCUAClient.create.mock.mockImplementation(() => mockEndpointClient as unknown);

    const result = await north.testConnection();

    const securityModes = result.items.find(item => item.key === 'SecurityModes');
    assert.ok(securityModes?.value.includes(String(MessageSecurityMode.Invalid)));
    const securityPolicies = result.items.find(item => item.key === 'SecurityPolicies');
    assert.ok(securityPolicies?.value.includes('no-hash-policy-uri'));
    const authModes = result.items.find(item => item.key === 'AuthenticationModes');
    assert.ok(authModes?.value.includes('99'));
  });

  it('should throw error if test fails', async () => {
    utilsOpcuaExports.createOPCUASession.mock.mockImplementation(async () => {
      throw new Error('Auth failed');
    });

    await assert.rejects(async () => north.testConnection(), /Auth failed/);
  });
});

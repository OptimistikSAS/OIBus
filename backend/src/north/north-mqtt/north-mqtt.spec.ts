import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ReadStream } from 'node:fs';
import EventEmitter from 'node:events';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule, buildNorthEntity } from '../../tests/utils/test-utils';
import CacheServiceMock from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import OIBusTransformerMock from '../../tests/__mocks__/service/transformers/oibus-transformer.mock';
import type { NorthMQTTSettings } from '../../../shared/model/north-settings.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type { OIBusError } from '../../model/engine.model';
import type { OIBusMQTTValue } from '../../transformers/connector-types.model';
import type { MqttClient } from 'mqtt';
import type NorthMQTTClass from './north-mqtt';

const nodeRequire = createRequire(import.meta.url);

class MockMqttClient extends EventEmitter {
  connected = true;
  publishAsync = mock.fn(async () => undefined);
  end = mock.fn(() => undefined);
  removeAllListeners = mock.fn(() => this);
}

describe('NorthMQTT', () => {
  let NorthMQTT: typeof NorthMQTTClass;
  let north: NorthMQTTClass;
  let configuration: NorthConnectorEntity<NorthMQTTSettings>;
  let mockMqttClient: MockMqttClient;

  const logger = new PinoLogger();
  const cacheService = new CacheServiceMock();
  const oiBusTransformer = new OIBusTransformerMock();

  const connectAsyncFn = mock.fn(async (_url: string, ..._args: Array<unknown>) => mockMqttClient);
  const connectFn = mock.fn((_url: string) => mockMqttClient);
  const streamToStringFn = mock.fn(async () => '[]');
  const createConnectionOptionsFn = mock.fn(async (_id: string) => ({}));

  const mqttExports = {
    __esModule: true,
    default: {
      connectAsync: connectAsyncFn,
      connect: connectFn
    }
  };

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

  const utilsMqttExports = {
    createConnectionOptions: createConnectionOptionsFn
  };

  before(() => {
    mockModule(nodeRequire, 'mqtt', mqttExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/utils-mqtt', utilsMqttExports);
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

    NorthMQTT = reloadModule<{ default: typeof NorthMQTTClass }>(nodeRequire, './north-mqtt').default;
  });

  beforeEach(() => {
    mockMqttClient = new MockMqttClient();

    transformerExports.createTransformer.mock.resetCalls();
    connectAsyncFn.mock.resetCalls();
    connectAsyncFn.mock.mockImplementation(async () => mockMqttClient);
    connectFn.mock.resetCalls();
    connectFn.mock.mockImplementation((_url: string) => mockMqttClient);
    streamToStringFn.mock.resetCalls();
    streamToStringFn.mock.mockImplementation(async () => '[]');
    createConnectionOptionsFn.mock.resetCalls();
    createConnectionOptionsFn.mock.mockImplementation(async () => ({}));
    logger.trace.mock.resetCalls();
    logger.debug.mock.resetCalls();
    logger.info.mock.resetCalls();
    logger.warn.mock.resetCalls();
    logger.error.mock.resetCalls();

    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    configuration = buildNorthEntity<NorthMQTTSettings>('mqtt', {
      url: 'mqtt://localhost:1883',
      qos: '1',
      persistent: true,
      authentication: {
        type: 'none',
        username: '',
        password: '',
        caFilePath: '',
        certFilePath: '',
        keyFilePath: ''
      },
      connectTimeout: 1000,
      reconnectPeriod: 1000,
      rejectUnauthorized: false
    });

    north = new NorthMQTT(configuration, cacheService);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
    cacheService.cacheSizeEventEmitter.removeAllListeners();
  });

  it('should retrieve supported types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['mqtt']);
  });

  it('should properly connect', async () => {
    mock.method(north, 'disconnect', async () => undefined);

    await north.start();

    assert.strictEqual(createConnectionOptionsFn.mock.calls.length, 1);
    assert.deepStrictEqual(createConnectionOptionsFn.mock.calls[0].arguments[0], configuration.id);
    assert.strictEqual(connectAsyncFn.mock.calls.length, 1);
    assert.deepStrictEqual(connectAsyncFn.mock.calls[0].arguments[0], configuration.settings.url);
    assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === `MQTT North connector "${configuration.name}" connected`));
  });

  it('should properly connect and clear existing timeout', async () => {
    (north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'] = setTimeout(() => null);

    await north.start();

    // Timeout was cleared — reconnectTimeout should be null after successful connect
    assert.strictEqual((north as unknown as { reconnectTimeout: null })['reconnectTimeout'], null);
  });

  it('should handle connection error and trigger reconnect', async () => {
    const error = new Error('Connection failed');
    connectAsyncFn.mock.mockImplementationOnce(async () => {
      throw error;
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === `Error while connecting to the MQTT broker: Connection failed`));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should not reconnect if disabled on error', async () => {
    const error = new Error('Connection failed');
    connectAsyncFn.mock.mockImplementationOnce(async () => {
      throw error;
    });
    north.connectorConfiguration.enabled = false;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // No reconnect timeout should be set
    assert.strictEqual((north as unknown as { reconnectTimeout: null })['reconnectTimeout'], null);
  });

  it('should handle runtime MQTT error events', async () => {
    await north.connect();
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    // Simulate 'error' event
    mockMqttClient.emit('error', new Error('Runtime error'));

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'MQTT Client error: Runtime error'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should handle unintentional close event', async () => {
    await north.connect();
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);
    (north as unknown as { disconnecting: boolean })['disconnecting'] = false;

    mockMqttClient.emit('close');

    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'MQTT Client closed unintentionally'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should handle intentional close event', async () => {
    await north.connect();
    (north as unknown as { disconnecting: boolean })['disconnecting'] = true;

    mockMqttClient.emit('close');

    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'MQTT Client intentionally disconnected'));
  });

  it('should properly disconnect', async () => {
    (north as unknown as { client: MqttClient })['client'] = mockMqttClient as unknown as MqttClient;
    (north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'] = setTimeout(() => null);

    await north.disconnect();

    assert.strictEqual(mockMqttClient.removeAllListeners.mock.calls.length, 1);
    assert.strictEqual(mockMqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(mockMqttClient.end.mock.calls[0].arguments, [true]);
    assert.strictEqual((north as unknown as { client: null })['client'], null);
  });

  it('should properly test connection', async () => {
    const connackPacket = { sessionPresent: false };
    connectFn.mock.mockImplementation((_url: string) => {
      setImmediate(() => mockMqttClient.emit('connect', connackPacket));
      return mockMqttClient;
    });

    const testResult = await north.testConnection();

    assert.strictEqual(connectFn.mock.calls.length, 1);
    assert.deepStrictEqual(connectFn.mock.calls[0].arguments[0], configuration.settings.url);
    assert.strictEqual(mockMqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(testResult, { items: [{ key: 'SessionPresent', value: 'false' }] });
  });

  it('should populate all properties from connack in test connection', async () => {
    const connackPacket = {
      sessionPresent: true,
      properties: {
        maximumQoS: 1,
        retainAvailable: true,
        wildcardSubscriptionAvailable: true,
        sharedSubscriptionAvailable: false,
        maximumPacketSize: 256,
        serverKeepAlive: 30,
        topicAliasMaximum: 10
      }
    };
    connectFn.mock.mockImplementation((_url: string) => {
      setImmediate(() => mockMqttClient.emit('connect', connackPacket));
      return mockMqttClient;
    });

    const testResult = await north.testConnection();

    assert.ok(testResult.items.some(item => item.key === 'WildcardSubscriptions'));
    assert.ok(testResult.items.some(item => item.key === 'SharedSubscriptions'));
    assert.ok(testResult.items.some(item => item.key === 'MaxPacketSize'));
    assert.ok(testResult.items.some(item => item.key === 'ServerKeepAlive'));
    assert.ok(testResult.items.some(item => item.key === 'TopicAliasMaximum'));
  });

  it('should reject test connection when the MQTT client emits an error', async () => {
    const error = new Error('Connection refused');
    connectFn.mock.mockImplementation((_url: string) => {
      setImmediate(() => mockMqttClient.emit('error', error));
      return mockMqttClient;
    });

    await assert.rejects(async () => north.testConnection(), error);

    assert.strictEqual(mockMqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(mockMqttClient.end.mock.calls[0].arguments, [true]);
  });

  it('should throw error if connector is in reconnecting state', async () => {
    (north as unknown as { reconnectTimeout: NodeJS.Timeout | null })['reconnectTimeout'] = setTimeout(() => null);
    const readStream = {} as ReadStream;

    await assert.rejects(async () => {
      await north.handleContent(readStream, {
        contentFile: 'file.json',
        contentSize: 100,
        numberOfElement: 1,
        createdAt: '2020-02-02T02:02:02.222Z',
        contentType: 'mqtt'
      });
    }, /Connector is reconnecting\.\.\./);
  });

  it('should throw error if client is not set/connected', async () => {
    (north as unknown as { client: null })['client'] = null;
    const readStream = {} as ReadStream;
    const values: Array<OIBusMQTTValue> = [
      { topic: 'topic1', payload: '123' },
      { topic: 'topic2', payload: 'abc' }
    ];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));

    await assert.rejects(async () => {
      await north.handleContent(readStream, {
        contentFile: 'file.json',
        contentSize: 100,
        numberOfElement: 1,
        createdAt: '2020-02-02T02:02:02.222Z',
        contentType: 'mqtt'
      });
    }, /MQTT client not set\. The connector cannot write values/);
  });

  it('should handle content success', async () => {
    const values: Array<OIBusMQTTValue> = [
      { topic: 'topic1', payload: '123' },
      { topic: 'topic2', payload: 'abc' }
    ];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));

    (north as unknown as { client: MqttClient })['client'] = mockMqttClient as unknown as MqttClient;
    const readStream = {} as ReadStream;

    await north.handleContent(readStream, {
      contentFile: 'file.json',
      contentSize: 100,
      numberOfElement: 1,
      createdAt: '2020-02-02T02:02:02.222Z',
      contentType: 'mqtt'
    });

    assert.strictEqual(streamToStringFn.mock.calls.length, 1);
    assert.deepStrictEqual(streamToStringFn.mock.calls[0].arguments, [readStream]);
    assert.strictEqual(mockMqttClient.publishAsync.mock.calls.length, 2);
    assert.deepStrictEqual(mockMqttClient.publishAsync.mock.calls[0].arguments, ['topic1', '123', { qos: 1 }]);
  });

  it('should refuse a content with a topic longer than MQTT allows, without publishing or reconnecting', async () => {
    // 'é' takes two bytes in UTF-8: 32,768 of them exceed the 65,535 bytes of an MQTT string, though shorter in characters
    const values: Array<OIBusMQTTValue> = [
      { topic: 'topic1', payload: '123' },
      { topic: 'é'.repeat(32_768), payload: '1' }
    ];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));
    (north as unknown as { client: MqttClient })['client'] = mockMqttClient as unknown as MqttClient;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await assert.rejects(
      north.handleContent({} as ReadStream, {
        contentFile: 'file.json',
        contentSize: 100,
        numberOfElement: 1,
        createdAt: '2020-02-02T02:02:02.222Z',
        contentType: 'mqtt'
      }),
      (error: OIBusError) => {
        assert.strictEqual(error.forceRetry, false);
        assert.strictEqual(
          error.message,
          `1 value(s) of the content have a topic longer than the 65535 bytes MQTT allows (first one starting with "${'é'.repeat(100)}"): the content is not sent`
        );
        return true;
      }
    );

    assert.strictEqual(mockMqttClient.publishAsync.mock.calls.length, 0);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  for (const topic of ['', 'site/#', 'site/+/value', 'a+b', 'a\0b', undefined]) {
    it(`should refuse a content with the topic ${JSON.stringify(topic)}, without publishing or reconnecting`, async () => {
      streamToStringFn.mock.mockImplementation(async () =>
        JSON.stringify([
          { topic: 'topic1', payload: '123' },
          { topic, payload: '1' }
        ])
      );
      (north as unknown as { client: MqttClient })['client'] = mockMqttClient as unknown as MqttClient;
      const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

      await assert.rejects(
        north.handleContent({} as ReadStream, {
          contentFile: 'file.json',
          contentSize: 100,
          numberOfElement: 1,
          createdAt: '2020-02-02T02:02:02.222Z',
          contentType: 'mqtt'
        }),
        (error: OIBusError) => {
          assert.strictEqual(error.forceRetry, false);
          assert.strictEqual(
            error.message,
            '1 value(s) of the content have a topic that is empty or contains "#", "+" or a null character, which MQTT ' +
              `does not allow when publishing (first one: ${JSON.stringify(topic)}): the content is not sent`
          );
          return true;
        }
      );

      assert.strictEqual(mockMqttClient.publishAsync.mock.calls.length, 0);
      assert.strictEqual(disconnectMock.mock.calls.length, 0);
    });
  }

  it('should publish a topic of exactly the 65,535 bytes MQTT allows', async () => {
    const values: Array<OIBusMQTTValue> = [{ topic: 'a'.repeat(65_535), payload: '1' }];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));
    (north as unknown as { client: MqttClient })['client'] = mockMqttClient as unknown as MqttClient;

    await north.handleContent({} as ReadStream, {
      contentFile: 'file.json',
      contentSize: 100,
      numberOfElement: 1,
      createdAt: '2020-02-02T02:02:02.222Z',
      contentType: 'mqtt'
    });

    assert.strictEqual(mockMqttClient.publishAsync.mock.calls.length, 1);
  });

  describe('with several values in flight', () => {
    const metadata = {
      contentFile: 'file.json',
      contentSize: 100,
      numberOfElement: 50,
      createdAt: '2020-02-02T02:02:02.222Z',
      contentType: 'mqtt'
    };
    let pending: Array<{ payload: string; resolve: () => void; reject: (error: Error) => void }>;
    const flush = () => new Promise(resolve => setImmediate(resolve));

    beforeEach(() => {
      pending = [];
      mockMqttClient.publishAsync = mock.fn(
        (_topic: string, payload: string) =>
          new Promise((resolve, reject) => pending.push({ payload, resolve: () => resolve(undefined), reject }))
      ) as unknown as typeof mockMqttClient.publishAsync;
      (north as unknown as { client: MqttClient | null })['client'] = mockMqttClient as unknown as MqttClient;
      const values = Array.from({ length: 50 }, (_, index) => ({ topic: `topic${index % 3}`, payload: String(index) }));
      streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));
    });

    it('should publish in the order of the content with at most 20 values waiting for their acknowledgement', async () => {
      let sent = false;
      const sending = north.handleContent({} as ReadStream, metadata).then(() => (sent = true));
      await flush();
      assert.strictEqual(pending.length, 20);

      // Acknowledged in another order: each acknowledgement lets one more value go
      pending[5].resolve();
      pending[0].resolve();
      await flush();
      assert.strictEqual(pending.length, 22);

      for (let i = 0; i < 50; i++) {
        pending[i].resolve();
        await flush();
        assert.strictEqual(sent, i === 49);
      }
      await sending;
      assert.deepStrictEqual(
        pending.map(value => value.payload),
        Array.from({ length: 50 }, (_, index) => String(index))
      );
    });

    it('should fail the content, stop publishing and reconnect once when several values fail', async () => {
      const disconnectMock = mock.method(north, 'disconnect', async () => undefined);
      const sending = assert.rejects(north.handleContent({} as ReadStream, metadata), (error: OIBusError) => {
        assert.strictEqual(error.message, 'first failure');
        assert.strictEqual(error.forceRetry, true);
        return true;
      });
      await flush();
      pending[3].reject(new Error('first failure'));
      pending[4].reject(new Error('second failure'));
      await sending;
      pending[0].resolve();
      pending[1].reject(new Error('late failure'));
      await flush();

      assert.strictEqual(pending.length, 20);
      assert.strictEqual(disconnectMock.mock.calls.length, 1);
      assert.strictEqual(logger.error.mock.calls.length, 1);
    });

    it('should fail the content when the connection is lost, without a second reconnection', async () => {
      await north.connect();
      const sending = assert.rejects(north.handleContent({} as ReadStream, metadata), /Connection closed/);
      await flush();
      const disconnectSpy = mock.method(north, 'disconnect');

      // The values in flight are never settled by the client, as with a persistent session
      mockMqttClient.emit('close');
      await sending;
      await flush();

      assert.strictEqual(disconnectSpy.mock.calls.length, 1);
      assert.strictEqual(pending.length, 20);
      connectAsyncFn.mock.resetCalls();
      mock.timers.tick(1000);
      await flush();
      assert.strictEqual(connectAsyncFn.mock.calls.length, 1);
    });
  });

  it('should handle publish errors and trigger reconnect', async () => {
    const values: Array<OIBusMQTTValue> = [{ topic: 'topic1', payload: '123' }];
    streamToStringFn.mock.mockImplementation(async () => JSON.stringify(values));

    (north as unknown as { client: MqttClient })['client'] = mockMqttClient as unknown as MqttClient;
    mockMqttClient.publishAsync.mock.mockImplementationOnce(async () => {
      throw new Error('Publish failed');
    });

    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);
    const readStream = {} as ReadStream;

    await assert.rejects(async () => {
      await north.handleContent(readStream, {
        contentFile: 'file.json',
        contentSize: 100,
        numberOfElement: 1,
        createdAt: '2020-02-02T02:02:02.222Z',
        contentType: 'mqtt'
      });
    }, /Publish failed/);

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'MQTT Publish error: Publish failed'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });
});

import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import type { ReadStream } from 'node:fs';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { MqttClient } from 'mqtt';

import type { NorthMQTTSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import type * as Utils from '../../service/utils';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { buildNorthEntity, createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { OIBusMQTTValue } from '../../transformers/connector-types.model';
import type NorthMQTTClass from './north-mqtt';

const nodeRequire = require;

// A real emitter: the connector reacts to the client's 'connect', 'error' and 'close' events
class MockMqttClient extends EventEmitter {
  connected = true;
  publishAsync = mock.fn(async (..._args: Array<unknown>) => undefined);
  end = mock.fn((..._args: Array<unknown>) => undefined);
  removeAllListeners = mock.fn(() => this);
}

// The stream is only handed to the (mocked) streamToString
const readStream = {} as ReadStream;
const metadata: CacheMetadata = {
  contentFile: 'file.json',
  contentSize: 100,
  numberOfElement: 1,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'mqtt'
};
const values: Array<OIBusMQTTValue> = [
  { topic: 'topic1', payload: '123' },
  { topic: 'topic2', payload: 'abc' }
];

describe('NorthMQTT', () => {
  let NorthMQTT: typeof NorthMQTTClass;
  let north: NorthMQTTClass;
  let cacheService: Mocked<CacheService>;
  let certificateService: Mocked<CertificateService>;
  let configuration: NorthConnectorEntity<NorthMQTTSettings>;
  let logger: PinoLogger;
  let mqttClient: MockMqttClient;
  let connectAsync: Mock<(url: string, ...args: Array<unknown>) => Promise<MockMqttClient>>;
  let connect: Mock<(url: string, ...args: Array<unknown>) => MockMqttClient>;
  let createConnectionOptions: Mock<(id: string, ...args: Array<unknown>) => object>;
  let streamToString: Mock<typeof Utils.streamToString>;

  const mqttExports = { __esModule: true, default: {} };
  const utilsMqttExports: Record<string, unknown> = {};
  const utilsExports: typeof Utils = { ...nodeRequire('../../service/utils') };

  before(() => {
    mockModule(nodeRequire, 'mqtt', mqttExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    Object.assign(utilsMqttExports, nodeRequire('../../service/utils-mqtt'));
    mockModule(nodeRequire, '../../service/utils-mqtt', utilsMqttExports);
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    NorthMQTT = reloadModule<{ default: typeof NorthMQTTClass }>(nodeRequire, './north-mqtt').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    mqttClient = new MockMqttClient();
    connectAsync = mock.fn(async () => mqttClient);
    connect = mock.fn(() => mqttClient);
    createConnectionOptions = mock.fn(() => ({}));
    streamToString = mock.fn(async () => '[]');
    Object.assign(mqttExports.default, { connectAsync, connect });
    Object.assign(utilsMqttExports, { createConnectionOptions });
    // delay: super.connect() waits for runMinDelay before checking the cache, and setTimeout is mocked
    Object.assign(utilsExports, { streamToString, delay: async () => undefined });
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    configuration = buildNorthEntity<NorthMQTTSettings>('mqtt', {
      url: 'mqtt://localhost:1883',
      qos: '1',
      persistent: true,
      authentication: {
        type: 'none',
        username: '',
        password: ''
      },
      connectTimeout: 1000,
      reconnectPeriod: 1000,
      certificateValidation: 'standard',
      trustedCertificateId: null
    });
    certificateService = createMock<CertificateService>();
    cacheService = createCacheServiceMock();
    north = new NorthMQTT(configuration, cacheService, certificateService);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  /** Gives the connector the mocked MQTT client */
  const setClient = () => {
    north['client'] = mqttClient as unknown as MqttClient;
  };

  /** Makes mqtt.connect() return the client, which then emits this event */
  const emitOnTestConnection = (event: string, payload: unknown) => {
    connect.mock.mockImplementation(() => {
      setImmediate(() => mqttClient.emit(event, payload));
      return mqttClient;
    });
  };

  it('should retrieve supported types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['mqtt']);
  });

  it('should properly connect', async () => {
    mock.method(north, 'disconnect', async () => undefined);

    await north.start();

    assert.strictEqual(createConnectionOptions.mock.calls.length, 1);
    assert.deepStrictEqual(createConnectionOptions.mock.calls[0].arguments[0], configuration.id);
    // the certificate of the broker is validated with the standard validation, refusing the certificates revoked in the store
    assert.deepStrictEqual(Object.keys(createConnectionOptions.mock.calls[0].arguments[3] as object), ['checkServerIdentity']);
    assert.strictEqual(connectAsync.mock.calls.length, 1);
    assert.deepStrictEqual(connectAsync.mock.calls[0].arguments[0], configuration.settings.url);
    assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === `MQTT North connector "${configuration.name}" connected`));
  });

  it('should properly connect and clear existing timeout', async () => {
    north['reconnectTimeout'] = setTimeout(() => null);

    await north.start();

    // Timeout was cleared — reconnectTimeout should be null after successful connect
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  it('should handle connection error and trigger reconnect', async () => {
    connectAsync.mock.mockImplementationOnce(async () => {
      throw new Error('Connection failed');
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === `Error while connecting to the MQTT broker: Connection failed`));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should retry to connect when the client certificate is refused by the store', async () => {
    createConnectionOptions.mock.mockImplementationOnce(() => {
      throw new Error('Certificate "MQTT client" is revoked');
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    // the certificate store is given to read the client certificate at each connection
    assert.strictEqual(createConnectionOptions.mock.calls[0].arguments[4], certificateService);
    assert.strictEqual(connectAsync.mock.calls.length, 0);
    assert.ok(
      logger.error.mock.calls.some(
        c => c.arguments[0] === 'Error while connecting to the MQTT broker: Certificate "MQTT client" is revoked'
      )
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should not reconnect if disabled on error', async () => {
    connectAsync.mock.mockImplementationOnce(async () => {
      throw new Error('Connection failed');
    });
    north.connectorConfiguration.enabled = false;
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await north.connect();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // No reconnect timeout should be set
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  it('should handle runtime MQTT error events', async () => {
    await north.connect();
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    mqttClient.emit('error', new Error('Runtime error'));

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'MQTT Client error: Runtime error'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should handle unintentional close event', async () => {
    await north.connect();
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);
    north['disconnecting'] = false;

    mqttClient.emit('close');

    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'MQTT Client closed unintentionally'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should keep the cache running when the connection is lost and reconnected', async () => {
    const cacheSizeListener = mock.fn();
    const cacheContentSizeListener = mock.fn();
    north.metricsEvent.on('cache-size', cacheSizeListener);
    north.metricsEvent.on('cache-content-size', cacheContentSizeListener);
    await north.start();

    mqttClient.emit('close');
    await flushPromises();
    mock.timers.tick(configuration.settings.reconnectPeriod);
    await flushPromises();

    assert.strictEqual(connectAsync.mock.calls.length, 2);
    // Started once and never stopped (a stop clears its sweep and its listeners): its size events still reach the north metrics
    assert.strictEqual(cacheService.start.mock.calls.length, 1);
    assert.strictEqual(cacheService.stop.mock.calls.length, 0);
    const cacheSize = { cache: 1, error: 2, archive: 3 };
    cacheService.cacheSizeEventEmitter.emit('cache-size', cacheSize);
    cacheService.cacheSizeEventEmitter.emit('cache-content-size', 4);
    assert.deepStrictEqual(
      cacheSizeListener.mock.calls.map(c => c.arguments),
      [[cacheSize]]
    );
    assert.deepStrictEqual(
      cacheContentSizeListener.mock.calls.map(c => c.arguments),
      [[4]]
    );

    await north.stop();
    assert.strictEqual(cacheService.stop.mock.calls.length, 1);
  });

  it('should handle intentional close event', async () => {
    await north.connect();
    north['disconnecting'] = true;

    mqttClient.emit('close');

    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'MQTT Client intentionally disconnected'));
  });

  it('should properly disconnect', async () => {
    setClient();
    north['reconnectTimeout'] = setTimeout(() => null);

    await north.disconnect();

    assert.strictEqual(mqttClient.removeAllListeners.mock.calls.length, 1);
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
    assert.strictEqual(north['client'], null);
  });

  it('should properly test connection', async () => {
    emitOnTestConnection('connect', { sessionPresent: false });

    const testResult = await north.testConnection();

    assert.strictEqual(connect.mock.calls.length, 1);
    assert.deepStrictEqual(connect.mock.calls[0].arguments[0], configuration.settings.url);
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(testResult, { items: [{ key: 'SessionPresent', value: 'false' }] });
  });

  it('should populate all properties from connack in test connection', async () => {
    emitOnTestConnection('connect', {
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
    emitOnTestConnection('error', error);

    await assert.rejects(north.testConnection(), error);

    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
  });

  describe('certificate of the broker', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    const certificateError = () => Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });

    it('should keep the certificate refused at a test as pending, and tell how to trust it', async () => {
      emitOnTestConnection('error', certificateError());
      mock.method(north['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(north.testConnection(), /which is not trusted: test the connection to review its identity/);
      assert.deepStrictEqual(north.getPendingServerIdentity(), { identity, status: 'unknown' });
      assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
    });

    it('should keep the certificate refused at a connection as pending, and retry', async () => {
      connectAsync.mock.mockImplementationOnce(async () => {
        throw certificateError();
      });
      mock.method(north['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);
      mock.method(north, 'disconnect', async () => undefined);

      await north.connect();

      assert.ok(logger.error.mock.calls.some(c => /which is not trusted: test the connection/.test(String(c.arguments[0]))));
      assert.deepStrictEqual(north.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should read the certificate of a broker over TLS only', async () => {
      assert.strictEqual(await north.retrieveServerIdentity(), null);
    });
  });

  it('should throw error if connector is in reconnecting state', async () => {
    north['reconnectTimeout'] = setTimeout(() => null);

    await assert.rejects(north.handleContent(readStream, metadata), /Connector is reconnecting\.\.\./);
  });

  it('should throw error if client is not set/connected', async () => {
    north['client'] = null;
    streamToString.mock.mockImplementation(async () => JSON.stringify(values));

    await assert.rejects(north.handleContent(readStream, metadata), /MQTT client not set\. The connector cannot write values/);
  });

  it('should handle content success', async () => {
    streamToString.mock.mockImplementation(async () => JSON.stringify(values));
    setClient();

    await north.handleContent(readStream, metadata);

    assert.strictEqual(streamToString.mock.calls.length, 1);
    assert.deepStrictEqual(streamToString.mock.calls[0].arguments, [readStream]);
    assert.strictEqual(mqttClient.publishAsync.mock.calls.length, 2);
    assert.deepStrictEqual(mqttClient.publishAsync.mock.calls[0].arguments, ['topic1', '123', { qos: 1 }]);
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
    streamToString.mock.mockImplementation(async () => JSON.stringify([values[0]]));
    setClient();
    mqttClient.publishAsync.mock.mockImplementationOnce(async () => {
      throw new Error('Publish failed');
    });
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);

    await assert.rejects(north.handleContent(readStream, metadata), /Publish failed/);

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'MQTT Publish error: Publish failed'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });
});

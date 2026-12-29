import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import type { ReadStream } from 'node:fs';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { MqttClient } from 'mqtt';

import type { NorthMQTTSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { OIBusError } from '../../model/engine.model';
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
  end = mock.fn((..._args: Array<unknown>) => {
    this.connected = false;
  });

  /** The broker accepts the connection */
  accept(): void {
    this.connected = true;
    this.emit('connect', { sessionPresent: false });
  }

  /** The connection is lost */
  close(): void {
    this.connected = false;
    this.emit('close');
  }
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
    connect = mock.fn(() => {
      setImmediate(() => mqttClient.accept());
      return mqttClient;
    });
    createConnectionOptions = mock.fn(() => ({}));
    streamToString = mock.fn(async () => '[]');
    Object.assign(mqttExports.default, { connect });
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

  /** Makes mqtt.connect() return a new client at each call, neither connected nor refused until the test tells so */
  const connectManually = (): Array<MockMqttClient> => {
    const clients: Array<MockMqttClient> = [];
    connect.mock.mockImplementation(() => {
      const client = new MockMqttClient();
      client.connected = false;
      clients.push(client);
      return client;
    });
    return clients;
  };

  /** The clients that have not been ended */
  const liveClients = (clients: Array<MockMqttClient>) => clients.filter(client => client.end.mock.calls.length === 0);

  /** Makes mqtt.connect() return the client, which then emits this event */
  const emitOnConnection = (event: string, payload: unknown) => {
    connect.mock.mockImplementation(() => {
      setImmediate(() => mqttClient.emit(event, payload));
      return mqttClient;
    });
  };

  it('should retrieve supported types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['mqtt']);
  });

  it('should properly connect', async () => {
    await north.start();

    assert.strictEqual(createConnectionOptions.mock.calls.length, 1);
    assert.deepStrictEqual(createConnectionOptions.mock.calls[0].arguments[0], configuration.id);
    // the certificate of the broker is validated with the standard validation, refusing the certificates revoked in the store
    assert.deepStrictEqual(Object.keys(createConnectionOptions.mock.calls[0].arguments[3] as object), ['checkServerIdentity']);
    assert.strictEqual(connect.mock.calls.length, 1);
    assert.deepStrictEqual(connect.mock.calls[0].arguments[0], configuration.settings.url);
    assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === `MQTT North connector "${configuration.name}" connected`));
  });

  it('should properly connect and clear existing timeout', async () => {
    north['reconnectTimeout'] = setTimeout(() => null);

    await north.start();

    // Timeout was cleared — reconnectTimeout should be null after successful connect
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  it('should handle connection error and trigger reconnect', async () => {
    emitOnConnection('error', new Error('Connection failed'));

    await north.connect();

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === `Error while connecting to the MQTT broker: Connection failed`));
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  it('should reconnect when the broker closes the connection before accepting it, without an error', async () => {
    emitOnConnection('close', undefined);

    await north.connect();

    assert.ok(
      logger.error.mock.calls.some(c => c.arguments[0] === 'Error while connecting to the MQTT broker: Connection closed by the broker')
    );
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  it('should retry to connect when the client certificate is refused by the store', async () => {
    createConnectionOptions.mock.mockImplementationOnce(() => {
      throw new Error('Certificate "MQTT client" is revoked');
    });

    await north.connect();

    // the certificate store is given to read the client certificate at each connection
    assert.strictEqual(createConnectionOptions.mock.calls[0].arguments[4], certificateService);
    assert.strictEqual(connect.mock.calls.length, 0);
    assert.ok(
      logger.error.mock.calls.some(
        c => c.arguments[0] === 'Error while connecting to the MQTT broker: Certificate "MQTT client" is revoked'
      )
    );
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  it('should not reconnect if disabled on error', async () => {
    emitOnConnection('error', new Error('Connection failed'));
    north.connectorConfiguration.enabled = false;

    await north.connect();

    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    // No reconnect timeout should be set
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  it('should handle runtime MQTT error events', async () => {
    await north.connect();

    mqttClient.emit('error', new Error('Runtime error'));

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'MQTT Client error: Runtime error'));
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  it('should handle unintentional close event', async () => {
    await north.connect();

    mqttClient.close();

    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'MQTT Client closed unintentionally'));
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  describe('single connection', () => {
    beforeEach(() => {
      streamToString.mock.mockImplementation(async () => JSON.stringify(values));
    });

    it('should retry a content received while connecting, without starting another connection', async () => {
      const clients = connectManually();
      const connection = north.connect();

      await assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
        assert.strictEqual(error.forceRetry, true);
        assert.match(error.message, /MQTT client not connected yet/);
        return true;
      });
      assert.strictEqual(north['reconnectTimeout'], null);
      assert.strictEqual(liveClients(clients).length, 1);

      clients[0].accept();
      await connection;
      await north.handleContent(readStream, metadata);

      mock.timers.tick(configuration.settings.reconnectPeriod);
      assert.strictEqual(connect.mock.calls.length, 1);
      assert.strictEqual(clients[0].publishAsync.mock.calls.length, 2);
    });

    it('should end the previous client before opening another connection, and ignore its late events', async () => {
      const clients = connectManually();
      const firstConnection = north.connect();
      clients[0].accept();
      await firstConnection;

      const secondConnection = north.connect();
      assert.deepStrictEqual(clients[0].end.mock.calls[0].arguments, [true]);
      assert.deepStrictEqual(liveClients(clients), [clients[1]]);
      clients[1].accept();
      await secondConnection;

      clients[0].close();
      clients[0].emit('error', new Error('Late error'));

      assert.strictEqual(north['reconnectTimeout'], null);
      assert.deepStrictEqual(liveClients(clients), [clients[1]]);
      assert.ok(!logger.error.mock.calls.some(c => String(c.arguments[0]).includes('Late error')));
    });

    it('should reconnect once when a client emits an error then closes', async () => {
      const clients = connectManually();
      const connection = north.connect();
      clients[0].accept();
      await connection;

      clients[0].emit('error', new Error('read ECONNRESET'));
      clients[0].close();
      await flushPromises();
      mock.timers.tick(configuration.settings.reconnectPeriod);

      assert.strictEqual(clients.length, 2);
      assert.deepStrictEqual(liveClients(clients), [clients[1]]);
    });

    it('should end the client still connecting when disconnected, without reconnecting', async () => {
      const clients = connectManually();
      const connection = north.connect();

      await north.disconnect();
      await connection;
      clients[0].accept();
      await flushPromises();
      mock.timers.tick(configuration.settings.reconnectPeriod);

      assert.strictEqual(liveClients(clients).length, 0);
      assert.strictEqual(connect.mock.calls.length, 1);
      assert.strictEqual(north['client'], null);
      assert.ok(!logger.error.mock.calls.some(c => String(c.arguments[0]).startsWith('Error while connecting')));
    });

    it('should not reconnect when disconnected while the certificate refused is read', async () => {
      emitOnConnection('error', new Error('Connection failed'));
      let certificateRead!: () => void;
      const refuseIfNotTrusted = mock.method(
        north['tlsServerTrust'],
        'refuseIfNotTrusted',
        () => new Promise<boolean>(resolve => (certificateRead = () => resolve(false)))
      );
      const connection = north.connect();
      await flushPromises();
      await flushPromises();
      assert.strictEqual(refuseIfNotTrusted.mock.calls.length, 1);

      await north.disconnect();
      certificateRead();
      await connection;

      assert.strictEqual(north['reconnectTimeout'], null);
    });
  });

  describe('publication never acknowledged', () => {
    beforeEach(async () => {
      streamToString.mock.mockImplementation(async () => JSON.stringify(values));
      // As the MQTT client does with a persistent session, even once ended
      mqttClient.publishAsync.mock.mockImplementation(() => new Promise<undefined>(() => undefined));
      await north.connect();
    });

    it('should fail the content when the connection is lost, and reconnect once', async () => {
      const sending = assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
        assert.strictEqual(error.forceRetry, true);
        assert.strictEqual(error.message, 'Connection closed');
        return true;
      });
      await flushPromises();

      mqttClient.close();
      await sending;
      mock.timers.tick(configuration.settings.reconnectPeriod);

      // The values are published without waiting for each acknowledgement
      assert.strictEqual(mqttClient.publishAsync.mock.calls.length, values.length);
      assert.strictEqual(connect.mock.calls.length, 2);
    });

    it('should stop, without reconnecting', async () => {
      cacheService.getCacheContentToSend.mock.mockImplementation(async () => ({ metadata, filenames: ['file.json'] }));
      cacheService.isStillCached.mock.mockImplementation(() => true);
      const run = north.run({ id: 'scanModeId', name: 'scan' });
      await flushPromises();
      assert.strictEqual(mqttClient.publishAsync.mock.calls.length, values.length);

      let stopped = false;
      const stop = north.stop().then(() => (stopped = true));
      mock.timers.tick(4_999);
      await flushPromises();
      // The broker may still acknowledge it
      assert.strictEqual(stopped, false);
      assert.strictEqual(mqttClient.end.mock.calls.length, 0);

      mock.timers.tick(1);
      await stop;
      await run;
      mock.timers.tick(configuration.settings.reconnectPeriod);

      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
      assert.strictEqual(north['reconnectTimeout'], null);
      assert.strictEqual(connect.mock.calls.length, 1);
      assert.strictEqual(cacheService.stop.mock.calls.length, 1);
    });
  });

  it('should keep the cache running when the connection is lost and reconnected', async () => {
    const cacheSizeListener = mock.fn();
    const cacheContentSizeListener = mock.fn();
    north.metricsEvent.on('cache-size', cacheSizeListener);
    north.metricsEvent.on('cache-content-size', cacheContentSizeListener);
    await north.start();

    mqttClient.close();
    await flushPromises();
    mock.timers.tick(configuration.settings.reconnectPeriod);
    await flushPromises();
    await flushPromises();

    assert.strictEqual(connect.mock.calls.length, 2);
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

  it('should properly disconnect', async () => {
    setClient();
    north['reconnectTimeout'] = setTimeout(() => null);

    await north.disconnect();

    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
    assert.strictEqual(north['client'], null);
  });

  it('should properly test connection', async () => {
    emitOnConnection('connect', { sessionPresent: false });

    const testResult = await north.testConnection();

    assert.strictEqual(connect.mock.calls.length, 1);
    assert.deepStrictEqual(connect.mock.calls[0].arguments[0], configuration.settings.url);
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(testResult, { items: [{ key: 'SessionPresent', value: 'false' }] });
  });

  it('should populate all properties from connack in test connection', async () => {
    emitOnConnection('connect', {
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
    emitOnConnection('error', error);

    await assert.rejects(north.testConnection(), error);

    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
  });

  it('should reject test connection when the broker closes the connection before accepting it, without an error', async () => {
    emitOnConnection('close', undefined);

    await assert.rejects(north.testConnection(), new Error('Connection closed by the broker'));
  });

  it('should ignore the close of the client ended by a successful test connection', async () => {
    mqttClient.end.mock.mockImplementation(() => {
      mqttClient.close();
    });

    assert.deepStrictEqual(await north.testConnection(), { items: [{ key: 'SessionPresent', value: 'false' }] });
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
  });

  describe('certificate of the broker', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    const certificateError = () => Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });

    it('should keep the certificate refused at a test as pending, and tell how to trust it', async () => {
      emitOnConnection('error', certificateError());
      mock.method(north['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(north.testConnection(), /which is not trusted: test the connection to review its identity/);
      assert.deepStrictEqual(north.getPendingServerIdentity(), { identity, status: 'unknown' });
      assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
    });

    it('should keep the certificate refused at a connection as pending, and retry', async () => {
      emitOnConnection('error', certificateError());
      mock.method(north['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await north.connect();

      assert.ok(logger.error.mock.calls.some(c => /which is not trusted: test the connection/.test(String(c.arguments[0]))));
      assert.deepStrictEqual(north.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should tell when the certificate OIBus presents has expired, as the broker does not', async () => {
      configuration.settings.authentication = { type: 'cert', certificateId: 'clientId' };
      certificateService.list.mock.mockImplementation(() => [
        { ...testData.certificates.list[0], id: 'clientId', name: 'MQTT client', expiry: '2020-01-01T00:00:00.000Z' }
      ]);
      emitOnConnection('close', undefined);

      await assert.rejects(north.testConnection(), {
        message:
          'Connection closed by the broker. The certificate "MQTT client" that OIBus presents expired on 2020-01-01T00:00:00.000Z: renew it'
      });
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

    await assert.rejects(north.handleContent(readStream, metadata), /MQTT client not connected yet\. The connector cannot write values/);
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
    const oversizedTopic = 'é'.repeat(32_768);
    streamToString.mock.mockImplementation(async () => JSON.stringify([values[0], { topic: oversizedTopic, payload: '1' }]));
    setClient();

    await assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
      assert.strictEqual(error.forceRetry, false);
      assert.strictEqual(
        error.message,
        `1 value(s) of the content have a topic longer than the 65535 bytes MQTT allows (first one starting with "${'é'.repeat(100)}"): the content is not sent`
      );
      return true;
    });

    assert.strictEqual(mqttClient.publishAsync.mock.calls.length, 0);
    assert.strictEqual(mqttClient.end.mock.calls.length, 0);
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  for (const topic of ['', 'site/#', 'site/+/value', 'a+b', 'a\0b', undefined]) {
    it(`should refuse a content with the topic ${JSON.stringify(topic)}, without publishing or reconnecting`, async () => {
      streamToString.mock.mockImplementation(async () => JSON.stringify([values[0], { topic, payload: '1' }]));
      setClient();

      await assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
        assert.strictEqual(error.forceRetry, false);
        assert.strictEqual(
          error.message,
          '1 value(s) of the content have a topic that is empty or contains "#", "+" or a null character, which MQTT ' +
            `does not allow when publishing (first one: ${JSON.stringify(topic)}): the content is not sent`
        );
        return true;
      });

      assert.strictEqual(mqttClient.publishAsync.mock.calls.length, 0);
      assert.strictEqual(mqttClient.end.mock.calls.length, 0);
      assert.strictEqual(north['reconnectTimeout'], null);
    });
  }

  it('should publish a topic of exactly the 65,535 bytes MQTT allows', async () => {
    streamToString.mock.mockImplementation(async () => JSON.stringify([{ topic: 'a'.repeat(65_535), payload: '1' }]));
    setClient();

    await north.handleContent(readStream, metadata);

    assert.strictEqual(mqttClient.publishAsync.mock.calls.length, 1);
  });

  describe('with several values in flight', () => {
    let pending: Array<{ payload: unknown; resolve: () => void; reject: (error: Error) => void }>;

    beforeEach(async () => {
      pending = [];
      mqttClient.publishAsync.mock.mockImplementation(
        (_topic: unknown, payload: unknown) =>
          new Promise<undefined>((resolve, reject) => pending.push({ payload, resolve: () => resolve(undefined), reject }))
      );
      const manyValues = Array.from({ length: 50 }, (_, index) => ({ topic: `topic${index % 3}`, payload: String(index) }));
      streamToString.mock.mockImplementation(async () => JSON.stringify(manyValues));
      await north.connect();
    });

    it('should publish in the order of the content with at most 20 values waiting for their acknowledgement', async () => {
      let sent = false;
      const sending = north.handleContent(readStream, metadata).then(() => (sent = true));
      await flushPromises();
      assert.strictEqual(pending.length, 20);

      // Acknowledged in another order: each acknowledgement lets one more value go
      pending[5].resolve();
      pending[0].resolve();
      await flushPromises();
      assert.strictEqual(pending.length, 22);

      for (let i = 0; i < 50; i++) {
        pending[i].resolve();
        await flushPromises();
        assert.strictEqual(sent, i === 49);
      }
      await sending;
      assert.deepStrictEqual(
        pending.map(value => value.payload),
        Array.from({ length: 50 }, (_, index) => String(index))
      );
    });

    it('should fail the content, stop publishing and reconnect once when several values fail', async () => {
      const sending = assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
        assert.strictEqual(error.message, 'first failure');
        assert.strictEqual(error.forceRetry, true);
        return true;
      });
      await flushPromises();
      pending[3].reject(new Error('first failure'));
      pending[4].reject(new Error('second failure'));
      pending[5].resolve();
      await sending;
      pending[0].resolve();
      pending[1].reject(new Error('late failure'));
      await flushPromises();

      assert.strictEqual(pending.length, 20);
      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
      assert.strictEqual(logger.error.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.reconnectPeriod);
      assert.strictEqual(connect.mock.calls.length, 2);
    });

    it('should not publish the next values once the connection is lost', async () => {
      const sending = assert.rejects(north.handleContent(readStream, metadata), /Connection closed/);
      await flushPromises();

      mqttClient.close();
      await sending;
      pending[0].resolve();
      await flushPromises();

      assert.strictEqual(pending.length, 20);
      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    });
  });

  it('should handle publish errors and trigger reconnect', async () => {
    streamToString.mock.mockImplementation(async () => JSON.stringify([values[0]]));
    setClient();
    mqttClient.publishAsync.mock.mockImplementationOnce(async () => {
      throw new Error('Publish failed');
    });

    await assert.rejects(north.handleContent(readStream, metadata), /Publish failed/);

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'MQTT Publish error: Publish failed'));
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });
});

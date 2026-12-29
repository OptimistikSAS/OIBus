import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { PeerCertificate } from 'node:tls';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { Instant } from '../../../shared/model/common/types';
import type { SouthMQTTItemSettings, SouthMQTTSettings } from '../../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { SERVER_REVOKED_ERROR_CODE } from '../../service/utils-server-identity';
import type { TlsTrust } from '../../service/utils-tls';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthMQTTClass from './south-mqtt';

const nodeRequire = require;

class MqttClientMock extends EventEmitter {
  subscribeAsync = mock.fn(async (..._args: Array<unknown>) => undefined);
  unsubscribeAsync = mock.fn(async (..._args: Array<unknown>) => undefined);
  connected = true;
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

const buildItem = (
  id: string,
  topic: string,
  overrides: Partial<SouthConnectorItemEntity<SouthMQTTItemSettings>> = {}
): SouthConnectorItemEntity<SouthMQTTItemSettings> => ({
  id,
  name: id.replace('id', 'item'),
  description: null,
  enabled: true,
  settings: { topic },
  scanMode: {
    id: 'subscription',
    name: 'subscription',
    description: '',
    type: 'cron',
    cron: '',
    interval: null,
    activationWindow: null,
    createdBy: '',
    updatedBy: '',
    createdAt: '',
    updatedAt: ''
  },
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: '',
  group: null,
  maxReadInterval: null,
  readDelay: null,
  startTimeOffset: null,
  endTimeOffset: null,
  recoveryStrategy: null,
  emptyIntervalStrategy: null,
  cachingStrategy: 'allValues',
  thresholdType: null,
  threshold: null,
  rangeLow: null,
  rangeHigh: null,
  maxCachingInterval: null,
  ...overrides
});

const buildConfiguration = (): SouthConnectorEntity<SouthMQTTSettings, SouthMQTTItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'mqtt',
  description: 'my test connector',
  enabled: true,
  settings: {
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
    trustedCertificateId: null,
    maxNumberOfMessages: 1,
    flushMessageTimeout: 1000
  },
  groups: [],
  items: [
    buildItem('id1', 'my/first/topic'),
    buildItem('id2', 'my/+/+/topic/with/wildcard/#'),
    buildItem('id3', 'my/wrong/topic////'),
    buildItem('id4', 'json/topic'),
    buildItem('id5', 'json/topic'),
    buildItem('id6', 'json/topic', { cachingStrategy: null })
  ],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

// The value cached for an item by a previous flush
const lastValue = (itemId: string, value: string, instant: string) => ({
  itemId,
  groupId: null,
  queryTime: instant,
  value,
  trackedInstant: instant
});

const logged = (logMock: Mock<(...args: Array<unknown>) => unknown>, message: string, argumentIndex = 0) =>
  logMock.mock.calls.some(c => c.arguments[argumentIndex] === message);

describe('SouthMQTT', () => {
  let SouthMQTT: typeof SouthMQTTClass;
  let MAX_TOPICS_PER_ITEM: number;
  let south: SouthMQTTClass;
  let configuration: SouthConnectorEntity<SouthMQTTSettings, SouthMQTTItemSettings>;

  let logger: PinoLogger;
  let addContentCallback: Mock<ConstructorParameters<typeof SouthMQTTClass>[1]>;
  let southCacheRepository: Mocked<SouthCacheRepository>;
  let certificateService: Mocked<CertificateService>;
  let mqttClient: MqttClientMock;
  let connectAsync: Mock<(...args: Array<unknown>) => Promise<MqttClientMock>>;
  let connect: Mock<(url: string) => MqttClientMock>;

  // `mqtt` is used through its default export: its functions are set on that object per test
  const mqttDefault: Record<string, unknown> = {};
  mqttDefault.default = mqttDefault;
  const createUtilsMqttMocks = () => ({
    createConnectionOptions: mock.fn((..._args: Array<unknown>): object => ({})),
    getItem: mock.fn((_topic: string, _items: Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>) => configuration.items[0])
  });
  const utilsMqttExports: ReturnType<typeof createUtilsMqttMocks> & Record<string, unknown> = createUtilsMqttMocks();

  before(() => {
    mockModule(nodeRequire, 'mqtt', { __esModule: true, default: mqttDefault });
    Object.assign(utilsMqttExports, { ...nodeRequire('../../service/utils-mqtt'), ...createUtilsMqttMocks() });
    mockModule(nodeRequire, '../../service/utils-mqtt', utilsMqttExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    ({ default: SouthMQTT, MAX_TOPICS_PER_ITEM } = reloadModule<{ default: typeof SouthMQTTClass; MAX_TOPICS_PER_ITEM: number }>(
      nodeRequire,
      './south-mqtt'
    ));
  });

  beforeEach(() => {
    configuration = buildConfiguration();
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    southCacheRepository = createMock<SouthCacheRepository>({ getItemsLastValues: () => new Map() });
    mqttClient = new MqttClientMock();
    connectAsync = mock.fn(async () => mqttClient);
    connect = mock.fn((_url: string) => {
      setImmediate(() => mqttClient.accept());
      return mqttClient;
    });
    Object.assign(mqttDefault, { connectAsync, connect });
    Object.assign(utilsMqttExports, createUtilsMqttMocks());
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    certificateService = createMock<CertificateService>();
    south = new SouthMQTT(configuration, addContentCallback, southCacheRepository, 'cacheFolder', certificateService);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  /** Makes the connection fail with an error of the client */
  const refuseConnection = (error: Error) => {
    connect.mock.mockImplementation(() => {
      setImmediate(() => mqttClient.emit('error', error));
      return mqttClient;
    });
  };

  /** Connect the connector, with a client accepted by the broker */
  const connectSouth = async () => {
    const connection = south.connect();
    await flushPromises();
    await connection;
  };

  it('should properly connect', async () => {
    mock.method(south, 'subscribe', async () => undefined);
    const flushMessages = mock.method(south, 'flushMessages', async () => undefined);

    await south.connect();

    assert.strictEqual(connect.mock.calls.length, 1);
    assert.deepStrictEqual(connect.mock.calls[0].arguments, [configuration.settings.url, {}]);
    assert.ok(
      logger.info.mock.calls.some(c =>
        (c.arguments[0] as string).startsWith(`MQTT South connector "south" connected to "${configuration.settings.url}" in`)
      )
    );

    // maxNumberOfMessages = 1, first message should NOT flush yet (message count < max before buffering)
    configuration.settings.maxNumberOfMessages = 10;
    mqttClient.emit('message', 'myTopic', 'myMessage', { dup: false, qos: 1, retain: false });
    await flushPromises();
    assert.strictEqual(flushMessages.mock.calls.length, 0);

    configuration.settings.maxNumberOfMessages = 1;
    mqttClient.emit('message', 'myTopic', 'myMessage', { dup: false, qos: 1, retain: false });
    await flushPromises();
    assert.ok(logged(logger.trace, 'MQTT message for topic myTopic: myMessage, dup:false, qos:1, retain:false'));
    assert.strictEqual(flushMessages.mock.calls.length, 1);

    utilsMqttExports.getItem.mock.mockImplementation(() => {
      throw new Error('getItem error');
    });
    mqttClient.emit('message', 'myTopic', 'myMessage', { dup: false });
    await flushPromises();
    assert.ok(logged(logger.error, 'Error for topic myTopic: getItem error'));

    mqttClient.emit('error', new Error('error'));
    await flushPromises();
    assert.ok(logger.error.mock.calls.some(c => (c.arguments[0] as string).includes(`MQTT Client error: `)));
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.notStrictEqual(south['reconnectTimeout'], null);
  });

  it('should retry to connect when the certificate trusted cannot be read, instead of failing', async () => {
    configuration.settings.certificateValidation = 'trusted';
    configuration.settings.trustedCertificateId = 'revoked';
    certificateService.getTrustedCertificate.mock.mockImplementation(() => {
      throw new Error('Certificate "Broker" was revoked');
    });
    try {
      await south.connect();

      assert.strictEqual(connect.mock.calls.length, 0);
      assert.ok(logged(logger.error, 'Error while connecting to the MQTT broker: Certificate "Broker" was revoked'));
      assert.notStrictEqual(south['reconnectTimeout'], null);
    } finally {
      configuration.settings.certificateValidation = 'standard';
      configuration.settings.trustedCertificateId = null;
    }
  });

  it('should retry to connect when the client certificate is refused by the store, instead of failing', async () => {
    utilsMqttExports.createConnectionOptions.mock.mockImplementationOnce(() => {
      throw new Error('Certificate "MQTT client" is revoked');
    });

    await south.connect();

    // the certificate store is given to read the client certificate at each connection
    assert.strictEqual(utilsMqttExports.createConnectionOptions.mock.calls[0].arguments[4], certificateService);
    assert.strictEqual(connect.mock.calls.length, 0);
    assert.ok(logged(logger.error, 'Error while connecting to the MQTT broker: Certificate "MQTT client" is revoked'));
    assert.notStrictEqual(south['reconnectTimeout'], null);
  });

  it('should properly connect and clear timeout', async () => {
    south['reconnectTimeout'] = setTimeout(() => null, 60000);
    south['flushTimeout'] = setTimeout(() => null, 60000);
    mock.method(south, 'subscribe', async () => undefined);

    await south.start();

    assert.strictEqual(connect.mock.calls.length, 1);
    assert.deepStrictEqual(connect.mock.calls[0].arguments, [configuration.settings.url, {}]);
    // After start(), timeouts should have been cleared (set to null by connect())
    assert.strictEqual(south['reconnectTimeout'], null);
  });

  it('should properly connect and manage unintentional close event', async () => {
    mock.method(south, 'subscribe', async () => undefined);
    await south.connect();

    assert.strictEqual(connect.mock.calls.length, 1);
    assert.strictEqual(south['reconnectTimeout'], null);

    const disconnectListener = mock.fn();
    south.metricsEvent.on('disconnect', disconnectListener);
    mqttClient.close();
    assert.ok(logged(logger.debug, 'MQTT Client closed unintentionally'));
    assert.notStrictEqual(south['reconnectTimeout'], null);
    // A lost connection for the metrics history, though the connector reconnects without disconnecting
    assert.deepStrictEqual(disconnectListener.mock.calls[0].arguments, [{ expected: false }]);
  });

  it('should properly flush queued messages and reset the queue', async () => {
    south['flushTimeout'] = setTimeout(() => null, 10000);
    const mockPayload = {
      topic: 'myTopic',
      message: 'myMessage',
      item: configuration.items[0],
      timestamp: testData.constants.dates.FAKE_NOW
    };
    south['bufferedMessages'] = [mockPayload];

    await south.flushMessages();

    assert.strictEqual(addContentCallback.mock.calls.length, 1);
    assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
      'southId',
      {
        content: JSON.stringify([
          {
            message: mockPayload.message,
            timestamp: mockPayload.timestamp,
            topic: 'myTopic',
            item: { id: mockPayload.item.id, name: mockPayload.item.name, topic: mockPayload.item.settings.topic }
          }
        ]),
        type: 'file'
      },
      testData.constants.dates.FAKE_NOW,
      [mockPayload.item],
      null,
      null
    ]);

    assert.deepStrictEqual(south['bufferedMessages'], []);
    // flushMessages always reschedules flushTimeout at the end
    assert.notStrictEqual(south['flushTimeout'], null);
  });

  it('should flush one content per item when several items are buffered', async () => {
    south['flushTimeout'] = setTimeout(() => null, 10000);
    south['bufferedMessages'] = [
      { topic: 'my/first/topic', message: 'a', item: configuration.items[0], timestamp: testData.constants.dates.FAKE_NOW },
      { topic: 'my/a/b/topic/with/wildcard/c', message: 'b', item: configuration.items[1], timestamp: testData.constants.dates.FAKE_NOW },
      { topic: 'my/first/topic', message: 'c', item: configuration.items[0], timestamp: testData.constants.dates.FAKE_NOW }
    ];

    await south.flushMessages();

    // One addContent per item: item1 gets its two messages, item2 gets its one.
    assert.strictEqual(addContentCallback.mock.calls.length, 2);

    const [firstCall, secondCall] = addContentCallback.mock.calls;
    assert.deepStrictEqual(firstCall.arguments[3], [configuration.items[0]]);
    assert.ok(firstCall.arguments[1].type === 'file');
    assert.deepStrictEqual(JSON.parse(firstCall.arguments[1].content!), [
      {
        message: 'a',
        timestamp: testData.constants.dates.FAKE_NOW,
        topic: 'my/first/topic',
        item: { id: 'id1', name: 'item1', topic: 'my/first/topic' }
      },
      {
        message: 'c',
        timestamp: testData.constants.dates.FAKE_NOW,
        topic: 'my/first/topic',
        item: { id: 'id1', name: 'item1', topic: 'my/first/topic' }
      }
    ]);

    assert.deepStrictEqual(secondCall.arguments[3], [configuration.items[1]]);
    assert.ok(secondCall.arguments[1].type === 'file');
    assert.deepStrictEqual(JSON.parse(secondCall.arguments[1].content!), [
      {
        message: 'b',
        timestamp: testData.constants.dates.FAKE_NOW,
        // The topic the message was received on, which the wildcards of the item do not tell
        topic: 'my/a/b/topic/with/wildcard/c',
        item: { id: 'id2', name: 'item2', topic: 'my/+/+/topic/with/wildcard/#' }
      }
    ]);

    assert.deepStrictEqual(south['bufferedMessages'], []);
  });

  it('should not trigger callback if there are no messages to flush', async () => {
    south['flushTimeout'] = setTimeout(() => null, 10000);
    south['bufferedMessages'] = [];

    await south.flushMessages();

    assert.strictEqual(addContentCallback.mock.calls.length, 0);
    // flushMessages always reschedules flushTimeout at the end
    assert.notStrictEqual(south['flushTimeout'], null);
  });

  it('should log error if fail to add content', async () => {
    south['bufferedMessages'] = [
      { topic: 'myTopic', message: 'myMessage', item: configuration.items[0], timestamp: testData.constants.dates.FAKE_NOW }
    ];
    mock.method(south, 'addContent', async () => {
      throw new Error('add content error');
    });

    await south.flushMessages();

    assert.ok(logged(logger.error, 'Error when flushing messages: add content error'));
  });

  describe('caching strategy filtering', () => {
    let addContent: Mock<SouthMQTTClass['addContent']>;

    beforeEach(() => {
      addContent = mock.method(south, 'addContent', async () => undefined);
    });

    // Buffers one message per [item, message] pair
    const bufferMessages = (...messages: Array<[SouthConnectorItemEntity<SouthMQTTItemSettings>, string]>) => {
      south['bufferedMessages'] = messages.map(([item, message]) => ({
        topic: item.settings.topic,
        message,
        item,
        timestamp: testData.constants.dates.FAKE_NOW
      }));
    };

    it('should suppress a no-change value under cachingStrategy=onChange', async () => {
      bufferMessages([buildItem('id1', 'my/first/topic', { cachingStrategy: 'onChange' }), '42']);
      southCacheRepository.getItemsLastValues.mock.mockImplementation(
        () => new Map([['id1', lastValue('id1', '42', '2021-01-01T00:00:00.000Z')]])
      );

      await south.flushMessages();

      assert.strictEqual(addContent.mock.calls.length, 0);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments, ['southId', []]);
    });

    it('should cache a threshold-exceeding change', async () => {
      const item = buildItem('id1', 'my/first/topic', { cachingStrategy: 'threshold', thresholdType: 'absolute', threshold: 5 });
      bufferMessages([item, '42']);
      southCacheRepository.getItemsLastValues.mock.mockImplementation(
        () => new Map([['id1', lastValue('id1', '30', '2021-01-01T00:00:00.000Z')]])
      );

      await south.flushMessages();

      assert.strictEqual(addContent.mock.calls.length, 1);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [item]);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments[1], [
        { itemId: 'id1', value: '42', instant: testData.constants.dates.FAKE_NOW }
      ]);
    });

    it('should cache when maxCachingInterval elapses even without a qualifying change', async () => {
      const item = buildItem('id1', 'my/first/topic', { cachingStrategy: 'onChange', maxCachingInterval: 1000 });
      bufferMessages([item, '42']);
      // previous cached value is identical (no onChange-qualifying diff), but 2h have elapsed since trackedInstant
      southCacheRepository.getItemsLastValues.mock.mockImplementation(
        () => new Map([['id1', lastValue('id1', '42', '2021-01-01T22:00:00.000Z')]])
      );

      await south.flushMessages();

      assert.strictEqual(addContent.mock.calls.length, 1);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [item]);
    });

    it('should always cache the very first read for an item regardless of strategy', async () => {
      const item = buildItem('id1', 'my/first/topic', { cachingStrategy: 'onChange' });
      bufferMessages([item, '42']);
      // getItemsLastValues default mock (set in beforeEach) returns an empty Map — no prior cached state

      await south.flushMessages();

      assert.strictEqual(addContent.mock.calls.length, 1);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [item]);
    });

    it('should call saveItemsLastValues with exactly the items actually cached in the cycle', async () => {
      bufferMessages(
        [buildItem('id1', 'my/first/topic', { cachingStrategy: 'onChange' }), '42'],
        [buildItem('id2', 'my/first/topic', { cachingStrategy: 'onChange' }), '7']
      );
      southCacheRepository.getItemsLastValues.mock.mockImplementation(
        () =>
          new Map([
            ['id1', lastValue('id1', '42', '2021-01-01T00:00:00.000Z')],
            ['id2', lastValue('id2', '1', '2021-01-01T00:00:00.000Z')]
          ])
      );

      await south.flushMessages();

      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments, [
        'southId',
        [{ itemId: 'id2', value: '7', instant: testData.constants.dates.FAKE_NOW }]
      ]);
    });

    describe('with several topics received by one wildcard item', () => {
      const item = buildItem('id1', 'sensors/#', { cachingStrategy: 'onChange' });

      /** Flushes the messages of an item, given as [topic, message], and returns the messages sent */
      const flush = async (
        messages: Array<[string, string]>,
        { from = item, timestamp = testData.constants.dates.FAKE_NOW }: { from?: typeof item; timestamp?: Instant } = {}
      ): Promise<Array<string>> => {
        addContent.mock.resetCalls();
        south['bufferedMessages'] = messages.map(([topic, message]) => ({ topic, message, item: from, timestamp }));
        await south.flushMessages();
        return addContent.mock.calls.flatMap(call =>
          (JSON.parse((call.arguments[0] as { content: string }).content) as Array<{ message: string }>).map(({ message }) => message)
        );
      };

      beforeEach(() => {
        south.connectorConfiguration = { ...configuration, items: [item] };
      });

      it('should send a change of a topic to the last value of another topic', async () => {
        assert.deepStrictEqual(
          await flush([
            ['sensors/a', '10'],
            ['sensors/b', '20']
          ]),
          ['10', '20']
        );
        assert.deepStrictEqual(await flush([['sensors/a', '20']]), ['20']);
      });

      it('should not send the unchanged values of interleaved topics', async () => {
        const messages: Array<[string, string]> = [
          ['sensors/a', '10'],
          ['sensors/b', '20']
        ];
        assert.deepStrictEqual(await flush([...messages, ...messages]), ['10', '20']);
        assert.deepStrictEqual(await flush(messages), []);
      });

      it('should compare the topics of an item using the caching settings of its group', async () => {
        // The settings of a group are named as the ones of an item
        const { group: _group, settings: _settings, ...groupSettings } = item;
        const group = { ...groupSettings, scanMode: item.scanMode! };
        const from = buildItem('id1', 'sensors/+', { cachingStrategy: null, group });
        south.connectorConfiguration = { ...south.connectorConfiguration, items: [from] };
        assert.deepStrictEqual(
          await flush(
            [
              ['sensors/a', '10'],
              ['sensors/b', '20'],
              ['sensors/a', '10']
            ],
            { from }
          ),
          ['10', '20']
        );
      });

      it('should apply the max caching interval to each topic', async () => {
        const from = buildItem('id1', 'sensors/#', { cachingStrategy: 'onChange', maxCachingInterval: 60_000 });
        await flush([['sensors/a', '10']], { from, timestamp: '2021-01-01T00:00:00.000Z' });
        await flush([['sensors/b', '20']], { from, timestamp: '2021-01-01T00:00:50.000Z' });

        const messages: Array<[string, string]> = [
          ['sensors/a', '10'],
          ['sensors/b', '20']
        ];
        assert.deepStrictEqual(await flush(messages, { from, timestamp: '2021-01-01T00:01:00.000Z' }), ['10']);
      });

      it('should save the last value sent for the item, to show it', async () => {
        await flush([
          ['sensors/a', '10'],
          ['sensors/b', '20'],
          ['sensors/a', '10']
        ]);
        assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls.at(-1)!.arguments, [
          'southId',
          [{ itemId: 'id1', value: '20', instant: testData.constants.dates.FAKE_NOW }]
        ]);
      });

      it('should forget the least recently received topic beyond the limit', async () => {
        const topics = Array.from({ length: MAX_TOPICS_PER_ITEM }, (_, i): [string, string] => [`sensors/${i}`, '10']);
        await flush(topics);
        // Unchanged, but received again: the topic 1 becomes the oldest one
        assert.deepStrictEqual(await flush([['sensors/0', '10']]), []);
        assert.strictEqual(logger.warn.mock.calls.length, 0);

        await flush([['sensors/new', '10']]);
        assert.deepStrictEqual(await flush([['sensors/0', '10']]), []);
        assert.deepStrictEqual(await flush([['sensors/1', '10']]), ['10']);
        assert.strictEqual(south['topicsByItem'].get('id1')!.lastSent.size, MAX_TOPICS_PER_ITEM);
        assert.strictEqual(logger.warn.mock.calls.length, 1);
      });

      it('should keep the topics of an item which does not change when the items are reloaded', async () => {
        await flush([['sensors/a', '10']]);
        south.connectorConfiguration = { ...south.connectorConfiguration, items: [{ ...item, name: 'renamed' }] };
        assert.deepStrictEqual(await flush([['sensors/a', '10']]), []);
      });

      for (const [change, items] of [
        ['deleted', []],
        ['subscribed to another topic', [buildItem('id1', 'sensors/+', { cachingStrategy: 'onChange' })]],
        ['sending all its values', [buildItem('id1', 'sensors/#', { cachingStrategy: 'allValues' })]]
      ] as Array<[string, Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>]>) {
        it(`should forget the topics of an item ${change}`, async () => {
          await flush([['sensors/a', '10']]);
          south.connectorConfiguration = { ...south.connectorConfiguration, items };
          assert.strictEqual(south['topicsByItem'].size, 0);
        });
      }

      it('should not keep the topics of messages buffered before their item changes', async () => {
        const withItems = (items: Array<typeof item>) => ({ ...south.connectorConfiguration, items });
        south.connectorConfiguration = withItems([buildItem('id1', 'sensors/#', { cachingStrategy: 'allValues' })]);
        // Received before the change, with the previous item
        assert.deepStrictEqual(await flush([['sensors/a', '1']]), ['1']);
        south.connectorConfiguration = withItems([item]);
        // Another value may have been sent since then
        assert.deepStrictEqual(await flush([['sensors/a', '1']]), ['1']);

        south.connectorConfiguration = withItems([]);
        await flush([['sensors/a', '1']]);
        assert.strictEqual(south['topicsByItem'].size, 0);
      });

      it('should send the messages when the last value of the item cannot be saved', async () => {
        southCacheRepository.saveItemsLastValues.mock.mockImplementation((_southId, values) => {
          if (values.length > 0) throw new Error('disk full');
        });
        assert.deepStrictEqual(await flush([['sensors/a', '20']]), ['20']);
        assert.ok(logged(logger.error, 'Error when flushing messages: disk full'));
        assert.deepStrictEqual(await flush([['sensors/a', '20']]), []);
      });

      it('should forget the topics when the cache is reset', async () => {
        await flush([['sensors/a', '10']]);
        await south.resetCache();
        assert.strictEqual(southCacheRepository.deleteItemsBySouth.mock.calls.length, 1);
        assert.deepStrictEqual(await flush([['sensors/a', '10']]), ['10']);
      });

      it('should not keep the topics of an item sending all its values', async () => {
        const from = buildItem('id1', 'sensors/#', { cachingStrategy: 'allValues' });
        assert.deepStrictEqual(
          await flush(
            [
              ['sensors/a', '10'],
              ['sensors/a', '10']
            ],
            { from }
          ),
          ['10', '10']
        );
        assert.strictEqual(south['topicsByItem'].size, 0);
      });
    });
  });

  it('should not reconnect when the client closes after an intentional disconnection', async () => {
    await south.connect();
    await south.disconnect();

    mqttClient.close();
    await flushPromises();

    assert.ok(!logged(logger.debug, 'MQTT Client closed unintentionally'));
    assert.strictEqual(south['reconnectTimeout'], null);
  });

  it('should properly manage connect error and reconnect', async () => {
    refuseConnection(new Error('connect error'));

    await south.start();

    assert.ok(logged(logger.error, 'Error while connecting to the MQTT broker: connect error'));
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.notStrictEqual(south['reconnectTimeout'], null);
  });

  it('should properly manage connect error and not reconnect if disabled', async () => {
    refuseConnection(new Error('connect error'));
    south['connector'] = { ...configuration, enabled: false };

    await south.connect();

    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.strictEqual(south['reconnectTimeout'], null);
  });

  it('should not flush message if limit is not triggered', async () => {
    configuration.settings.maxNumberOfMessages = 2;
    mock.method(south, 'subscribe', async () => undefined);
    const flushMessages = mock.method(south, 'flushMessages', async () => undefined);

    await connectSouth();
    mqttClient.emit('message', 'myTopic', 'myMessage', { dup: false, qos: 1, retain: false });
    await flushPromises();
    assert.strictEqual(flushMessages.mock.calls.length, 0);

    mqttClient.emit('message', 'myTopic', 'myMessage', { dup: false, qos: 1, retain: false });
    await flushPromises();
    assert.strictEqual(flushMessages.mock.calls.length, 1);
  });

  it('should properly disconnect', async () => {
    south['reconnectTimeout'] = setTimeout(() => null, 60000);
    // A client the connector believes connected (MqttClientMock is not a full MqttClient)
    Object.assign(south, { client: mqttClient });

    await south.disconnect();

    assert.ok(!logged(logger.info, 'Disconnecting from mqtt://localhost:1883...'));
    // After disconnect, reconnectTimeout should be null; flushTimeout cleared by disconnect after flushMessages
    assert.strictEqual(south['reconnectTimeout'], null);
    assert.strictEqual(south['flushTimeout'], null);

    // Second disconnect: flushMessages replaced with a no-op, so no new flushTimeout is set
    mock.method(south, 'flushMessages', async () => undefined);
    await south.disconnect();
    assert.strictEqual(south['reconnectTimeout'], null);
    assert.strictEqual(south['flushTimeout'], null);
  });

  describe('single connection', () => {
    let clients: Array<MqttClientMock>;

    beforeEach(() => {
      // As the MQTT client: a new one at each call, neither connected nor refused until the test tells so
      clients = [];
      connect.mock.mockImplementation(() => {
        const client = new MqttClientMock();
        client.connected = false;
        clients.push(client);
        return client;
      });
      // As the MQTT client does, without retries: settled by the events of the client
      connectAsync.mock.mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            const client = connect('');
            client.once('connect', () => resolve(client));
            client.once('error', reject);
          })
      );
    });

    const liveClients = () => clients.filter(client => client.end.mock.calls.length === 0);
    const connectErrors = () => logger.error.mock.calls.filter(c => String(c.arguments[0]).startsWith('Error while connecting'));

    it('should end the client still connecting when stopped, without reconnecting', async () => {
      south.connect();
      await flushPromises();

      await south.stop();
      clients[0].accept();
      await flushPromises();
      mock.timers.tick(configuration.settings.reconnectPeriod);
      await flushPromises();

      assert.strictEqual(liveClients().length, 0);
      assert.strictEqual(clients.length, 1);
      assert.strictEqual(south['client'], null);
      assert.strictEqual(south['reconnectTimeout'], null);
      assert.strictEqual(south['flushTimeout'], null);
      assert.strictEqual(connectErrors().length, 0);
    });

    it('should not reconnect when the connection fails after a stop', async () => {
      south.connect();
      await flushPromises();

      await south.stop();
      clients[0].emit('error', new Error('connack timeout'));
      await flushPromises();

      assert.strictEqual(south['reconnectTimeout'], null);
      assert.strictEqual(connectErrors().length, 0);
    });

    it('should not reconnect when stopped while the certificate refused is read', async () => {
      let certificateRead!: () => void;
      const refuseIfNotTrusted = mock.method(
        south['tlsServerTrust'],
        'refuseIfNotTrusted',
        () => new Promise<boolean>(resolve => (certificateRead = () => resolve(false)))
      );
      south.connect();
      await flushPromises();
      clients[0].emit('error', new Error('self-signed certificate'));
      await flushPromises();
      assert.strictEqual(refuseIfNotTrusted.mock.calls.length, 1);

      await south.stop();
      certificateRead();
      await flushPromises();

      assert.strictEqual(south['reconnectTimeout'], null);
    });

    it('should reconnect when the broker closes the connection before accepting it, without an error', async () => {
      south.connect();
      await flushPromises();

      clients[0].close();
      await flushPromises();
      assert.ok(logged(logger.error, 'Error while connecting to the MQTT broker: Connection closed by the broker'));
      mock.timers.tick(configuration.settings.reconnectPeriod);
      await flushPromises();

      assert.strictEqual(clients.length, 2);
      assert.deepStrictEqual(liveClients(), [clients[1]]);
    });

    it('should reconnect once when a client emits an error then closes, and ignore its late events', async () => {
      south.connect();
      await flushPromises();
      clients[0].accept();
      await flushPromises();

      clients[0].emit('error', new Error('read ECONNRESET'));
      clients[0].close();
      await flushPromises();
      mock.timers.tick(configuration.settings.reconnectPeriod);
      await flushPromises();
      clients[1].accept();
      await flushPromises();
      clients[0].emit('error', new Error('Late error'));
      clients[0].emit('message', 'myTopic', 'Late message', { dup: false, qos: 1, retain: false });
      await flushPromises();

      assert.strictEqual(clients.length, 2);
      assert.deepStrictEqual(liveClients(), [clients[1]]);
      assert.strictEqual(south['reconnectTimeout'], null);
      assert.ok(!logged(logger.error, 'MQTT Client error: Late error'));
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
    });

    it('should not reconnect when stopped while flushing the messages of a lost connection', async () => {
      configuration.settings.maxNumberOfMessages = 10;
      south.connect();
      await flushPromises();
      clients[0].accept();
      await flushPromises();
      clients[0].emit('message', 'myTopic', 'myMessage', { dup: false, qos: 1, retain: false });
      let added!: () => void;
      addContentCallback.mock.mockImplementationOnce(() => new Promise<undefined>(resolve => (added = () => resolve(undefined))));
      clients[0].emit('error', new Error('read ECONNRESET'));
      await flushPromises();
      assert.strictEqual(addContentCallback.mock.calls.length, 1);

      await south.stop();
      added();
      await flushPromises();

      assert.strictEqual(south['reconnectTimeout'], null);
      assert.strictEqual(south['flushTimeout'], null);
    });

    it('should not subscribe while connecting: every item is subscribed to once connected', async () => {
      south.connect();
      await flushPromises();

      await south.subscribe(configuration.items);

      assert.strictEqual(clients[0].subscribeAsync.mock.calls.length, 0);
      assert.ok(logged(logger.error, 'MQTT client could not subscribe to items: client not connected'));
    });
  });

  it('should not subscribe if client is not set', async () => {
    await south.subscribe(configuration.items);
    assert.ok(logged(logger.error, 'MQTT client could not subscribe to items: client not connected'));
  });

  it('should properly subscribe when client is set', async () => {
    mqttClient.subscribeAsync.mock.mockImplementation(async () => {
      throw new Error('subscription error');
    });

    await connectSouth();
    await south.subscribe(configuration.items);
    assert.ok(logged(logger.error, `Subscription error: subscription error`, 1));
    assert.strictEqual(mqttClient.subscribeAsync.mock.calls.length, 1);
    assert.deepStrictEqual(mqttClient.subscribeAsync.mock.calls[0].arguments, [
      configuration.items.map(item => item.settings.topic),
      { qos: parseInt(configuration.settings.qos) }
    ]);
  });

  it('should not unsubscribe if client is not set', async () => {
    await south.unsubscribe(configuration.items);
    assert.ok(logged(logger.warn, 'MQTT client is not connected. Nothing to unsubscribe'));
  });

  it('should properly unsubscribe when client is set', async () => {
    mqttClient.unsubscribeAsync.mock.mockImplementation(async () => {
      throw new Error('unsubscription error');
    });

    await connectSouth();
    south.connectorConfiguration = { ...configuration, items: [] };
    await south.unsubscribe(configuration.items);
    assert.ok(logged(logger.error, `Unsubscription error: unsubscription error`, 1));
    assert.strictEqual(mqttClient.unsubscribeAsync.mock.calls.length, 1);
    assert.deepStrictEqual(mqttClient.unsubscribeAsync.mock.calls[0].arguments, [configuration.items.map(item => item.settings.topic)]);
  });

  it('should subscribe successfully without error when client is set', async () => {
    await connectSouth();
    await south.subscribe(configuration.items);
    assert.strictEqual(mqttClient.subscribeAsync.mock.calls.length, 1);
    assert.ok(!logger.error.mock.calls.some(c => String(c.arguments[0]).startsWith('Subscription error')));
  });

  it('should unsubscribe successfully without error when client is set', async () => {
    await connectSouth();
    south.connectorConfiguration = { ...configuration, items: [] };
    await south.unsubscribe(configuration.items);
    assert.strictEqual(mqttClient.unsubscribeAsync.mock.calls.length, 1);
    assert.ok(!logger.error.mock.calls.some(c => String(c.arguments[0]).startsWith('Unsubscription error')));
  });

  describe('when the topic of an item changes', () => {
    const reloadItems = async (items: Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>) => {
      south.connectorConfiguration = { ...configuration, items };
      await south.updateSubscriptions();
    };
    const subscribedTopics = () => mqttClient.subscribeAsync.mock.calls.map(call => call.arguments[0]);
    const unsubscribedTopics = () => mqttClient.unsubscribeAsync.mock.calls.map(call => call.arguments[0]);

    beforeEach(async () => {
      await connectSouth();
      await reloadItems([buildItem('id1', 'topic/1'), buildItem('id2', 'topic/2')]);
    });

    it('should unsubscribe from its previous topic and subscribe to the new one', async () => {
      await reloadItems([buildItem('id1', 'topic/new'), buildItem('id2', 'topic/2')]);

      assert.deepStrictEqual(unsubscribedTopics(), [['topic/1']]);
      assert.deepStrictEqual(subscribedTopics(), [['topic/1', 'topic/2'], ['topic/new']]);
    });

    it('should not unsubscribe from a topic another item now has', async () => {
      // The topics of two items are swapped, one item at a time
      await reloadItems([buildItem('id1', 'topic/2'), buildItem('id2', 'topic/2')]);
      await reloadItems([buildItem('id1', 'topic/2'), buildItem('id2', 'topic/1')]);

      assert.deepStrictEqual(unsubscribedTopics(), [['topic/1']]);
      assert.deepStrictEqual(subscribedTopics(), [['topic/1', 'topic/2'], ['topic/2'], ['topic/1']]);
    });
  });

  it('should properly test connection', async () => {
    connect.mock.mockImplementation(() => {
      setImmediate(() => mqttClient.emit('connect', { sessionPresent: false }));
      return mqttClient;
    });

    const testResult = await south.testConnection();

    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(testResult, { items: [{ key: 'SessionPresent', value: 'false' }] });
  });

  it('should reject test connection when client emits an error', async () => {
    const connectionError = new Error('connection refused');
    connect.mock.mockImplementation(() => {
      setImmediate(() => mqttClient.emit('error', connectionError));
      return mqttClient;
    });

    await assert.rejects(south.testConnection(), connectionError);
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
  });

  it('should reject test connection when the broker closes the connection before accepting it, without an error', async () => {
    connect.mock.mockImplementation(() => {
      setImmediate(() => mqttClient.close());
      return mqttClient;
    });

    await assert.rejects(south.testConnection(), new Error('Connection closed by the broker'));
  });

  it('should ignore the close of the client ended by a successful test connection', async () => {
    mqttClient.end.mock.mockImplementation(() => {
      mqttClient.close();
    });

    assert.deepStrictEqual(await south.testConnection(), { items: [{ key: 'SessionPresent', value: 'false' }] });
    assert.strictEqual(mqttClient.end.mock.calls.length, 1);
  });

  describe('certificate of the broker', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    const certificateError = () => Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });

    it('should keep the certificate refused at a test as pending, and tell how to trust it', async () => {
      connect.mock.mockImplementation(() => {
        setImmediate(() => mqttClient.emit('error', certificateError()));
        return mqttClient;
      });
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(south.testConnection(), /which is not trusted: test the connection to review its identity/);
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
      assert.strictEqual(south.getServerIdentityTrustStatus(identity), 'unknown');
    });

    it('should keep the certificate refused at a connection as pending', async () => {
      refuseConnection(certificateError());
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await south.connect();

      assert.ok(logger.error.mock.calls.some(c => /which is not trusted: test the connection/.test(String(c.arguments[0]))));
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should tell how to trust the certificate refused when testing an item', async () => {
      connectAsync.mock.mockImplementation(async () => {
        throw certificateError();
      });
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(south.testItem(configuration.items[0], { history: undefined }), (error: unknown) =>
        /which is not trusted: test the connection/.test(String(error))
      );
    });

    it('should tell when the certificate OIBus presents has expired, as the broker does not', async () => {
      configuration.settings.authentication = { type: 'cert', certificateId: 'clientId' };
      certificateService.list.mock.mockImplementation(() => [
        { ...testData.certificates.list[0], id: 'clientId', name: 'MQTT client', expiry: '2020-01-01T00:00:00.000Z' }
      ]);
      connect.mock.mockImplementation(() => {
        setImmediate(() => mqttClient.close());
        return mqttClient;
      });

      await assert.rejects(south.testConnection(), {
        message:
          'Connection closed by the broker. The certificate "MQTT client" that OIBus presents expired on 2020-01-01T00:00:00.000Z: renew it'
      });
    });

    it('should validate the certificate against the trusted certificate of the store', async () => {
      const pem = (await createTestCertificate('CA', { ca: true })).certificate;
      certificateService.getTrustedCertificate.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: pem }));
      configuration.settings.certificateValidation = 'trusted';
      configuration.settings.trustedCertificateId = 'trustedId';

      await south.connect();

      const createConnectionOptions = utilsMqttExports.createConnectionOptions as Mock<(...args: Array<unknown>) => unknown>;
      const tlsTrust = createConnectionOptions.mock.calls[0].arguments[3] as TlsTrust;
      assert.deepStrictEqual(tlsTrust.ca, [pem]);
      assert.strictEqual(await south.retrieveServerIdentity(), null);
      // a certificate revoked in the store is refused, whatever the certificate trusted
      const findRevoked = mock.fn((_fingerprint: string) => ({ name: 'revoked' }));
      certificateService.getRevocationList.mock.mockImplementation(() => ({ findRevoked }));
      const presented = { fingerprint256: 'AB:CD' } as PeerCertificate;
      assert.strictEqual((tlsTrust.checkServerIdentity!('broker', presented) as { code?: string }).code, SERVER_REVOKED_ERROR_CODE);
      assert.deepStrictEqual(findRevoked.mock.calls[0].arguments, ['AB:CD']);
    });
  });

  it('should properly test connection and populate all connack properties', async () => {
    const connackPacket = {
      sessionPresent: true,
      properties: {
        maximumQoS: 1,
        retainAvailable: true,
        wildcardSubscriptionAvailable: true,
        sharedSubscriptionAvailable: false,
        maximumPacketSize: 1024,
        serverKeepAlive: 60,
        topicAliasMaximum: 10
      }
    };
    connect.mock.mockImplementation(() => {
      setImmediate(() => mqttClient.emit('connect', connackPacket));
      return mqttClient;
    });

    const testResult = await south.testConnection();

    assert.deepStrictEqual(testResult, {
      items: [
        { key: 'SessionPresent', value: 'true' },
        { key: 'MaximumQoS', value: '1' },
        { key: 'RetainAvailable', value: 'true' },
        { key: 'WildcardSubscriptions', value: 'true' },
        { key: 'SharedSubscriptions', value: 'false' },
        { key: 'MaxPacketSize', value: '1024' },
        { key: 'ServerKeepAlive', value: '60s' },
        { key: 'TopicAliasMaximum', value: '10' }
      ]
    });
  });

  describe('testItem', () => {
    let disconnect: Mock<SouthMQTTClass['disconnect']>;

    beforeEach(() => {
      disconnect = mock.method(south, 'disconnect', async () => undefined);
    });

    // Runs testItem() on the first item, emitting `message` (if any) once the test client subscribed
    const testFirstItem = async (message?: string | Buffer, client = mqttClient) => {
      const testItemPromise = south.testItem(configuration.items[0], { history: undefined });
      // Marked as handled: it may reject before the caller awaits it
      testItemPromise.catch(() => undefined);
      await flushPromises();
      if (message !== undefined) {
        client.emit('message', 'myTopic', message, { dup: false });
        await flushPromises();
      }
      return testItemPromise;
    };

    it('should properly test item', async () => {
      await testFirstItem('myMessage');

      assert.strictEqual(mqttClient.subscribeAsync.mock.calls.length, 1);
      assert.deepStrictEqual(mqttClient.subscribeAsync.mock.calls[0].arguments, [configuration.items[0].settings.topic]);
      assert.strictEqual(mqttClient.unsubscribeAsync.mock.calls.length, 1);
      assert.deepStrictEqual(mqttClient.unsubscribeAsync.mock.calls[0].arguments, [configuration.items[0].settings.topic]);
      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
      assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
      // testItem() must never invoke the connector's own disconnect() lifecycle method: it would tear
      // down this.client, the connector's persistent connection, instead of just the local test client.
      assert.strictEqual(disconnect.mock.calls.length, 0);
    });

    it('should decode Buffer message as string when testing item', async () => {
      connectAsync.mock.mockImplementation(async () => {
        mock.timers.tick(15);
        return mqttClient;
      });

      const testItemPromise = south.testItem(configuration.items[0], { history: undefined });
      await flushPromises();
      mock.timers.tick(25);
      mqttClient.emit('message', 'myTopic', Buffer.from('hello from PLC'), { dup: false });
      await flushPromises();

      const result = await testItemPromise;
      assert.ok(result.result.type === 'file');
      const parsed = JSON.parse(result.result.content!);
      assert.strictEqual(parsed[0].message, 'hello from PLC');
      assert.strictEqual(parsed[0].topic, 'myTopic');
      assert.strictEqual(result.connectionDuration, 15);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
      assert.strictEqual(disconnect.mock.calls.length, 0);
    });

    it('should properly test item and manage unsubscribe error', async () => {
      mqttClient.unsubscribeAsync.mock.mockImplementation(async () => {
        throw new Error('unsubscribe error');
      });

      await assert.rejects(
        testFirstItem('myMessage'),
        (error: unknown) =>
          error === `Error when testing item ${configuration.items[0].settings.topic} (received message "myMessage"): unsubscribe error`
      );

      assert.strictEqual(mqttClient.unsubscribeAsync.mock.calls.length, 1);
      assert.deepStrictEqual(mqttClient.unsubscribeAsync.mock.calls[0].arguments, [configuration.items[0].settings.topic]);
      // Even on the message-handling error path, the local test client must still be closed exactly once.
      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
      assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
      assert.strictEqual(disconnect.mock.calls.length, 0);
    });

    it('should properly test item and manage subscribe error', async () => {
      mqttClient.subscribeAsync.mock.mockImplementation(async () => {
        throw new Error('subscribe error');
      });

      await assert.rejects(
        testFirstItem(),
        (error: unknown) => error === `Error when testing item ${configuration.items[0].settings.topic}: subscribe error`
      );

      // The local client was connected before subscribeAsync failed, so it must still be closed.
      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
      assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
      assert.strictEqual(disconnect.mock.calls.length, 0);
    });

    it('should not close any client when testing item fails to connect', async () => {
      connectAsync.mock.mockImplementation(async () => {
        throw new Error('connect error');
      });

      await assert.rejects(
        testFirstItem(),
        (error: unknown) => error === `Error when testing item ${configuration.items[0].settings.topic}: connect error`
      );

      // No client was ever created, so there is nothing to close and disconnect() must not be called.
      assert.strictEqual(mqttClient.end.mock.calls.length, 0);
      assert.strictEqual(disconnect.mock.calls.length, 0);
    });

    it('should fail when the broker closes the connection before accepting it', async () => {
      // As mqtt.js does: without its third argument set to false, the close is ignored and the promise never settles
      connectAsync.mock.mockImplementation(
        (_url: unknown, _options: unknown, allowRetries: unknown) =>
          new Promise((_resolve, reject) => {
            if (allowRetries === false) {
              reject(new Error("Couldn't connect to server"));
            }
          })
      );
      const onRejected = mock.fn((_error: unknown) => undefined);

      south.testItem(configuration.items[0], { history: undefined }).catch(onRejected);
      await flushPromises();

      assert.deepStrictEqual(
        onRejected.mock.calls.map(call => call.arguments),
        [[`Error when testing item ${configuration.items[0].settings.topic}: Couldn't connect to server`]]
      );
    });

    for (const { event, lose, message } of [
      { event: 'closed', lose: () => mqttClient.close(), message: 'Connection closed by the broker' },
      {
        event: 'lost with an error',
        lose: () => {
          mqttClient.emit('error', new Error('Keepalive timeout'));
          mqttClient.close();
        },
        message: 'Keepalive timeout'
      }
    ]) {
      it(`should fail when the connection is ${event} while waiting for a message`, async () => {
        const onRejected = mock.fn((_error: unknown) => undefined);
        south.testItem(configuration.items[0], { history: undefined }).catch(onRejected);
        await flushPromises();
        assert.strictEqual(mqttClient.subscribeAsync.mock.calls.length, 1);

        lose();
        await flushPromises();

        assert.deepStrictEqual(
          onRejected.mock.calls.map(call => call.arguments),
          [[`Error when testing item ${configuration.items[0].settings.topic}: ${message}`]]
        );
        assert.strictEqual(mqttClient.end.mock.calls.length, 1);
        assert.deepStrictEqual(mqttClient.end.mock.calls[0].arguments, [true]);
      });
    }

    it('should ignore the close of the client ended by a successful test', async () => {
      mqttClient.end.mock.mockImplementation(() => {
        mqttClient.close();
      });

      const result = await testFirstItem('myMessage');

      assert.strictEqual(result.result.type, 'file');
      assert.strictEqual(mqttClient.end.mock.calls.length, 1);
    });

    it('should not touch or disconnect the connector own live client when testing item', async () => {
      // Establish the connector's own persistent connection first, on a client distinct from the one
      // testItem() will create, so a mix-up between the two is observable.
      const liveClient = mqttClient;
      await south.connect();
      assert.strictEqual(south['client'], liveClient);

      const testClient = new MqttClientMock();
      connectAsync.mock.mockImplementation(async () => testClient);

      await testFirstItem('myMessage', testClient);

      // The connector's live client must be left completely alone: not ended, not disconnected, still set.
      assert.strictEqual(liveClient.end.mock.calls.length, 0);
      assert.strictEqual(disconnect.mock.calls.length, 0);
      assert.strictEqual(south['client'], liveClient);

      // Only the local test client created inside testItem() gets closed.
      assert.strictEqual(testClient.end.mock.calls.length, 1);
      assert.deepStrictEqual(testClient.end.mock.calls[0].arguments, [true]);
    });
  });
});

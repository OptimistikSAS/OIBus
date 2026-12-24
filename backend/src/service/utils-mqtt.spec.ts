import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { SouthMQTTItemSettings, SouthMQTTSettings } from '../../shared/model/connector/south-settings.model';

import type { SouthConnectorItemEntity } from '../model/south-connector.model';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createMock, type Mocked } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import * as utils from './utils-mqtt';

const scanMode = {
  id: 'subscription',
  name: 'subscription',
  description: '',
  type: 'cron' as const,
  cron: '',
  interval: null,
  activationWindow: null,
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
};
const auditFields = { createdBy: '', updatedBy: '', createdAt: '', updatedAt: '' };
const items: Array<SouthConnectorItemEntity<SouthMQTTItemSettings>> = [
  {
    id: 'id1',
    name: 'item1',
    description: null,
    enabled: true,
    settings: { topic: 'my/first/topic' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id2',
    name: 'item2',
    description: null,
    enabled: true,
    settings: { topic: 'my/+/+/topic/with/wildcard/#' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id3',
    name: 'item3',
    description: null,
    enabled: true,
    settings: { topic: 'my/wrong/topic////' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id4',
    name: 'item4',
    description: null,
    enabled: true,
    settings: { topic: 'json/topic' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id5',
    name: 'item5',
    description: null,
    enabled: true,
    settings: { topic: 'json/topic' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id6',
    name: 'item6',
    description: null,
    enabled: true,
    settings: { topic: 'json/topic' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id7',
    name: 'item7',
    description: null,
    enabled: false,
    settings: { topic: 'disabled/topic' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id8',
    name: 'item8',
    description: null,
    enabled: true,
    settings: { topic: 'my/second/topic' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id9',
    name: 'item9',
    description: null,
    enabled: true,
    settings: { topic: 'my/second/topic' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  },
  {
    id: 'id10',
    name: 'item10',
    description: null,
    enabled: true,
    settings: { topic: 'simple/+' },
    scanMode,
    ...auditFields,
    group: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null,
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  }
];

const bareHashItem: SouthConnectorItemEntity<SouthMQTTItemSettings> = {
  id: 'id11',
  name: 'item11',
  description: null,
  enabled: true,
  settings: { topic: '#' },
  scanMode,
  ...auditFields,
  group: null,
  maxReadInterval: null,
  readDelay: null,
  startTimeOffset: null,
  endTimeOffset: null,
  recoveryStrategy: null,
  emptyIntervalStrategy: null,
  cachingStrategy: null,
  thresholdType: null,
  threshold: null,
  rangeLow: null,
  rangeHigh: null,
  maxCachingInterval: null
};

describe('Service utils MQTT', () => {
  let logger: PinoLogger;
  let decryptTextMock: ReturnType<typeof mock.fn>;
  let certificateService: Mocked<CertificateService>;

  beforeEach(() => {
    logger = new PinoLogger();
    decryptTextMock = mock.method(encryptionService, 'decryptText', (text: unknown) => text) as ReturnType<typeof mock.fn>;
    certificateService = createMock<CertificateService>({
      getKeyPair: () => ({ name: 'MQTT client', certificate: 'cert', certificateChain: 'chain', privateKey: 'key' })
    });
  });

  afterEach(() => {
    mock.restoreAll();
  });

  describe('createConnectionOptions', () => {
    it('should create connection options without auth', async () => {
      const result = utils.createConnectionOptions(
        'connectorId',
        {
          url: 'url',
          qos: '1',
          reconnectPeriod: 10000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 100,
          authentication: {
            type: 'none'
          },
          certificateValidation: 'standard',
          trustedCertificateId: null,
          connectTimeout: 10_000,
          persistent: false
        },
        logger,
        {},
        certificateService
      );
      assert.deepStrictEqual(
        { ...result, log: undefined },
        {
          reconnectPeriod: 0,
          connectTimeout: 10_000,
          queueQoSZero: false,
          clean: true,
          log: undefined,
          resubscribe: false,
          clientId: 'connectorId'
        }
      );
      assert.strictEqual(typeof result.log, 'function');
      assert.strictEqual(decryptTextMock.mock.calls.length, 0);

      result.log!('test');
      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, ['test']);

      result.log!({ object: 'test' });
      assert.deepStrictEqual(logger.trace.mock.calls[1].arguments, [JSON.stringify({ object: 'test' })]);
    });

    it('should not log when trace level is not enabled', async () => {
      logger.isLevelEnabled.mock.mockImplementation(() => false);
      const result = utils.createConnectionOptions(
        'connectorId',
        {
          url: 'url',
          qos: '1',
          reconnectPeriod: 10000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 100,
          authentication: {
            type: 'none'
          },
          certificateValidation: 'standard',
          trustedCertificateId: null,
          connectTimeout: 10_000,
          persistent: false
        },
        logger,
        {},
        certificateService
      );

      result.log!('should not be logged');
      assert.strictEqual(logger.trace.mock.calls.length, 0);
    });

    it('should create connection options with password', async () => {
      const result = utils.createConnectionOptions(
        'connectorId',
        {
          url: 'url',
          persistent: true,
          qos: '1',
          reconnectPeriod: 10000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 100,
          authentication: {
            type: 'basic',
            username: 'username',
            password: 'password'
          },
          certificateValidation: 'standard',
          trustedCertificateId: null,
          connectTimeout: 10_000
        },
        logger,
        {},
        certificateService
      );
      assert.deepStrictEqual(
        { ...result, log: undefined },
        {
          reconnectPeriod: 0,
          connectTimeout: 10_000,
          queueQoSZero: false,
          log: undefined,
          resubscribe: true,
          clean: false,
          clientId: 'connectorId',
          username: 'username',
          password: 'password'
        }
      );
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['password']);

      // Packet logged by the MQTT client when it connects
      result.log!('_writePacket :: packet: %O', { cmd: 'connect', clientId: 'connectorId', username: 'username', password: 'secret' });
      result.log!('_writePacket :: packet: %O', { cmd: 'connect', password: Buffer.from('secret') });
      assert.deepStrictEqual(
        logger.trace.mock.calls.map(call => call.arguments[0]),
        [
          '_writePacket :: packet: %O {"cmd":"connect","clientId":"connectorId","username":"username","password":"***"}',
          '_writePacket :: packet: %O {"cmd":"connect","password":"***"}'
        ]
      );
    });

    it('should present the certificate of the store, followed by its chain, with its private key', async () => {
      const result = utils.createConnectionOptions(
        'connectorId',
        {
          url: 'mqtts://broker',
          persistent: false,
          qos: '1',
          reconnectPeriod: 10000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 100,
          authentication: {
            type: 'cert',
            certificateId: 'certificateId'
          },
          certificateValidation: 'standard',
          trustedCertificateId: null,
          connectTimeout: 10_000
        },
        logger,
        {},
        certificateService
      );
      assert.deepStrictEqual(
        { ...result, log: undefined },
        {
          reconnectPeriod: 0,
          connectTimeout: 10_000,
          queueQoSZero: false,
          log: undefined,
          resubscribe: false,
          clean: true,
          clientId: 'connectorId',
          cert: 'cert\nchain',
          key: 'key'
        }
      );
      assert.strictEqual(decryptTextMock.mock.calls.length, 0);
      assert.deepStrictEqual(certificateService.getKeyPair.mock.calls[0].arguments, ['certificateId', 'client-authentication']);
    });

    it('should present a certificate of the store without chain', async () => {
      certificateService.getKeyPair.mock.mockImplementation(() => ({
        name: 'MQTT client',
        certificate: 'cert',
        certificateChain: null,
        privateKey: 'key'
      }));
      const result = utils.createConnectionOptions(
        'connectorId',
        {
          url: 'mqtts://broker',
          persistent: false,
          qos: '1',
          reconnectPeriod: 10000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 100,
          authentication: {
            type: 'cert',
            certificateId: 'certificateId'
          },
          certificateValidation: 'standard',
          trustedCertificateId: null,
          connectTimeout: 10_000
        },
        logger,
        {},
        certificateService
      );
      assert.strictEqual(result.cert, 'cert');
      assert.strictEqual(result.key, 'key');
    });

    it('should refuse a certificate the store refuses (revoked, without the purpose)', async () => {
      certificateService.getKeyPair.mock.mockImplementation(() => {
        throw new Error('Certificate "MQTT client" is revoked');
      });
      assert.throws(
        () =>
          utils.createConnectionOptions(
            'connectorId',
            {
              url: 'mqtts://broker',
              persistent: false,
              qos: '1',
              reconnectPeriod: 10000,
              maxNumberOfMessages: 1000,
              flushMessageTimeout: 100,
              authentication: {
                type: 'cert',
                certificateId: 'certificateId'
              },
              certificateValidation: 'standard',
              trustedCertificateId: null,
              connectTimeout: 10_000
            },
            logger,
            {},
            certificateService
          ),
        { message: 'Certificate "MQTT client" is revoked' }
      );
    });

    it('should refuse the certificate authentication without certificate', async () => {
      assert.throws(
        () =>
          utils.createConnectionOptions(
            'connectorId',
            {
              url: 'mqtts://broker',
              persistent: false,
              qos: '1',
              reconnectPeriod: 10000,
              maxNumberOfMessages: 1000,
              flushMessageTimeout: 100,
              authentication: {
                type: 'cert',
                certificateId: null as unknown as string
              },
              certificateValidation: 'standard',
              trustedCertificateId: null,
              connectTimeout: 10_000
            },
            logger,
            {},
            certificateService
          ),
        {
          message:
            'The certificate authentication selects no certificate: select the certificate OIBus presents to the broker, from the ' +
            'certificate store, in the authentication settings'
        }
      );
      assert.strictEqual(certificateService.getKeyPair.mock.calls.length, 0);
    });

    it('should tell whether the certificate authentication selects no certificate', () => {
      const settings = (authentication: SouthMQTTSettings['authentication']) => ({ authentication }) as SouthMQTTSettings;
      assert.strictEqual(utils.selectsNoMQTTClientCertificate(settings({ type: 'cert' })), true);
      assert.strictEqual(utils.selectsNoMQTTClientCertificate(settings({ type: 'cert', certificateId: '' })), true);
      assert.strictEqual(utils.selectsNoMQTTClientCertificate(settings({ type: 'cert', certificateId: 'certificateId' })), false);
      assert.strictEqual(utils.selectsNoMQTTClientCertificate(settings({ type: 'basic', username: 'user' })), false);
    });

    it('should validate the certificate of the broker with the TLS options given', async () => {
      const tls = { ca: ['trusted certificate'] };
      const result = utils.createConnectionOptions(
        'connectorId',
        {
          url: 'mqtts://broker',
          qos: '1',
          reconnectPeriod: 10000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 100,
          authentication: { type: 'none' },
          certificateValidation: 'trusted',
          trustedCertificateId: 'trustedId',
          connectTimeout: 10_000,
          persistent: false
        },
        logger,
        tls,
        certificateService
      );
      assert.deepStrictEqual(result.ca, ['trusted certificate']);
      assert.strictEqual(result.rejectUnauthorized, undefined);
      assert.strictEqual(result.wsOptions, undefined);
    });

    it('should give the TLS options to the WebSocket connection of a broker reached over wss', async () => {
      const checkServerIdentity = () => undefined;
      const tls = { ca: ['trusted certificate'], allowPartialTrustChain: true, checkServerIdentity };
      const result = utils.createConnectionOptions(
        'connectorId',
        {
          url: 'wss://broker/mqtt',
          qos: '1',
          reconnectPeriod: 10000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 100,
          authentication: { type: 'none' },
          certificateValidation: 'trusted',
          trustedCertificateId: 'trustedId',
          connectTimeout: 10_000,
          persistent: false
        },
        logger,
        tls,
        certificateService
      );

      assert.deepStrictEqual(result.wsOptions, tls);
    });
  });

  describe('getMQTTProbeTarget', () => {
    const settings = (url: string): SouthMQTTSettings => ({
      url,
      qos: '1',
      reconnectPeriod: 10000,
      maxNumberOfMessages: 1000,
      flushMessageTimeout: 100,
      authentication: { type: 'none' },
      certificateValidation: 'standard',
      trustedCertificateId: null,
      connectTimeout: 5000,
      persistent: false
    });

    it('should read the certificate of the brokers over TLS, on their default port', () => {
      assert.deepStrictEqual(utils.getMQTTProbeTarget(settings('mqtts://broker')), {
        url: 'mqtts://broker',
        defaultPort: 8883,
        proxy: null,
        timeoutMs: 5000
      });
      assert.strictEqual(utils.getMQTTProbeTarget(settings('tls://broker:8884'))!.defaultPort, 8883);
      assert.strictEqual(utils.getMQTTProbeTarget(settings('wss://broker/mqtt'))!.defaultPort, 443);
    });

    it('should read nothing without TLS, or from an invalid URL', () => {
      assert.strictEqual(utils.getMQTTProbeTarget(settings('mqtt://broker')), null);
      assert.strictEqual(utils.getMQTTProbeTarget(settings('ws://broker')), null);
      assert.strictEqual(utils.getMQTTProbeTarget(settings('not a url')), null);
    });
  });

  describe('getItem', () => {
    it('should return the correct item for an exact topic match (id1)', () => {
      assert.deepStrictEqual(utils.getItem('my/first/topic', items), items[0]);
    });

    it('should return the correct item for a complex wildcard topic match (id2)', () => {
      assert.deepStrictEqual(utils.getItem('my/level1/level2/topic/with/wildcard/extra/levels', items), items[1]);
    });

    it('should handle topics with consecutive slashes (id3)', () => {
      assert.deepStrictEqual(utils.getItem('my/wrong/topic////', items), items[2]);
    });

    it('should return the correct item for json/topic (id4, id5, or id6)', () => {
      assert.throws(() => utils.getItem('json/topic', items), /Topic "json\/topic" should be subscribed only once/);
    });

    it('should throw an error when no item matches the topic', () => {
      assert.throws(() => utils.getItem('non/existent/topic', items), {
        message: "Item can't be determined from topic non/existent/topic"
      });
    });

    it('should throw an error when multiple items match the topic (id8 and id9)', () => {
      assert.throws(() => utils.getItem('my/second/topic', items), /Topic "my\/second\/topic" should be subscribed only once/);
    });

    it('should throw an error when trying to match a disabled item (id7)', () => {
      assert.throws(() => utils.getItem('disabled/topic', items), { message: "Item can't be determined from topic disabled/topic" });
    });

    it('should return the correct item for a simple wildcard match (id10)', () => {
      assert.deepStrictEqual(utils.getItem('simple/match', items), items[9]);
    });

    it('should match when wildcard count matches path chunks (id2)', () => {
      assert.deepStrictEqual(utils.getItem('my/level1/level2/topic/with/wildcard/extra', items), items[1]);
    });

    it('should not match when wildcard count does not match path chunks (id2)', () => {
      assert.throws(() => utils.getItem('my/level1/topic/with/wildcard', items), {
        message: "Item can't be determined from topic my/level1/topic/with/wildcard"
      });
    });

    it('should handle empty items array', () => {
      assert.throws(() => utils.getItem('any/topic', []), { message: "Item can't be determined from topic any/topic" });
    });

    it('should match an item whose topic is the bare "#" wildcard', () => {
      assert.deepStrictEqual(utils.getItem('any/completely/different/topic', [bareHashItem]), bareHashItem);
    });

    describe('with items changing while running', () => {
      const createItem = (id: string, topic: string, enabled = true): SouthConnectorItemEntity<SouthMQTTItemSettings> => ({
        ...items[0],
        id,
        name: id,
        enabled,
        settings: { topic }
      });

      it('should use the new items when the array is replaced', () => {
        const before = [createItem('1', 'a/b'), createItem('2', 'c/+')];
        assert.strictEqual(utils.getItem('a/b', before), before[0]);

        const after = [createItem('1', 'a/z'), createItem('3', 'a/b')];
        assert.strictEqual(utils.getItem('a/b', after), after[1]);
        assert.throws(() => utils.getItem('c/d', after), { message: "Item can't be determined from topic c/d" });
      });

      it('should follow an item enabled or disabled in place', () => {
        const list = [createItem('1', 'a/b'), createItem('2', 'a/b', false), createItem('3', 'c/+', false)];
        assert.strictEqual(utils.getItem('a/b', list), list[0]);

        list[1].enabled = true;
        assert.throws(() => utils.getItem('a/b', list), /should be subscribed only once/);
        list[0].enabled = false;
        assert.strictEqual(utils.getItem('a/b', list), list[1]);
        assert.throws(() => utils.getItem('c/d', list), /can't be determined/);
        list[2].enabled = true;
        assert.strictEqual(utils.getItem('c/d', list), list[2]);
      });

      it('should follow a topic changed in place and an added item', () => {
        const list = [createItem('1', 'a/b'), createItem('2', 'c/d')];
        assert.strictEqual(utils.getItem('a/b', list), list[0]);

        list[0].settings.topic = 'x/y';
        assert.throws(() => utils.getItem('a/b', list), /can't be determined/);
        assert.strictEqual(utils.getItem('x/y', list), list[0]);
        list[1].settings.topic = 'c/#';
        assert.strictEqual(utils.getItem('c/e/f', list), list[1]);
        list.push(createItem('3', 'c/e/f'));
        assert.throws(() => utils.getItem('c/e/f', list), /should be subscribed only once/);
      });

      it('should list the duplicates in the order of the items', () => {
        const list = [createItem('1', 'a/+'), createItem('2', 'a/b'), createItem('3', '#'), createItem('4', 'a/b')];
        assert.throws(() => utils.getItem('a/b', list), {
          message: `Topic "a/b" should be subscribed only once but it has the following subscriptions: ${JSON.stringify(list)}`
        });
      });
    });

    describe('Testing with a filtered items list to avoid duplicates', () => {
      const filteredItems = [items[0], items[1], items[2], items[6], items[9]];

      it('should return the correct item for an exact topic match', () => {
        assert.deepStrictEqual(utils.getItem('my/first/topic', filteredItems), items[0]);
      });

      it('should return the correct item for a complex wildcard topic match', () => {
        assert.deepStrictEqual(utils.getItem('my/level1/level2/topic/with/wildcard/extra/levels', filteredItems), items[1]);
      });

      it('should return the correct item for a simple wildcard match', () => {
        assert.deepStrictEqual(utils.getItem('simple/match', filteredItems), items[9]);
      });
    });
  });

  it('hasWildcard should tell the items receiving several topics', () => {
    const withTopic = (topic: string) => ({ ...items[0], settings: { ...items[0].settings, topic } });
    assert.strictEqual(utils.hasWildcard(withTopic('sensors/#')), true);
    assert.strictEqual(utils.hasWildcard(withTopic('sensors/+/temperature')), true);
    assert.strictEqual(utils.hasWildcard(withTopic('#')), true);
    assert.strictEqual(utils.hasWildcard(withTopic('sensors/a')), false);
    // Not a wildcard inside a level
    assert.strictEqual(utils.hasWildcard(withTopic('sensors/a+b')), false);
  });

  describe('wildcardTopic', () => {
    it('should check wildcard', () => {
      assert.deepStrictEqual(utils.wildcardTopic('/my/topic', '/my/topic'), []);
      assert.deepStrictEqual(utils.wildcardTopic('/my/topic', '#'), ['/my/topic']);
      assert.deepStrictEqual(utils.wildcardTopic('/my/test/topic', '/my/+/topic'), ['test']);
      assert.deepStrictEqual(utils.wildcardTopic('/my/topic/test', '/my/topic/#'), ['test']);
      assert.deepStrictEqual(utils.wildcardTopic('/my/topic/test/leaf', '/my/topic/#'), ['test/leaf']);
      assert.strictEqual(utils.wildcardTopic('/my/topic/test', '/my/topic/wrong/with/more/fields'), null);
      assert.strictEqual(utils.wildcardTopic('/my/topic/test', '/my/topic/test/with/more/fields'), null);
    });
  });
});

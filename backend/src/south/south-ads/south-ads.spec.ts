import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { AdsDataType } from 'ads-client';

import type { OIBusPointRecord } from '../../../shared/model/common/content.model';
import type { SouthADSItemSettings, SouthADSSettings } from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthADSClass from './south-ads';

const nodeRequire = require;

const buildItem = (
  id: string,
  name: string,
  overrides: Partial<SouthConnectorItemEntity<SouthADSItemSettings>> = {}
): SouthConnectorItemEntity<SouthADSItemSettings> => ({
  id,
  name,
  description: null,
  enabled: true,
  settings: { address: name },
  scanMode: testData.scanMode.list[0],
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
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: '',
  ...overrides
});

const configuration: SouthConnectorEntity<SouthADSSettings, SouthADSItemSettings> = {
  id: 'southId',
  name: 'south',
  type: 'ads',
  description: 'my test connector',
  enabled: true,
  settings: {
    port: 851,
    netId: '10.211.55.3.1.1',
    clientAdsPort: 32750,
    routerTcpPort: 48898,
    clientAmsNetId: '10.211.55.2.1.1',
    routerAddress: '10.211.55.3',
    retryInterval: 10000,
    plcName: 'PLC_TEST.',
    boolAsText: 'integer',
    enumAsText: 'text',
    structureFiltering: [
      { name: 'ST_Example', fields: 'SomeReal,SomeDate' },
      { name: 'Tc2_Standard.TON', fields: '*' }
    ]
  },
  groups: [],
  items: [buildItem('id1', 'GVL_Test.TestINT1'), buildItem('id2', 'GVL_Test.TestINT2')],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
};

const withSettings = (settings: Partial<SouthADSSettings>) => ({ ...configuration, settings: { ...configuration.settings, ...settings } });

const deviceInfoItems = (adsState: string) => ({
  items: [
    { key: 'Device name', value: 'TestDevice' },
    { key: 'Firmware version', value: '3.1.4000' },
    { key: 'ADS state', value: adsState },
    { key: 'Device state', value: '0' }
  ]
});

// Data types as getDataType() of ads-client returns them: an array has the type of its elements, and an enum its base type
const buildDataType = (type: string, overrides: Partial<AdsDataType> = {}): AdsDataType => ({
  version: 1,
  hashValue: 0,
  typeHashValue: 0,
  size: 0,
  offset: 0,
  adsDataType: 0,
  adsDataTypeStr: '',
  flags: 0,
  flagsStr: ['DataType'],
  arrayDimension: 0,
  name: '',
  type,
  comment: '',
  arrayInfos: [],
  subItems: [],
  typeGuid: '',
  rpcMethods: [],
  attributes: [],
  enumInfos: [],
  extendedFlags: 0,
  reserved: Buffer.alloc(0),
  ...overrides
});
const arrayOf = (length: number) => ({ arrayInfos: [{ startIndex: 0, length }] });
const testEnum = {
  enumInfos: [
    { name: 'Disabled', value: 0 },
    { name: 'Starting', value: 50 },
    { name: 'Running', value: 100 }
  ]
};
const intDataType = buildDataType('INT');
const symbol1 = { indexGroup: 0x4040, indexOffset: 0x0001, size: 2, type: 'INT' };
const symbol2 = { indexGroup: 0x4040, indexOffset: 0x0002, size: 2, type: 'INT' };
const rawSuccess = (...bytes: Array<number>) => ({ success: true, value: Buffer.from(bytes), errorCode: 0, errorStr: '' });

const timeValue = (pointId: string, value: string): OIBusPointRecord => ({
  pointId,
  timestamp: testData.constants.dates.FAKE_NOW,
  value
});

const lastValues = (...values: Array<[itemId: string, value: Array<string>, instant: string]>) =>
  new Map(
    values.map(([itemId, value, instant]) => [itemId, { itemId, groupId: null, queryTime: instant, value, trackedInstant: instant }])
  );

const logged = (logMock: Mock<(...args: Array<unknown>) => unknown>, predicate: (message: string) => boolean, argumentIndex = 0) =>
  logMock.mock.calls.some(c => typeof c.arguments[argumentIndex] === 'string' && predicate(c.arguments[argumentIndex] as string));

const createAdsClient = () => ({
  connection: { connected: true },
  connect: mock.fn(async () => ({ targetAmsNetId: 'targetAmsNetId', localAmsNetId: 'localAmsNetId', localAdsPort: 'localAdsPort' })),
  disconnect: mock.fn(async () => undefined),
  readValue: mock.fn(async (): Promise<unknown> => undefined),
  getSymbols: mock.fn(async (): Promise<Record<string, unknown>> => ({})),
  getDataType: mock.fn(async (_type: string) => intDataType),
  readRawMulti: mock.fn(async (_commands: Array<unknown>): Promise<Array<unknown>> => []),
  convertFromRaw: mock.fn(async (_data: unknown, _dataType: unknown, _attributes?: unknown): Promise<unknown> => 0),
  readDeviceInfo: mock.fn(async () => ({ deviceName: 'TestDevice', majorVersion: 3, minorVersion: 1, versionBuild: 4000 })),
  readState: mock.fn(async () => ({ adsState: 5, adsStateStr: 'Run' as string | undefined, deviceState: 0 })),
  getSymbol: mock.fn(async (_address: string): Promise<unknown> => {
    throw new Error('getSymbol not implemented');
  })
});

describe('South ADS', () => {
  let SouthADS: typeof SouthADSClass;
  let south: SouthADSClass;
  let logger: PinoLogger;
  let southCacheRepository: Mocked<SouthCacheRepository>;
  let addContent: Mock<SouthADSClass['addContent']>;
  let adsClient: ReturnType<typeof createAdsClient>;

  // SUT does `new Client(...)`: a regular function is required
  const createAdsMocks = () => ({
    Client: mock.fn(function (_options: unknown) {
      return adsClient;
    })
  });
  const adsExports = { __esModule: true, ...createAdsMocks() };

  before(() => {
    mockModule(nodeRequire, 'ads-client', adsExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    SouthADS = reloadModule<{ default: typeof SouthADSClass }>(nodeRequire, './south-ads').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    adsClient = createAdsClient();
    Object.assign(adsExports, createAdsMocks());
    southCacheRepository = createMock<SouthCacheRepository>({ getItemsLastValues: () => new Map() });
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    south = new SouthADS(
      configuration,
      mock.fn(async () => undefined),
      southCacheRepository,
      'cacheFolder'
    );
    addContent = mock.method(south, 'addContent', async () => undefined);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  // Keeps the symbol cache empty: every item goes through the readAdsSymbol fallback path
  const skipSymbolCache = () => {
    south['buildSymbolCache'] = mock.fn(async () => undefined);
  };

  it('should properly connect to a remote instance', async () => {
    await south.start();
    await south.connect();
    assert.deepStrictEqual(adsExports.Client.mock.calls[0].arguments[0], {
      autoReconnect: false,
      localAdsPort: 32750,
      localAmsNetId: '10.211.55.2.1.1',
      routerAddress: '10.211.55.3',
      routerTcpPort: 48898,
      targetAdsPort: 851,
      targetAmsNetId: '10.211.55.3.1.1'
    });
  });

  it('should properly create connection options', async () => {
    south.connectorConfiguration = withSettings({ clientAmsNetId: null, clientAdsPort: null, routerAddress: null, routerTcpPort: null });
    const result = south.createConnectionOptions();
    assert.deepStrictEqual(result, {
      targetAmsNetId: configuration.settings.netId,
      targetAdsPort: configuration.settings.port,
      autoReconnect: false
    });
  });

  it('should retry to connect in case of failure', async () => {
    adsClient.connect.mock.mockImplementationOnce(() => {
      throw new Error('connection error');
    });
    mock.method(south, 'disconnectAdsClient', async () => undefined);

    await south.connect();
    assert.ok(logged(logger.error, message => message === 'ADS connect error: connection error'));

    // Timer is set for reconnect — disconnect should clear it
    await south.disconnect();
    // After disconnect, ticking should NOT trigger additional connect calls
    const connectCallsBefore = adsClient.connect.mock.calls.length;
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(adsClient.connect.mock.calls.length, connectCallsBefore);
  });

  it('should not retry to connect if disconnecting', async () => {
    adsClient.connect.mock.mockImplementationOnce(() => {
      throw new Error('connection error');
    });
    const disconnect = mock.method(south, 'disconnect', async () => undefined);
    south['disconnecting'] = true;

    await south.connect();
    assert.ok(logged(logger.error, message => message === 'ADS connect error: connection error'));
    assert.strictEqual(disconnect.mock.calls.length, 1);
    // No setTimeout should have been triggered — ticking should not cause additional connect calls
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(adsClient.connect.mock.calls.length, 1);
  });

  describe('parseValues', () => {
    const pointId = configuration.items[1].name;
    const parse = (dataType: string, value: unknown, { subItems, enumInfos }: Partial<AdsDataType> = {}) =>
      south.parseValues(pointId, dataType, value, testData.constants.dates.FAKE_NOW, subItems, enumInfos);

    it('should parse BYTE value', () => {
      assert.deepStrictEqual(parse('BYTE', '123'), [timeValue(pointId, '123')]);
    });

    it('should keep every digit of the LINT and ULINT values, returned as BigInt by ads-client', () => {
      assert.deepStrictEqual(parse('LINT', 9223372036854775807n), [timeValue(pointId, '9223372036854775807')]);
      assert.deepStrictEqual(parse('LINT', -9223372036854775808n), [timeValue(pointId, '-9223372036854775808')]);
      assert.deepStrictEqual(parse('LINT', 0n), [timeValue(pointId, '0')]);
      assert.deepStrictEqual(parse('ULINT', 18446744073709551615n), [timeValue(pointId, '18446744073709551615')]);
      assert.deepStrictEqual(parse('ULINT', [9007199254740993n, 1n]), [
        timeValue(`${pointId}.0`, '9007199254740993'),
        timeValue(`${pointId}.1`, '1')
      ]);
    });

    it('should keep every digit of the LWORD and LTIME values, returned as BigInt by ads-client', () => {
      assert.deepStrictEqual(parse('LWORD', 0x0123456789abcdefn), [timeValue(pointId, '81985529216486895')]);
      // LTIME#1S500MS, in nanoseconds
      assert.deepStrictEqual(parse('LTIME', 1500000000n), [timeValue(pointId, '1500000000')]);
    });

    it('should parse BOOL value', () => {
      assert.deepStrictEqual(parse('BOOL', true), [timeValue(pointId, '1')]);
      assert.deepStrictEqual(parse('BOOL', false), [timeValue(pointId, '0')]);

      south.connectorConfiguration = withSettings({ boolAsText: 'text' });
      assert.deepStrictEqual(parse('BOOL', true), [timeValue(pointId, 'true')]);
    });

    it('should parse REAL value', () => {
      assert.deepStrictEqual(parse('REAL', '123.4'), [timeValue(pointId, '123.4')]);
    });

    it('should parse STRING value', () => {
      assert.deepStrictEqual(parse('STRING', 'string'), [timeValue(pointId, 'string')]);
      assert.deepStrictEqual(parse('STRING(35)', 'string'), [timeValue(pointId, 'string')]);
    });

    it('should parse DATE and DATE_AND_TIME values, returned as Date by ads-client', () => {
      assert.deepStrictEqual(parse('DATE', new Date('2024-02-29T00:00:00.000Z')), [timeValue(pointId, '2024-02-29T00:00:00.000Z')]);
      assert.deepStrictEqual(parse('DATE', new Date(0)), [timeValue(pointId, '1970-01-01T00:00:00.000Z')]);
      assert.deepStrictEqual(parse('DATE_AND_TIME', new Date('2024-02-29T12:34:56.000Z')), [
        timeValue(pointId, '2024-02-29T12:34:56.000Z')
      ]);
    });

    it('should parse each element of an array', () => {
      assert.deepStrictEqual(parse('INT', [0, 10, 200]), [
        timeValue(`${pointId}.0`, '0'),
        timeValue(`${pointId}.1`, '10'),
        timeValue(`${pointId}.2`, '200')
      ]);
      assert.deepStrictEqual(parse('BOOL', [true, false]), [timeValue(`${pointId}.0`, '1'), timeValue(`${pointId}.1`, '0')]);
      assert.deepStrictEqual(parse('STRING(10)', ['first', 'second']), [
        timeValue(`${pointId}.0`, 'first'),
        timeValue(`${pointId}.1`, 'second')
      ]);
      assert.deepStrictEqual(parse('INT', []), []);
    });

    it('should parse each element of a matrix', () => {
      const matrix = [
        [1, 2],
        [3, 4]
      ];
      assert.deepStrictEqual(parse('INT', matrix), [
        timeValue(`${pointId}.0.0`, '1'),
        timeValue(`${pointId}.0.1`, '2'),
        timeValue(`${pointId}.1.0`, '3'),
        timeValue(`${pointId}.1.1`, '4')
      ]);
    });

    it('should parse the filtered fields of a structure', () => {
      const subItems = [
        buildDataType('STRING(50)', { name: 'SomeText' }),
        buildDataType('REAL', { name: 'SomeReal' }),
        buildDataType('DATE_AND_TIME', { name: 'SomeDate' })
      ];
      const value = { SomeText: 'Hello ads-client', SomeReal: 3.1415927410125732, SomeDate: new Date('2020-04-13T12:25:33.000Z') };

      assert.deepStrictEqual(parse('ST_Example', value, { subItems }), [
        timeValue(`${pointId}.SomeReal`, '3.1415927410125732'),
        timeValue(`${pointId}.SomeDate`, '2020-04-13T12:25:33.000Z')
      ]);

      assert.deepStrictEqual(parse('Another_Struct', value, { subItems }), []);
      assert.ok(
        logged(
          logger.debug,
          message =>
            message ===
            `Data Structure Another_Struct not parsed for data ${pointId}. To parse it, please specify it in the connector settings`
        )
      );
    });

    it('should parse the enums, arrays and structures of an array of structures', () => {
      south.connectorConfiguration = withSettings({
        structureFiltering: [
          { name: 'ST_Machine', fields: '*' },
          { name: 'ST_Motor', fields: 'Speed' }
        ]
      });
      const subItems = [
        buildDataType('INT', { name: 'State', ...testEnum }),
        buildDataType('REAL', { name: 'Setpoints', ...arrayOf(2) }),
        buildDataType('ST_Motor', {
          name: 'Motor',
          subItems: [buildDataType('REAL', { name: 'Speed' }), buildDataType('BOOL', { name: 'Running' })]
        })
      ];
      const machines = [
        { State: { name: 'Running', value: 100 }, Setpoints: [1.5, 2.5], Motor: { Speed: 1450.5, Running: true } },
        { State: { name: 'Disabled', value: 0 }, Setpoints: [0, 3.5], Motor: { Speed: 0, Running: false } }
      ];

      assert.deepStrictEqual(parse('ST_Machine', machines, { subItems }), [
        timeValue(`${pointId}.0.State`, 'Running'),
        timeValue(`${pointId}.0.Setpoints.0`, '1.5'),
        timeValue(`${pointId}.0.Setpoints.1`, '2.5'),
        timeValue(`${pointId}.0.Motor.Speed`, '1450.5'),
        timeValue(`${pointId}.1.State`, 'Disabled'),
        timeValue(`${pointId}.1.Setpoints.0`, '0'),
        timeValue(`${pointId}.1.Setpoints.1`, '3.5'),
        timeValue(`${pointId}.1.Motor.Speed`, '0')
      ]);
    });

    it('should parse Enum value', () => {
      const running = { name: 'Running', value: 100 };
      const disabled = { name: 'Disabled', value: 0 };
      assert.deepStrictEqual(parse('INT', running, testEnum), [timeValue(pointId, 'Running')]);
      assert.deepStrictEqual(parse('INT', [disabled, running], testEnum), [
        timeValue(`${pointId}.0`, 'Disabled'),
        timeValue(`${pointId}.1`, 'Running')
      ]);
      // ads-client gives an empty name to a value which is not declared in the enum
      assert.deepStrictEqual(parse('INT', { name: '', value: 7 }, testEnum), [timeValue(pointId, '7')]);

      south.connectorConfiguration = withSettings({ enumAsText: 'integer' });
      assert.deepStrictEqual(parse('INT', running, testEnum), [timeValue(pointId, '100')]);
      assert.deepStrictEqual(parse('INT', disabled, testEnum), [timeValue(pointId, '0')]);
      // The values of an enum based on a 64-bit integer are BigInt
      assert.deepStrictEqual(parse('LINT', { name: 'Running', value: 9007199254740993n }, testEnum), [
        timeValue(pointId, '9007199254740993')
      ]);
    });

    it('should parse Bad Type value', () => {
      assert.deepStrictEqual(parse('BAD', 'value'), []);
      assert.ok(logged(logger.warn, message => message === `dataType BAD not supported yet for point ${pointId}. Value was "value"`));
      assert.deepStrictEqual(parse('FB_Empty', 1n), []);
      assert.ok(logged(logger.warn, message => message === `dataType FB_Empty not supported yet for point ${pointId}. Value was "1"`));
    });
  });

  it('should query last point', async () => {
    skipSymbolCache();
    // Shaped like an actual OIBusPointRecord (rather than a bare `[1]`) since caching-strategy
    // filtering now reads `.value` off each produced value to compare against the cache.
    mock.method(south, 'readAdsSymbol', async () => [timeValue('p', '1')]);

    await south.directQuery(configuration.items);

    assert.strictEqual(addContent.mock.calls.length, 1);
    assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
      type: 'record-list',
      content: [timeValue('p', '1'), timeValue('p', '1')]
    });
    assert.strictEqual(addContent.mock.calls[0].arguments[1], testData.constants.dates.FAKE_NOW);
    assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [configuration.items[0], configuration.items[1]]);
  });

  it('should manage query last point disconnect errors', async () => {
    skipSymbolCache();
    mock.method(south, 'readAdsSymbol', async () => {
      throw { ...new Error(''), message: 'Client is not connected' };
    });

    await south.directQuery(configuration.items);
    assert.ok(logged(logger.error, message => message.includes('ADS client disconnected while reading 2 item(s). Reconnecting'), 1));

    // Reconnect timer is now set — advancing time fires the reconnection
    assert.strictEqual(adsClient.connect.mock.calls.length, 0);
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(adsClient.connect.mock.calls.length, 1);
    // Disconnect clears the timer: no more calls after it
    await south.disconnect();
    const connectCallsAfterDisconnect = adsClient.connect.mock.calls.length;
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(adsClient.connect.mock.calls.length, connectCallsAfterDisconnect);
  });

  it('should leave the connection opened since when a query stop() did not wait for fails', async () => {
    mock.method(south as unknown as Record<string, () => Promise<void>>, 'buildSymbolCache', async () => undefined);
    mock.method(south, 'readAdsSymbol', async () => {
      throw new Error('Client is not connected');
    });
    const disconnectMock = mock.method(south, 'disconnect');
    await assert.rejects(
      south['runContext'].run({ items: configuration.items, cancelled: true, abandoned: true }, () =>
        south.directQuery(configuration.items)
      ),
      new Error('Client is not connected')
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
  });

  it('should manage query last point errors', async () => {
    const disconnect = mock.method(south, 'disconnect', async () => undefined);
    skipSymbolCache();
    mock.method(south, 'readAdsSymbol', async () => {
      throw new Error('read error');
    });

    await assert.rejects(south.directQuery(configuration.items), new Error('read error'));
    assert.strictEqual(disconnect.mock.calls.length, 0);
  });

  it('should test ADS connection and return device info', async () => {
    const disconnect = mock.method(south, 'disconnect', async () => undefined);

    const result = await south.testConnection();

    // testConnection() must never touch the connector's own disconnect()/this.client
    assert.strictEqual(disconnect.mock.calls.length, 0);
    assert.strictEqual(south['client'], null);
    assert.strictEqual(adsClient.disconnect.mock.calls.length, 1); // the local test client was closed instead
    assert.deepStrictEqual(result, deviceInfoItems('Run'));
  });

  it('should fall back to the numeric ADS state when adsStateStr is not provided', async () => {
    adsClient.readState.mock.mockImplementation(async () => ({ adsState: 5, adsStateStr: undefined, deviceState: 0 }));
    const disconnect = mock.method(south, 'disconnect', async () => undefined);

    const result = await south.testConnection();

    // testConnection() must never touch the connector's own disconnect()/this.client
    assert.strictEqual(disconnect.mock.calls.length, 0);
    assert.strictEqual(adsClient.disconnect.mock.calls.length, 1); // the local test client was closed instead
    assert.deepStrictEqual(result, deviceInfoItems('5'));
  });

  it('should close the local test client even when testConnection device info fetch fails', async () => {
    adsClient.readDeviceInfo.mock.mockImplementation(() => {
      throw new Error('readDeviceInfo failed');
    });
    const disconnect = mock.method(south, 'disconnect', async () => undefined);

    await assert.rejects(south.testConnection(), new Error('readDeviceInfo failed'));
    assert.strictEqual(disconnect.mock.calls.length, 0);
    assert.strictEqual(south['client'], null);
    assert.strictEqual(adsClient.disconnect.mock.calls.length, 1);
  });

  describe('with a live client', () => {
    let liveClient: SouthADSClass['client'];
    let reconnectTimeout: NodeJS.Timeout;

    beforeEach(async () => {
      await south.start();
      await south.connect();
      adsClient.connect.mock.resetCalls();
      liveClient = south['client'];
      assert.ok(liveClient !== null);
      reconnectTimeout = setTimeout(() => null, 1000);
      south['reconnectTimeout'] = reconnectTimeout;
    });

    const assertLiveClientUntouched = () => {
      // No new Client was created and connected — the live one was reused
      assert.strictEqual(adsClient.connect.mock.calls.length, 0);
      // this.client must be untouched: same reference, still set, never nulled or disconnected
      assert.strictEqual(south['client'], liveClient);
      assert.strictEqual(adsClient.disconnect.mock.calls.length, 0);
      // this.reconnectTimeout must be untouched
      assert.strictEqual(south['reconnectTimeout'], reconnectTimeout);
    };

    it('should reuse the live client in testConnection without touching this.client or reconnectTimeout', async () => {
      const result = await south.testConnection();

      assertLiveClientUntouched();
      assert.deepStrictEqual(result, deviceInfoItems('Run'));
    });

    it('should reuse the live client in testItem without touching this.client or reconnectTimeout', async () => {
      const mockedResult = { pointId: 'pointId', timestamp: '2024-06-10T14:00:00.000Z', value: '42' };
      const readAdsSymbol = mock.method(south, 'readAdsSymbol', async () => [mockedResult]);

      const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

      assertLiveClientUntouched();
      // readAdsSymbol was handed the reused live client, not a fresh one
      assert.strictEqual(readAdsSymbol.mock.calls[0].arguments[2], liveClient);
      assert.deepStrictEqual(result.result, { type: 'record-list', content: [mockedResult] });
      assert.strictEqual(result.connectionDuration, 0);
    });
  });

  it('should read symbol', async () => {
    // The type of the symbol is the declared one: the resolved one is used, like in a scheduled read
    adsClient.readValue.mock.mockImplementationOnce(
      async () => ({
        symbol: { type: 'ARRAY [0..1] OF E_TestEnum' },
        value: [
          { name: 'Disabled', value: 0 },
          { name: 'Running', value: 100 }
        ],
        dataType: buildDataType('INT', { ...arrayOf(2), ...testEnum })
      }),
      0
    );
    adsClient.readValue.mock.mockImplementationOnce(async () => {
      throw new Error('read error');
    }, 1);
    const pointId = `${configuration.settings.plcName}${configuration.items[0].name}`;

    await south.start();
    assert.deepStrictEqual(await south.readAdsSymbol(configuration.items[0], testData.constants.dates.FAKE_NOW), [
      timeValue(`${pointId}.0`, 'Disabled'),
      timeValue(`${pointId}.1`, 'Running')
    ]);
    await assert.rejects(south.readAdsSymbol(configuration.items[0], testData.constants.dates.FAKE_NOW), new Error('read error'));
  });

  it('should disconnect ads client', async () => {
    await south.connect();
    adsClient.disconnect.mock.mockImplementationOnce(async () => {
      throw new Error('disconnect error');
    });

    const disconnectedLogged = () =>
      logged(logger.info, message =>
        message.startsWith(`ADS client disconnected from ${configuration.settings.netId}:${configuration.settings.port} in`)
      );

    await south.disconnect();
    assert.ok(logged(logger.error, message => message.includes('ADS disconnect error') && message.includes('disconnect error')));
    assert.ok(!disconnectedLogged());

    await south.connect();
    const infoCallsAfterSecondConnect = logger.info.mock.calls.length;

    await south.disconnect();
    assert.ok(logger.info.mock.calls.length > infoCallsAfterSecondConnect);
    assert.ok(disconnectedLogged());
  });

  it('should test item and succeed', async () => {
    adsClient.connect.mock.mockImplementationOnce(async () => {
      mock.timers.tick(15);
      return { targetAmsNetId: 'targetAmsNetId', localAmsNetId: 'localAmsNetId', localAdsPort: 'localAdsPort' };
    });
    const disconnect = mock.method(south, 'disconnect', async () => undefined);
    const mockedResult = { pointId: 'pointId', timestamp: '2024-06-10T14:00:00.000Z', value: '1234' };
    mock.method(south, 'readAdsSymbol', async () => {
      mock.timers.tick(25);
      return [mockedResult];
    });

    // Note: no south.start()/south.connect() here — this.client must stay null so testItem()
    // exercises the "no live client" path and creates its own local client.
    const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

    // testItem() must never touch the connector's own connect()/disconnect()/this.client
    assert.strictEqual(disconnect.mock.calls.length, 0);
    assert.strictEqual(south['client'], null);
    assert.strictEqual(adsClient.disconnect.mock.calls.length, 1); // the local test client was closed instead
    assert.deepStrictEqual(result, {
      result: { type: 'record-list', content: [mockedResult] },
      connectionDuration: 15,
      queryDuration: 25
    });
  });

  it('should test item and throw an error', async () => {
    adsClient.connect.mock.mockImplementationOnce(() => {
      throw new Error('undefined');
    });

    await assert.rejects(
      south.testItem(configuration.items[0], testData.south.itemTestingSettings),
      new Error('Unable to connect. undefined')
    );
    // Failure must not have left the connector's own this.client set or touched
    assert.strictEqual(south['client'], null);
  });

  it('should not report a read error as a connection error when testing an item', async () => {
    adsClient.readValue.mock.mockImplementationOnce(async () => {
      throw new Error('read error');
    });

    await assert.rejects(south.testItem(configuration.items[0], testData.south.itemTestingSettings), new Error('read error'));
    assert.strictEqual(adsClient.disconnect.mock.calls.length, 1);
  });

  describe('with a connected client', () => {
    beforeEach(async () => {
      await south.connect();
    });

    it('should use readRawMulti when items are found in the PLC symbol table', async () => {
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1, 'gvl_test.testint2': symbol2 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00), rawSuccess(0x02, 0x00)]);
      adsClient.convertFromRaw.mock.mockImplementation(async () => 42);
      const parseValues = mock.method(south, 'parseValues', () => [{ pointId: 'p', timestamp: 'ts', value: '42' }]);

      await south.directQuery(configuration.items);

      // A single batched ADS request was made instead of one per item
      assert.strictEqual(adsClient.readRawMulti.mock.calls.length, 1);
      assert.deepStrictEqual(adsClient.readRawMulti.mock.calls[0].arguments[0], [
        { indexGroup: 0x4040, indexOffset: 0x0001, size: 2 },
        { indexGroup: 0x4040, indexOffset: 0x0002, size: 2 }
      ]);

      // convertFromRaw called once per successfully read item
      assert.strictEqual(adsClient.convertFromRaw.mock.calls.length, 2);
      assert.deepStrictEqual(adsClient.convertFromRaw.mock.calls[0].arguments[1], intDataType);

      // parseValues called with dataType fields from the cached AdsDataType
      assert.strictEqual(parseValues.mock.calls.length, 2);
      assert.deepStrictEqual(parseValues.mock.calls[0].arguments[1], 'INT');
      assert.deepStrictEqual(parseValues.mock.calls[0].arguments[4], []);
      assert.deepStrictEqual(parseValues.mock.calls[0].arguments[5], []);

      assert.strictEqual(addContent.mock.calls.length, 1);
    });

    it('should log an error and skip items where readRawMulti reports failure', async () => {
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1, 'gvl_test.testint2': symbol2 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [
        { success: false, value: undefined, errorCode: 0x700, errorStr: 'DEVICE_NOTFOUND' },
        rawSuccess(0x02, 0x00)
      ]);
      adsClient.convertFromRaw.mock.mockImplementation(async () => 2);
      mock.method(south, 'parseValues', () => [{ pointId: 'p2', timestamp: 'ts', value: '2' }]);

      await south.directQuery(configuration.items);

      assert.ok(
        logged(logger.error, message => message.includes(configuration.items[0].settings.address) && message.includes('DEVICE_NOTFOUND'), 1)
      );
      // Only one successful item contributed to content
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
        type: 'record-list',
        content: [{ pointId: 'p2', timestamp: 'ts', value: '2' }]
      });
    });

    it('should warn when a configured item address is not found in the PLC symbol table', async () => {
      mock.method(south, 'readAdsSymbol', async () => []);
      // getSymbols returns only one of the two configured items
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00)]);
      mock.method(south, 'parseValues', () => []);

      await south.directQuery(configuration.items);

      assert.ok(
        logged(logger.warn, message => message.includes(configuration.items[1].settings.address) && message.includes('not found on PLC'), 1)
      );
    });

    it('should resolve array-indexed addresses via per-item getSymbol when not in bulk table', async () => {
      mock.method(south, 'parseValues', () => []);
      // getSymbols() bulk table is empty — items must fall through to per-item getSymbol
      adsClient.getSymbol.mock.mockImplementation(async (address: string) => ({ ...symbol1, name: address }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00), rawSuccess(0x02, 0x00)]);

      await south.directQuery(configuration.items);

      // Both items were resolved via getSymbol (per-item path) and then read via readRawMulti
      assert.strictEqual(adsClient.getSymbol.mock.calls.length, 2);
      assert.strictEqual(adsClient.readRawMulti.mock.calls.length, 1);
    });

    it('should read uncached items concurrently when getSymbol fails', async () => {
      // All items fail to resolve (getSymbols is empty, getSymbol throws) → both go through concurrent readAdsSymbol fallback
      const readAdsSymbol = mock.method(south, 'readAdsSymbol', async () => []);

      await south.directQuery(configuration.items);

      // Both items were attempted (concurrent, not bailed on first failure)
      assert.strictEqual(readAdsSymbol.mock.calls.length, 2);
      assert.ok(
        logged(logger.warn, message => message.includes(configuration.items[0].settings.address) && message.includes('not found on PLC'), 1)
      );
    });

    it('should still send the values of the other items when the symbol of an item is unknown', async () => {
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1 }));
      adsClient.getSymbol.mock.mockImplementation(async () => {
        throw new Error('Symbol not found');
      });
      adsClient.readValue.mock.mockImplementation(async () => {
        throw new Error('Getting symbol failed');
      });
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00)]);
      adsClient.convertFromRaw.mock.mockImplementationOnce(async () => 1);

      await south.directQuery(configuration.items);

      const timestamp = testData.constants.dates.FAKE_NOW;
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
        type: 'record-list',
        content: [{ pointId: `PLC_TEST.${configuration.items[0].name}`, timestamp, value: '1' }]
      });
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [configuration.items[0]]);
      assert.ok(
        logged(logger.error, message => message.includes(configuration.items[1].name) && message.includes('Getting symbol failed'), 1)
      );
    });

    it('should send the same points as the item test for an enum and an array', async () => {
      const enumDataType = buildDataType('INT', testEnum);
      const arrayDataType = buildDataType('INT', arrayOf(2));
      const enumSymbol = { ...symbol1, type: 'E_TestEnum', attributes: [] };
      const arraySymbol = { ...symbol2, type: 'ARRAY [0..1] OF INT', attributes: [{ name: 'TcEncoding', value: 'UTF-8' }] };
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': enumSymbol, 'gvl_test.testint2': arraySymbol }));
      adsClient.getDataType.mock.mockImplementation(async (type: string) => (type === 'E_TestEnum' ? enumDataType : arrayDataType));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x64, 0x00), rawSuccess(0x01, 0x00, 0x02, 0x00)]);
      const read = (dataType: unknown) => (dataType === enumDataType ? { name: 'Running', value: 100 } : [1, 2]);
      adsClient.convertFromRaw.mock.mockImplementation(async (_data: unknown, dataType: unknown) => read(dataType));
      adsClient.readValue.mock.mockImplementationOnce(
        async () => ({ symbol: enumSymbol, dataType: enumDataType, value: read(enumDataType) }),
        0
      );
      adsClient.readValue.mock.mockImplementationOnce(
        async () => ({ symbol: arraySymbol, dataType: arrayDataType, value: read(arrayDataType) }),
        1
      );

      await south.directQuery(configuration.items);
      const tested = await Promise.all(configuration.items.map(item => south.testItem(item, testData.south.itemTestingSettings)));

      const expected = [
        timeValue('PLC_TEST.GVL_Test.TestINT1', 'Running'),
        timeValue('PLC_TEST.GVL_Test.TestINT2.0', '1'),
        timeValue('PLC_TEST.GVL_Test.TestINT2.1', '2')
      ];
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], { type: 'record-list', content: expected });
      assert.deepStrictEqual(
        tested.flatMap(({ result }) => (result.type === 'record-list' ? result.content : [])),
        expected
      );
      // The attributes of the symbol, which tell the encoding of a string, are given like readValue() does
      assert.deepStrictEqual(adsClient.convertFromRaw.mock.calls[1].arguments[2], arraySymbol.attributes);
    });

    it('should still send the values of the other items when a value cannot be converted', async () => {
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1, 'gvl_test.testint2': symbol2 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00), rawSuccess(0x02, 0x00)]);
      adsClient.convertFromRaw.mock.mockImplementationOnce(async () => {
        throw new Error('Converting raw value failed');
      }, 0);
      adsClient.convertFromRaw.mock.mockImplementationOnce(async () => 2, 1);

      await south.directQuery(configuration.items);

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
        type: 'record-list',
        content: [timeValue(`PLC_TEST.${configuration.items[1].name}`, '2')]
      });
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [configuration.items[1]]);
      assert.ok(
        logged(logger.error, message => message.includes(configuration.items[0].name) && message.includes('Converting raw value failed'), 1)
      );
    });

    it('should fail when no value can be converted', async () => {
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1, 'gvl_test.testint2': symbol2 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00), rawSuccess(0x02, 0x00)]);
      adsClient.convertFromRaw.mock.mockImplementation(async () => {
        throw new Error('Converting raw value failed');
      });

      await assert.rejects(south.directQuery(configuration.items), new Error('Converting raw value failed'));
      assert.strictEqual(addContent.mock.calls.length, 0);
    });

    it('should reconnect when the connection is lost while converting the values', async () => {
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1, 'gvl_test.testint2': symbol2 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00), rawSuccess(0x02, 0x00)]);
      adsClient.convertFromRaw.mock.mockImplementation(async () => {
        throw new Error('convertFromRaw(): Client is not connected. Use connect() to connect to the target first.');
      });

      await south.directQuery(configuration.items);

      assert.strictEqual(addContent.mock.calls.length, 0);
      assert.ok(logged(logger.error, message => message.includes('ADS client disconnected while reading 2 item(s). Reconnecting'), 1));
    });

    it('should not retrieve the symbol table again for an address it does not have, until the next connection', async () => {
      adsClient.getSymbols.mock.mockImplementation(async () => ({ 'gvl_test.testint1': symbol1 }));
      adsClient.readRawMulti.mock.mockImplementation(async () => [rawSuccess(0x01, 0x00)]);

      await south.directQuery(configuration.items);
      await south.directQuery(configuration.items);
      assert.strictEqual(adsClient.getSymbols.mock.calls.length, 1);
      // Still looked up on its own: the PLC may have it later
      assert.strictEqual(adsClient.getSymbol.mock.calls.length, 2 * (configuration.items.length - 1));

      await south.disconnect();
      await south.connect();
      await south.directQuery(configuration.items);
      assert.strictEqual(adsClient.getSymbols.mock.calls.length, 2);
    });

    it('should reconnect when the connection is lost while reading an item whose symbol is unknown', async () => {
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00)]);
      adsClient.readValue.mock.mockImplementation(async () => {
        throw new Error('readValue(): Client is not connected. Use connect() to connect to the target first.');
      });

      await south.directQuery(configuration.items);

      assert.strictEqual(addContent.mock.calls.length, 0);
      assert.ok(logged(logger.error, message => message.includes('ADS client disconnected while reading 2 item(s). Reconnecting'), 1));
    });

    it('should not prefix the references without a PLC name', async () => {
      south = new SouthADS(
        { ...configuration, settings: { ...configuration.settings, plcName: null } },
        mock.fn(async () => undefined),
        southCacheRepository,
        'cacheFolder'
      );
      await south.connect();
      addContent = mock.method(south, 'addContent', async () => undefined);
      adsClient.getSymbols.mock.mockImplementationOnce(async () => ({ 'gvl_test.testint1': symbol1 }));
      adsClient.readRawMulti.mock.mockImplementationOnce(async () => [rawSuccess(0x01, 0x00)]);
      adsClient.convertFromRaw.mock.mockImplementationOnce(async () => 1);
      adsClient.readValue.mock.mockImplementation(async () => ({ symbol: symbol2, value: 2, dataType: intDataType }));

      await south.directQuery(configuration.items);

      const content = addContent.mock.calls[0].arguments[0];
      assert.ok(content.type === 'record-list');
      assert.deepStrictEqual(
        content.content.map(record => record.pointId),
        configuration.items.slice(0, 2).map(item => item.name)
      );
    });

    it('should rebuild the symbol cache after a disconnect', async () => {
      mock.method(south, 'parseValues', () => []);
      adsClient.getSymbols.mock.mockImplementation(async () => ({ 'gvl_test.testint1': symbol1, 'gvl_test.testint2': symbol2 }));
      adsClient.readRawMulti.mock.mockImplementation(async () => [rawSuccess(0x01, 0x00), rawSuccess(0x02, 0x00)]);

      // First query — populates the symbol cache (getSymbols called once)
      await south.directQuery(configuration.items);
      assert.strictEqual(adsClient.getSymbols.mock.calls.length, 1);

      // Second query — cache hit, getSymbols is NOT called again
      await south.directQuery(configuration.items);
      assert.strictEqual(adsClient.getSymbols.mock.calls.length, 1);

      // Disconnect clears the cache (also sets this.client = null)
      mock.method(south, 'disconnectAdsClient', async () => undefined);
      await south.disconnect();

      // Reconnect so this.client is no longer null
      await south.connect();

      // Third query — cache was cleared, getSymbols is called again
      await south.directQuery(configuration.items);
      assert.strictEqual(adsClient.getSymbols.mock.calls.length, 2);
    });
  });

  describe('caching strategy filtering', () => {
    // Forces every item down the readAdsSymbol fallback path (buildSymbolCache no-op keeps the symbol
    // cache empty), which keeps these tests independent of the readRawMulti batching mechanics above.
    beforeEach(() => {
      skipSymbolCache();
    });

    // readAdsSymbol returns `values[item.name]` for each item
    const readValues = (values: Record<string, string>) => {
      mock.method(south, 'readAdsSymbol', async (item: SouthConnectorItemEntity<SouthADSItemSettings>) => [
        timeValue(item.name, values[item.name])
      ]);
    };

    it('should suppress a no-change value under cachingStrategy=onChange', async () => {
      readValues({ Var1: '42' });
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'onChange' });
      southCacheRepository.getItemsLastValues.mock.mockImplementation(() => lastValues(['id1', ['42'], '2021-01-01T00:00:00.000Z']));

      await south.directQuery([item]);

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0].content, []);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], []);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments[1], []);
    });

    it('should cache a threshold-exceeding change', async () => {
      readValues({ Var1: '42' });
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'threshold', thresholdType: 'absolute', threshold: 5 });
      southCacheRepository.getItemsLastValues.mock.mockImplementation(() => lastValues(['id1', ['30'], '2021-01-01T00:00:00.000Z']));

      await south.directQuery([item]);

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0].content, [timeValue('Var1', '42')]);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments[1], [
        { itemId: 'id1', value: ['42'], instant: testData.constants.dates.FAKE_NOW }
      ]);
    });

    it('should compute a percentage-of-span threshold correctly, caching the value above it and suppressing the one below it', async () => {
      // rangeLow=0, rangeHigh=100 -> span=100; threshold=10% -> 10 absolute units
      // Var1: diff from 20 = 22 > 10, Var2: diff from 20 = 5 < 10
      readValues({ Var1: '42', Var2: '25' });
      const thresholdSettings = {
        cachingStrategy: 'threshold',
        thresholdType: 'percentage',
        threshold: 10,
        rangeLow: 0,
        rangeHigh: 100
      } as const;
      const overItem = buildItem('id1', 'Var1', thresholdSettings);
      const underItem = buildItem('id2', 'Var2', thresholdSettings);
      southCacheRepository.getItemsLastValues.mock.mockImplementation(() =>
        lastValues(['id1', ['20'], '2021-01-01T00:00:00.000Z'], ['id2', ['20'], '2021-01-01T00:00:00.000Z'])
      );

      await south.directQuery([overItem, underItem]);

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0].content, [timeValue('Var1', '42')]);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [overItem]);
    });

    it('should cache when maxCachingInterval elapses even without a qualifying change', async () => {
      readValues({ Var1: '42' });
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'onChange', maxCachingInterval: 1000 });
      // previous cached value is identical (no onChange-qualifying diff), but well over an hour has
      // elapsed since trackedInstant
      southCacheRepository.getItemsLastValues.mock.mockImplementation(() => lastValues(['id1', ['42'], '2021-01-01T22:00:00.000Z']));

      await south.directQuery([item]);

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0].content, [timeValue('Var1', '42')]);
    });

    it('should always cache the very first read for an item regardless of strategy', async () => {
      readValues({ Var1: '42' });
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'onChange' });
      // getItemsLastValues default mock (set in beforeEach) returns an empty Map — no prior cached state

      await south.directQuery([item]);

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0].content, [timeValue('Var1', '42')]);
    });

    it('should call saveItemsLastValues with exactly the items actually cached in the cycle', async () => {
      // Var1 unchanged from previous -> suppressed, Var2 changed from previous -> cached
      readValues({ Var1: '42', Var2: '7' });
      const suppressedItem = buildItem('id1', 'Var1', { cachingStrategy: 'onChange' });
      const cachedItem = buildItem('id2', 'Var2', { cachingStrategy: 'onChange' });
      southCacheRepository.getItemsLastValues.mock.mockImplementation(() =>
        lastValues(['id1', ['42'], '2021-01-01T00:00:00.000Z'], ['id2', ['1'], '2021-01-01T00:00:00.000Z'])
      );

      await south.directQuery([suppressedItem, cachedItem]);

      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments, [
        'southId',
        [{ itemId: 'id2', value: ['7'], instant: testData.constants.dates.FAKE_NOW }]
      ]);
    });
  });
});

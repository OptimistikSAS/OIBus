import assert from 'node:assert/strict';
import type { ReadStream } from 'node:fs';
import net from 'node:net';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type ModbusTCPClient from 'jsmodbus/dist/modbus-tcp-client';

import type { NorthModbusSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';

import type { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type * as Utils from '../../service/utils';
import type * as UtilsModbus from '../../service/utils-modbus';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { buildNorthEntity, createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { OIBusModbusValue } from '../../transformers/connector-types.model';
import type NorthModbusClass from './north-modbus';

const nodeRequire = require;

// The stream is only handed to the (mocked) streamToString
const readStream = {} as ReadStream;
const metadata: CacheMetadata = {
  contentFile: 'file.json',
  contentSize: 100,
  numberOfElement: 1,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'modbus'
};

describe('NorthModbus', () => {
  let NorthModbus: typeof NorthModbusClass;
  let north: NorthModbusClass;
  let cacheService: Mocked<CacheService>;
  let configuration: NorthConnectorEntity<NorthModbusSettings>;
  let logger: PinoLogger;
  let connectSocket: Mock<typeof UtilsModbus.connectSocket>;
  let streamToString: Mock<typeof Utils.streamToString>;

  const utilsExports: typeof Utils = { ...nodeRequire('../../service/utils') };
  const utilsModbusExports: typeof UtilsModbus = { ...nodeRequire('../../service/utils-modbus') };
  const realConnectSocket = utilsModbusExports.connectSocket;

  before(() => {
    // The real net.Socket is created but never connected: connectSocket is mocked
    mockModule(nodeRequire, 'jsmodbus', { client: { TCP: class {} } });
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/utils-modbus', utilsModbusExports);
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    NorthModbus = reloadModule<{ default: typeof NorthModbusClass }>(nodeRequire, './north-modbus').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    connectSocket = mock.fn(async () => undefined);
    streamToString = mock.fn(async () => '[]');
    Object.assign(utilsModbusExports, { connectSocket });
    // delay: super.connect() waits for runMinDelay before checking the cache, and setTimeout is mocked
    Object.assign(utilsExports, { streamToString, delay: async () => undefined });
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    configuration = buildNorthEntity<NorthModbusSettings>('modbus', {
      port: 502,
      host: '127.0.0.1',
      slaveId: 1,
      addressOffset: 'modbus',
      endianness: 'big-endian',
      swapBytesInWords: false,
      swapWordsInDWords: false,
      retryInterval: 10000,
      connectTimeout: 30000
    });
    cacheService = createCacheServiceMock();
    north = new NorthModbus(configuration, cacheService);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  /** Makes handleContent read these values and write them with a mocked modbus client */
  const prepareContent = (values: Array<OIBusModbusValue>) => {
    streamToString.mock.mockImplementation(async () => JSON.stringify(values));
    const modbusClient = createMock<ModbusTCPClient>();
    north['modbusClient'] = modbusClient;
    return modbusClient;
  };

  it('should retrieve supported types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['modbus']);
  });

  it('should properly connect', async () => {
    const disconnectMock = mock.method(north, 'disconnect', async () => undefined);
    north['reconnectTimeout'] = setTimeout(() => null);

    await north.connect();

    assert.strictEqual(connectSocket.mock.calls.length, 1);
    assert.deepStrictEqual(connectSocket.mock.calls[0].arguments[1], configuration.settings);
    assert.ok(
      logger.debug.mock.calls.some(
        c => c.arguments[0] === `Connecting Modbus socket into ${configuration.settings.host}:${configuration.settings.port}`
      )
    );
    assert.ok(
      logger.info.mock.calls.some(
        c => c.arguments[0] === `Modbus socket connected to ${configuration.settings.host}:${configuration.settings.port}`
      )
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should properly reconnect on connect error', async () => {
    connectSocket.mock.mockImplementationOnce(async () => {
      throw new Error('connect error');
    });

    await north.connect();

    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Modbus socket error: connect error'));
    assert.strictEqual(north['socket'], null);
    mock.timers.tick(configuration.settings.retryInterval);
    await flushPromises();
    assert.strictEqual(connectSocket.mock.calls.length, 2);
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  it('should properly disconnect', async () => {
    // 1. Disconnect without active components
    await north.disconnect();

    // 2. Disconnect with active socket and timeout
    north['reconnectTimeout'] = setTimeout(() => null);
    const mockedSocket = createMock<net.Socket>();
    north['socket'] = mockedSocket;

    await north.disconnect();

    assert.strictEqual(mockedSocket.destroy.mock.calls.length, 1);
    assert.strictEqual(north['modbusClient'], null);
  });

  it('should throw error if connector is in reconnecting state', async () => {
    north['reconnectTimeout'] = setTimeout(() => null);

    await assert.rejects(north.handleContent(readStream, metadata), /Connector is reconnecting\.\.\./);
  });

  describe('single connection', () => {
    let sockets: Array<net.Socket>;

    beforeEach(() => {
      sockets = [];
      // The real connectSocket, on sockets connected once the test emits 'connect'
      Object.assign(utilsModbusExports, { connectSocket: realConnectSocket });
      mock.method(net.Socket.prototype, 'connect', function (this: net.Socket) {
        sockets.push(this);
        return this;
      });
      streamToString.mock.mockImplementation(async () =>
        JSON.stringify([{ address: '0x001', value: 123, modbusType: 'register' }] satisfies Array<OIBusModbusValue>)
      );
    });

    afterEach(() => {
      sockets.forEach(socket => socket.destroy());
    });

    it('should retry a content received while connecting, without closing the connection in progress', async () => {
      let connected = false;
      // As the modbus client does
      const modbusFunction = mock.method(north, 'modbusFunction', async () => {
        if (!connected) {
          throw { err: 'Offline', message: 'no connection to modbus server' };
        }
      });
      const connection = north.connect();

      await assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
        assert.strictEqual(error.forceRetry, true);
        return true;
      });
      assert.strictEqual(sockets[0].destroyed, false);
      assert.strictEqual(north['reconnectTimeout'], null);

      connected = true;
      sockets[0].emit('connect');
      await connection;
      await north.handleContent(readStream, metadata);
      mock.timers.tick(configuration.settings.connectTimeout);
      await flushPromises();

      assert.strictEqual(sockets.length, 1);
      assert.strictEqual(sockets[0].destroyed, false);
      assert.strictEqual(modbusFunction.mock.calls.length, 1);
    });

    it('should end the connection in progress when stopped, without reconnecting', async () => {
      const connection = north.connect();

      await north.stop();
      // Not left pending until the connection timeout
      await connection;
      mock.timers.tick(configuration.settings.connectTimeout);
      await flushPromises();
      mock.timers.tick(configuration.settings.retryInterval);
      await flushPromises();

      assert.strictEqual(sockets.length, 1);
      assert.strictEqual(sockets[0].destroyed, true);
      assert.strictEqual(north['reconnectTimeout'], null);
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    it('should close the previous socket before opening another one', async () => {
      const firstConnection = north.connect();
      sockets[0].emit('connect');
      await firstConnection;

      const secondConnection = north.connect();
      assert.strictEqual(sockets[0].destroyed, true);
      sockets[1].emit('connect');
      await secondConnection;

      assert.strictEqual(sockets[1].destroyed, false);
      assert.strictEqual(north['socket'], sockets[1]);
    });
  });

  it('should properly handle modbus content', async () => {
    const values: Array<OIBusModbusValue> = [
      { address: '0x001', value: 123, modbusType: 'register' },
      { address: '0x002', value: true, modbusType: 'coil' }
    ];
    const modbusClient = prepareContent(values);
    const modbusFnMock = mock.method(north, 'modbusFunction', async () => undefined);

    await north.handleContent(readStream, metadata);

    assert.strictEqual(streamToString.mock.calls.length, 1);
    assert.deepStrictEqual(streamToString.mock.calls[0].arguments, [readStream]);
    assert.strictEqual(modbusFnMock.mock.calls.length, 2);
    assert.deepStrictEqual(modbusFnMock.mock.calls[0].arguments, [modbusClient, values[0]]);
    assert.deepStrictEqual(modbusFnMock.mock.calls[1].arguments, [modbusClient, values[1]]);
  });

  it('should handle errors during processing and trigger reconnect', async () => {
    prepareContent([{ address: '0x001', value: 123, modbusType: 'register' }]);
    mock.method(north, 'modbusFunction', async () => {
      throw new Error('write error');
    });

    await assert.rejects(north.handleContent(readStream, metadata), /write error/);

    assert.strictEqual(north['modbusClient'], null);
    assert.notStrictEqual(north['reconnectTimeout'], null);
  });

  it('should keep the cache running when the connection is lost and reconnected', async () => {
    const cacheSizeListener = mock.fn();
    const cacheContentSizeListener = mock.fn();
    north.metricsEvent.on('cache-size', cacheSizeListener);
    north.metricsEvent.on('cache-content-size', cacheContentSizeListener);
    await north.start();
    prepareContent([{ address: '0x001', value: 123, modbusType: 'register' }]);
    mock.method(north, 'modbusFunction', async () => {
      throw new Error('write error');
    });

    await assert.rejects(north.handleContent(readStream, metadata), /write error/);
    mock.timers.tick(configuration.settings.retryInterval);
    await flushPromises();

    assert.strictEqual(connectSocket.mock.calls.length, 2);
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

  it('should not trigger reconnect when disabled', async () => {
    north.connectorConfiguration.enabled = false;
    await north['triggerReconnect']();
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  it('should handle wrapped OIBus errors', async () => {
    prepareContent([{ address: '0x001', value: 123, modbusType: 'register' }]);
    mock.method(north, 'modbusFunction', async () => {
      throw { err: 'OIBusError', message: 'Something went wrong' };
    });

    await assert.rejects(north.handleContent(readStream, metadata), /OIBusError - Something went wrong/);
  });

  it('modbusFunction should write coil', async () => {
    const modbusClient = createMock<ModbusTCPClient>();

    await north.modbusFunction(modbusClient, { address: '0x002', value: true, modbusType: 'coil' });

    assert.strictEqual(modbusClient.writeSingleCoil.mock.calls.length, 1);
    assert.deepStrictEqual(modbusClient.writeSingleCoil.mock.calls[0].arguments, [2, true]);
    assert.strictEqual(modbusClient.writeSingleRegister.mock.calls.length, 0);
  });

  it('modbusFunction should write register', async () => {
    const modbusClient = createMock<ModbusTCPClient>();
    north.connectorConfiguration.settings.addressOffset = 'jbus';

    await north.modbusFunction(modbusClient, { address: '1', value: 123, modbusType: 'register' });

    // JBus offset means -1, so address 1 becomes 0
    assert.strictEqual(modbusClient.writeSingleRegister.mock.calls.length, 1);
    assert.deepStrictEqual(modbusClient.writeSingleRegister.mock.calls[0].arguments, [0, 123]);
    assert.strictEqual(modbusClient.writeSingleCoil.mock.calls.length, 0);
  });

  it('modbusFunction should write the bytes of a register in the order of the settings', async () => {
    const cases: Array<{ endianness: 'big-endian' | 'little-endian'; swapBytesInWords: boolean; expected: number }> = [
      { endianness: 'big-endian', swapBytesInWords: false, expected: 0x1234 },
      { endianness: 'little-endian', swapBytesInWords: false, expected: 0x3412 },
      { endianness: 'big-endian', swapBytesInWords: true, expected: 0x3412 },
      { endianness: 'little-endian', swapBytesInWords: true, expected: 0x1234 }
    ];
    for (const { endianness, swapBytesInWords, expected } of cases) {
      const modbusClient = createMock<ModbusTCPClient>();
      Object.assign(north.connectorConfiguration.settings, { endianness, swapBytesInWords });

      await north.modbusFunction(modbusClient, { address: '1', value: 0x1234, modbusType: 'register' });

      assert.deepStrictEqual(modbusClient.writeSingleRegister.mock.calls[0].arguments, [1, expected]);
      // The South connector reads back the value written with the same settings
      const written = Buffer.alloc(2);
      written.writeUInt16BE(expected);
      assert.strictEqual(
        utilsModbusExports.getValueFromBuffer(written, 1, 'uint16', false, swapBytesInWords, endianness, undefined),
        String(0x1234)
      );
    }
  });

  it('should keep the connection and count the attempt when the device refuses a value', async () => {
    const modbusClient = prepareContent([{ address: '0x001', value: 123, modbusType: 'register' }]);
    mock.method(north, 'modbusFunction', async () => {
      throw { err: 'ModbusException', message: 'ModbusException: ILLEGAL DATA ADDRESS (Code 2)', response: { body: { code: 2 } } };
    });

    await assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
      assert.strictEqual(error.message, 'ModbusException - ModbusException: ILLEGAL DATA ADDRESS (Code 2)');
      assert.strictEqual(error.forceRetry, false);
      return true;
    });

    assert.strictEqual(north['modbusClient'], modbusClient);
    assert.strictEqual(north['reconnectTimeout'], null);
  });

  it('should retry without counting the attempts when the device cannot handle the write yet', async () => {
    // Acknowledge, device busy, gateway path unavailable, gateway target device failed to respond
    for (const code of [5, 6, 10, 11]) {
      const modbusClient = prepareContent([{ address: '0x001', value: 123, modbusType: 'register' }]);
      mock.method(north, 'modbusFunction', async () => {
        throw { err: 'ModbusException', message: `ModbusException: later (Code ${code})`, response: { body: { code } } };
      });

      await assert.rejects(north.handleContent(readStream, metadata), (error: OIBusError) => {
        assert.strictEqual(error.message, `ModbusException - ModbusException: later (Code ${code})`);
        assert.strictEqual(error.forceRetry, true);
        return true;
      });

      assert.strictEqual(north['modbusClient'], modbusClient);
      assert.strictEqual(north['reconnectTimeout'], null);
    }
  });

  it('modbusFunction should throw error if bad modbus type', async () => {
    const value = { address: '0x001', value: 123, modbusType: 'bad' } as unknown as OIBusModbusValue;

    await assert.rejects(north.modbusFunction(createMock<ModbusTCPClient>(), value), /Wrong Modbus type "bad" for address 1/);
  });

  it('should properly test connection', async () => {
    let destroy: Mock<net.Socket['destroy']> | undefined;
    connectSocket.mock.mockImplementationOnce(async socket => {
      // What a connected socket exposes
      Object.defineProperties(socket, { remoteAddress: { value: '127.0.0.1' }, remotePort: { value: 502 } });
      destroy = mock.method(socket, 'destroy');
    });

    const result = await north.testConnection();

    assert.deepStrictEqual(result, { items: [{ key: 'RemoteAddress', value: '127.0.0.1:502' }] });
    assert.strictEqual(connectSocket.mock.calls.length, 1);
    assert.strictEqual(connectSocket.mock.calls[0].arguments[1], configuration.settings);
    // The test socket is always closed
    assert.strictEqual(destroy!.mock.calls.length, 1);
  });

  it('should properly manage error on test connection failure', async () => {
    // ENOTFOUND
    connectSocket.mock.mockImplementationOnce(async () => {
      throw { code: 'ENOTFOUND', message: 'Host not found' };
    });
    await assert.rejects(north.testConnection(), /Please check host and port: Host not found/);

    // ECONNREFUSED
    connectSocket.mock.mockImplementationOnce(async () => {
      throw { code: 'ECONNREFUSED', message: 'Connection refused' };
    });
    await assert.rejects(north.testConnection(), /Please check host and port: Connection refused/);

    // Default Error
    connectSocket.mock.mockImplementationOnce(async () => {
      throw { code: 'OTHER', message: 'Unknown error' };
    });
    await assert.rejects(north.testConnection(), /Unable to connect to socket: Unknown error/);
  });
});

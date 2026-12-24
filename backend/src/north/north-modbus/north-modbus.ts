import net from 'node:net';
import type { Readable } from 'node:stream';

import { client } from 'jsmodbus';
import type ModbusTCPClient from 'jsmodbus/dist/modbus-tcp-client';

import type { NorthModbusSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import { streamToString } from '../../service/utils';
import { connectSocket, isModbusExceptionRejection, toRegisterValue } from '../../service/utils-modbus';
import type { OIBusModbusValue } from '../../transformers/connector-types.model';
import NorthConnector from '../north-connector';

/**
 * The exceptions of a device which may accept the same write later: acknowledge (still processing a long command), device
 * busy, gateway path unavailable and gateway target device failed to respond (a device behind a gateway cannot be reached)
 */
const TEMPORARY_EXCEPTION_CODES = [0x05, 0x06, 0x0a, 0x0b];

/**
 * Class NorthModbus - Write values in a Modbus server
 */
export default class NorthModbus extends NorthConnector<NorthModbusSettings> {
  private socket: net.Socket | null = null;
  // Set once the socket is connected
  private modbusClient: ModbusTCPClient | null = null;
  // Aborted when the connection ends, established or not: whatever comes from this connection afterwards is ignored
  private connection = new AbortController();
  private reconnectTimeout: NodeJS.Timeout | null = null;

  constructor(configuration: NorthConnectorEntity<NorthModbusSettings>, cacheService: CacheService) {
    super(configuration, cacheService);
  }

  supportedTypes(): Array<string> {
    return ['modbus'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    const socket = new net.Socket();
    try {
      await connectSocket(socket, this.connector.settings);
      return {
        items: [{ key: 'RemoteAddress', value: `${socket.remoteAddress}:${socket.remotePort}` }]
      };
    } catch (error: unknown) {
      switch ((error as { code: string; message: string }).code) {
        case 'ENOTFOUND':
        case 'ECONNREFUSED':
          throw new Error(`Please check host and port: ${(error as Error).message}`);
        default:
          throw new Error(`Unable to connect to socket: ${(error as Error).message}`);
      }
    } finally {
      socket.destroy();
    }
  }

  override async connect(): Promise<void> {
    this.closeConnection();
    this.connection = new AbortController();
    const { signal } = this.connection;
    try {
      this.logger.debug(`Connecting Modbus socket into ${this.connector.settings.host}:${this.connector.settings.port}`);
      const socket = new net.Socket();
      this.socket = socket;
      // Created before the connection, whose events it needs
      const modbusClient = new client.TCP(socket, this.connector.settings.slaveId);
      await connectSocket(socket, this.connector.settings);
      if (signal.aborted) {
        return;
      }
      this.modbusClient = modbusClient;
      this.logger.info(`Modbus socket connected to ${this.connector.settings.host}:${this.connector.settings.port}`);
      await super.connect();
    } catch (error: unknown) {
      // Disconnected while connecting: this connection did not fail, and must not start another one
      if (signal.aborted) {
        return;
      }
      this.logger.error(`Modbus socket error: ${(error as Error).message}`);
      await this.triggerReconnect();
    }
  }

  /**
   * End the current connection, established or not, and cancel the next one. Synchronous, so that a stop and a reconnection
   * never interleave.
   */
  private closeConnection(): void {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.connection.abort();
    if (this.socket) {
      if (this.modbusClient) {
        this.socket.removeAllListeners();
        this.socket.destroy();
      } else {
        // Still connecting: the error settles connectSocket, which would otherwise wait for its timeout. It is thrown when
        // nothing listens to it, as when the connection could not even start
        this.socket.on('error', () => undefined);
        this.socket.destroy(new Error('Connection closed'));
      }
      this.socket = null;
    }
    this.modbusClient = null;
  }

  async disconnect(): Promise<void> {
    this.closeConnection();
    await super.disconnect();
  }

  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    if (this.reconnectTimeout) {
      throw new OIBusError('Connector is reconnecting...', true);
    }
    const modbusClient = this.modbusClient;
    const { signal } = this.connection;
    if (!modbusClient) {
      // The connection in progress is about to succeed, or to schedule the next one: starting another one would break it
      throw new OIBusError('Modbus client not connected yet. The connector cannot write values', true);
    }
    const values = JSON.parse(await streamToString(contentStream)) as Array<OIBusModbusValue>;
    try {
      for (const value of values) {
        await this.modbusFunction(modbusClient, value);
      }
    } catch (error: unknown) {
      // The device (or its gateway) answered: the connection is fine. A refused value would most often be refused again, so its
      // attempts are counted, for it not to hold back the next contents forever, unless the device only cannot write it yet
      if (isModbusExceptionRejection(error)) {
        throw new OIBusError(`${error.err} - ${error.message}`, TEMPORARY_EXCEPTION_CODES.includes(error.response?.body?.code ?? 0));
      }
      // Otherwise the connection has already ended: the connector is stopping, or the reconnection is scheduled
      if (!signal.aborted) {
        await this.triggerReconnect();
      }
      if (typeof error === 'object' && error !== null && 'err' in error && 'message' in error) {
        throw new OIBusError(`${error.err} - ${error.message}`, true);
      }
      throw error;
    }
  }

  private async triggerReconnect(): Promise<void> {
    this.closeConnection();
    if (this.connector.enabled) {
      this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
    }
    await super.disconnect();
  }

  async modbusFunction(modbusClient: ModbusTCPClient, modbusValue: OIBusModbusValue): Promise<void> {
    const offset = this.connector.settings.addressOffset === 'modbus' ? 0 : -1;
    const address =
      (modbusValue.address.match(/^0x[0-9a-f]+$/i) ? parseInt(modbusValue.address, 16) : parseInt(modbusValue.address, 10)) + offset;

    switch (modbusValue.modbusType) {
      case 'coil':
        await modbusClient.writeSingleCoil(address, modbusValue.value as boolean);
        break;

      case 'register':
        await modbusClient.writeSingleRegister(
          address,
          toRegisterValue(modbusValue.value as number, this.connector.settings.swapBytesInWords, this.connector.settings.endianness)
        );
        break;

      default:
        throw new Error(`Wrong Modbus type "${modbusValue.modbusType}" for address ${address}`);
    }
  }
}

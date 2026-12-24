import type net from 'node:net';

import type ModbusTCPClient from 'jsmodbus/dist/modbus-tcp-client';

import type { NorthModbusSettings } from '../../shared/model/connector/north-settings.model';
import type {
  SouthModbusItemSettingsDataDataType,
  SouthModbusSettings,
  SouthModbusSettingsEndianness
} from '../../shared/model/connector/south-settings.model';

/**
 * Shape of the rejection jsmodbus produces when the device answers with a Modbus exception response
 * (illegal data address, illegal function, device busy…). It is a plain object, not an Error instance.
 */
export interface ModbusExceptionRejection {
  err: 'ModbusException';
  message?: string;
  response?: { body?: { code?: number; message?: string } };
}

export const isModbusExceptionRejection = (error: unknown): error is ModbusExceptionRejection =>
  typeof error === 'object' && error !== null && (error as { err?: unknown }).err === 'ModbusException';

export const parseAddress = (address: string): number => (/^0x[0-9a-f]+$/i.test(address) ? parseInt(address, 16) : parseInt(address, 10));

export const readCoil = async (client: ModbusTCPClient, address: number): Promise<string> => {
  const { response } = await client.readCoils(address, 1);
  return response.body.valuesAsArray[0].toString();
};

export const readDiscreteInputRegister = async (client: ModbusTCPClient, address: number): Promise<string> => {
  const { response } = await client.readDiscreteInputs(address, 1);
  return response.body.valuesAsArray[0].toString();
};

export const readInputRegister = async (
  client: ModbusTCPClient,
  address: number,
  swapWordsInDWords: boolean,
  swapBytesInWords: boolean,
  endianness: SouthModbusSettingsEndianness,
  multiplier: number,
  dataType: SouthModbusItemSettingsDataDataType,
  bitIndex: number | undefined
): Promise<string> => {
  const numberOfWords = getNumberOfWords(dataType);
  const { response } = await client.readInputRegisters(address, numberOfWords);
  return getValueFromBuffer(response.body.valuesAsBuffer, multiplier, dataType, swapWordsInDWords, swapBytesInWords, endianness, bitIndex);
};

export const readHoldingRegister = async (
  client: ModbusTCPClient,
  address: number,
  swapWordsInDWords: boolean,
  swapBytesInWords: boolean,
  endianness: SouthModbusSettingsEndianness,
  multiplier: number,
  dataType: SouthModbusItemSettingsDataDataType,
  bitIndex: number | undefined
): Promise<string> => {
  const numberOfWords = getNumberOfWords(dataType);
  const { response } = await client.readHoldingRegisters(address, numberOfWords);
  return getValueFromBuffer(response.body.valuesAsBuffer, multiplier, dataType, swapWordsInDWords, swapBytesInWords, endianness, bitIndex);
};

/**
 * Retrieve a value from buffer with appropriate conversion according to the modbus settings
 */
export const getValueFromBuffer = (
  buffer: Buffer,
  multiplier: number,
  dataType: SouthModbusItemSettingsDataDataType,
  swapWordsInDWords: boolean,
  swapBytesInWords: boolean,
  endianness: SouthModbusSettingsEndianness,
  bitIndex: number | undefined
): string => {
  if (!['bit', 'int16', 'uint16'].includes(dataType)) {
    buffer.swap32().swap16();
    if (swapWordsInDWords) {
      buffer.swap16().swap32();
    }
    if (swapBytesInWords) {
      buffer.swap16();
    }

    const bufferValue = readBuffer(buffer, dataType, endianness, 0);
    // A number only holds the integers up to 2^53 exactly: keep every digit of a 64-bit one
    if ((dataType === 'big-uint64' || dataType === 'big-int64') && Number.isSafeInteger(multiplier)) {
      return (BigInt(bufferValue) * BigInt(multiplier)).toString();
    }
    return (parseFloat(bufferValue) * multiplier).toString();
  }

  if (swapBytesInWords) {
    buffer.swap16();
  }

  const bufferValue = readBuffer(buffer, dataType, endianness, bitIndex || 0);
  return (parseFloat(bufferValue) * multiplier).toString();
};

/**
 * The number to write in a register for its bytes to be in the order of these settings: the value getValueFromBuffer reads
 * back with the same ones. A number a register cannot hold is left as is, for the client to refuse it.
 */
export const toRegisterValue = (value: number, swapBytesInWords: boolean, endianness: SouthModbusSettingsEndianness): number => {
  const swapBytes = (endianness === 'little-endian') !== swapBytesInWords;
  if (!swapBytes || !Number.isInteger(value) || value < 0 || value > 0xffff) {
    return value;
  }
  return ((value & 0xff) << 8) | (value >> 8);
};

/**
 * Retrieve the right buffer function name according to the data type
 */
export const readBuffer = (
  buffer: Buffer,
  dataType: SouthModbusItemSettingsDataDataType,
  endianness: SouthModbusSettingsEndianness,
  bitIndex: number
): string => {
  const methodSuffix = endianness === 'little-endian' ? 'LE' : 'BE';
  switch (dataType) {
    case 'uint16':
      return buffer[`readUInt16${methodSuffix}`]().toString();
    case 'int16':
      return buffer[`readInt16${methodSuffix}`]().toString();
    case 'uint32':
      return buffer[`readUInt32${methodSuffix}`]().toString();
    case 'int32':
      return buffer[`readInt32${methodSuffix}`]().toString();
    case 'big-uint64':
      return buffer[`readBigUInt64${methodSuffix}`]().toString();
    case 'big-int64':
      return buffer[`readBigInt64${methodSuffix}`]().toString();
    case 'float':
      return buffer[`readFloat${methodSuffix}`]().toString();
    case 'double':
      return buffer[`readDouble${methodSuffix}`]().toString();
    case 'bit':
      return `${(buffer[`readUInt16${methodSuffix}`]() >> bitIndex) & 1}`;
  }
};

/**
 * Retrieve the number of Words in Modbus associated to each data type
 */
export const getNumberOfWords = (dataType: string): number => {
  if (['uint32', 'int32', 'float'].includes(dataType)) {
    return 2;
  }
  if (['big-uint64', 'big-int64', 'double'].includes(dataType)) {
    return 4;
  }
  return 1;
};

export const connectSocket = (socket: net.Socket, connectionSettings: SouthModbusSettings | NorthModbusSettings): Promise<void> => {
  return new Promise<void>((resolve, reject) => {
    // Set up a timeout to reject if connection takes too long
    const timeout = setTimeout(() => {
      clearTimeout(timeout);
      socket.removeAllListeners();
      socket.destroy();
      reject(new Error(`Modbus connection timeout after ${connectionSettings.connectTimeout} ms`));
    }, connectionSettings.connectTimeout);

    socket.once('error', (error: Error) => {
      clearTimeout(timeout);
      socket.removeAllListeners();
      socket.destroy();
      reject(error);
    });

    socket.once('connect', () => {
      clearTimeout(timeout);
      resolve();
    });

    socket.connect({
      host: connectionSettings.host,
      port: connectionSettings.port
    });
  });
};

import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { it } from 'node:test';

import { client as modbus } from 'jsmodbus';

import type { SouthModbusItemSettings } from '../shared/model/connector/south-settings.model';

import OIBusClient, { southItem } from './harness/oibus-client';
import { MODBUS } from './harness/servers';

const register = (address: string, dataType: NonNullable<SouthModbusItemSettings['data']>['dataType'], multiplierCoefficient = 1) =>
  southItem<SouthModbusItemSettings>(`${dataType} ${address}`, {
    address,
    modbusType: 'holding-register',
    data: { dataType, multiplierCoefficient }
  });

interface ModbusRecord {
  pointId: string;
  value: string | number;
}

it('should send the values of Modbus registers and coils, and their changes', async t => {
  const socket = net.connect(MODBUS.port, MODBUS.host);
  t.after(() => socket.destroy());
  // Before the connection: the client learns from its event that it is online
  const server = new modbus.TCP(socket, 1);
  await once(socket, 'connect');
  // The connector uses the same addresses, with its "modbus" offset
  await server.writeMultipleRegisters(1, [1234, 0xffd6]);
  await server.writeSingleCoil(1, true);

  const oibus = new OIBusClient(t);
  const south = await oibus.createSouth('Modbus', {
    type: 'modbus',
    settings: {
      host: MODBUS.host,
      port: MODBUS.port,
      connectTimeout: 5000,
      networkTimeout: 5000,
      retryInterval: 1000,
      slaveId: 1,
      addressOffset: 'modbus',
      endianness: 'big-endian',
      swapBytesInWords: false,
      swapWordsInDWords: false,
      batchQuery: true,
      groupingGap: 10
    },
    items: [
      register('1', 'uint16', 0.5),
      register('2', 'int16'),
      southItem<SouthModbusItemSettings>('coil 1', { address: '1', modbusType: 'coil', data: null })
    ]
  });
  const output = await oibus.writeToFiles(south, 'record-list');
  await oibus.startSouth(south);

  const waitForValues = (expected: Record<string, number>) =>
    output.waitForRecords<ModbusRecord>(`the values ${JSON.stringify(expected)}`, records =>
      Object.entries(expected).every(([pointId, value]) =>
        records.some(record => record.pointId === pointId && Number(record.value) === value)
      )
    );
  await waitForValues({ 'uint16 1': 617, 'int16 2': -42, 'coil 1': 1 });

  await server.writeMultipleRegisters(1, [65535, 0x8000]);
  await server.writeSingleCoil(1, false);
  const records = await waitForValues({ 'uint16 1': 32767.5, 'int16 2': -32768, 'coil 1': 0 });

  // Nothing but what the registers held: a value decoded wrongly once shows here
  const valuesOf = (pointId: string) => [
    ...new Set(records.filter(record => record.pointId === pointId).map(({ value }) => Number(value)))
  ];
  assert.deepStrictEqual(valuesOf('uint16 1'), [617, 32767.5]);
  assert.deepStrictEqual(valuesOf('int16 2'), [-42, -32768]);
  assert.deepStrictEqual(valuesOf('coil 1'), [1, 0]);
});

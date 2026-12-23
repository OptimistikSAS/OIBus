import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { FieldOperation } from '../../shared/model/connector/field-process.model';

import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import type { OIBusInfluxDBPoint } from './connector-types.model';
import type { InfluxDBOutputSettings } from './influxdb-output';
import { toInfluxDBOutput } from './influxdb-output';
import type { Row } from './record-list/point-record';

const TIME = '2023-01-01T00:00:00.000Z';

const column = (
  name: string,
  type: InfluxDBOutputSettings['columns'][number]['type'],
  field: string,
  fieldProcess: Array<FieldOperation> = []
): InfluxDBOutputSettings['columns'][number] => ({ name, type, field, fieldProcess });

describe('InfluxDB output', () => {
  let logger: PinoLogger;

  beforeEach(() => {
    logger = new PinoLogger();
  });

  const transform = (rows: Array<Row>, options: Partial<InfluxDBOutputSettings>) => {
    const { output, metadata } = toInfluxDBOutput(
      rows,
      {
        measurementSource: 'fixed',
        measurement: 'measures',
        timestampField: 'timestamp',
        timestampProcess: [],
        columns: [column('value', 'number', 'value')],
        ...options
      },
      logger
    );
    return { points: JSON.parse(output.toString()) as Array<OIBusInfluxDBPoint>, metadata };
  };

  it('should write a point per row, with its tags and its fields', () => {
    const { points, metadata } = transform(
      [
        { pointId: 'p1', timestamp: TIME, value: '1', quality: 192 },
        { pointId: 'p2', timestamp: new Date(TIME), value: false, quality: null }
      ],
      { columns: [column('reference', 'tag', 'pointId'), column('quality', 'tag', 'quality'), column('value', 'boolean', 'value')] }
    );
    assert.deepStrictEqual(points, [
      { measurement: 'measures', tags: { reference: 'p1', quality: '192' }, fields: { value: true }, timestamp: TIME },
      { measurement: 'measures', tags: { reference: 'p2' }, fields: { value: false }, timestamp: TIME }
    ]);
    assert.match(metadata.contentFile, /^.{10}\.json$/);
    assert.strictEqual(metadata.contentType, 'influxdb');
    assert.strictEqual(metadata.numberOfElement, 2);
    assert.strictEqual(logger.warn.mock.callCount(), 0);
  });

  it('should read the measurement from a field, and process the measurement, the timestamp and the values', () => {
    const { points } = transform([{ pointId: 'temp', at: 1672531200, value: '12' }], {
      measurementSource: 'field',
      measurement: undefined,
      measurementField: 'pointId',
      measurementProcess: [{ type: 'uppercase' }],
      timestampField: 'at',
      timestampProcess: [{ type: 'datetime', inputType: 'unix-epoch', outputType: 'iso-string' }],
      columns: [column('value', 'number', 'value', [{ type: 'convert', to: 'number' }])]
    });
    assert.deepStrictEqual(points, [{ measurement: 'TEMP', tags: {}, fields: { value: 12 }, timestamp: TIME }]);
  });

  it('should write a date as an ISO string and an object as JSON', () => {
    const { points } = transform([{ timestamp: TIME, date: new Date(TIME), object: '{"a":1}' }], {
      columns: [column('date', 'text', 'date'), column('object', 'text', 'object', [{ type: 'convert', to: 'json' }])]
    });
    assert.deepStrictEqual(points[0].fields, { date: TIME, object: '{"a":1}' });
  });

  it('should convert the values to the type of their field, and leave out those which are not of this type', () => {
    const convert = (type: 'number' | 'text' | 'boolean', value: Row[string]) =>
      transform([{ timestamp: TIME, value, other: 1 }], { columns: [column('value', type, 'value'), column('other', 'number', 'other')] })
        .points[0].fields.value;
    // OPC UA and Modbus give their numbers as text
    for (const [value, expected] of [
      ['23.5', 23.5],
      [' -1e-7 ', -1e-7],
      [48, 48],
      ['0', 0],
      [true, 1]
    ] as const) {
      assert.strictEqual(convert('number', value), expected);
    }
    assert.strictEqual(convert('text', 23.5), '23.5');
    assert.strictEqual(convert('text', false), 'false');
    for (const [value, expected] of [
      [true, true],
      ['True', true],
      [1, true],
      ['0', false],
      ['false', false]
    ] as const) {
      assert.strictEqual(convert('boolean', value), expected);
    }
    assert.strictEqual(logger.warn.mock.callCount(), 0);
    for (const [type, value] of [
      ['number', 'on'],
      ['number', '1,5'],
      ['number', ' '],
      ['number', 'Infinity'],
      ['boolean', 'on'],
      ['boolean', 2]
    ] as const) {
      assert.strictEqual(convert(type, value), undefined);
    }
    assert.strictEqual(logger.warn.mock.callCount(), 6);
  });

  it('should write integers with all their digits, and leave out the values which are not', () => {
    const integer = (value: Row[string]) =>
      transform([{ timestamp: TIME, value, other: 1 }], {
        columns: [column('value', 'integer', 'value'), column('other', 'number', 'other')]
      }).points[0].fields.value;
    assert.deepStrictEqual(integer(12.6), { integer: '13' });
    assert.deepStrictEqual(integer(true), { integer: '1' });
    assert.deepStrictEqual(integer(' +9007199254740993 '), { integer: '9007199254740993' });
    assert.deepStrictEqual(integer('-1.5e3'), { integer: '-1500' });
    assert.strictEqual(logger.warn.mock.callCount(), 0);
    for (const value of ['on', ' ', '9223372036854775808', 1e300]) {
      assert.strictEqual(integer(value), undefined);
    }
    assert.strictEqual(logger.warn.mock.callCount(), 4);
    assert.match(String(logger.warn.mock.calls[0].arguments[0]), /^1 value\(s\) can't be converted to the type/);
  });

  it('should skip the rows without value, time or measurement, with a warning', () => {
    const { points, metadata } = transform(
      [
        { pointId: 'p1', timestamp: TIME, value: null },
        { pointId: 'p1', timestamp: TIME, value: '' },
        { pointId: 'p1', timestamp: TIME, value: Number.NaN },
        { pointId: 'p1', timestamp: TIME, value: new Date(Number.NaN) },
        { pointId: 'p1', timestamp: 'yesterday', value: 1 },
        { timestamp: TIME, value: 1 },
        { pointId: 'p1', timestamp: TIME, value: 0 }
      ],
      { measurementSource: 'field', measurementField: 'pointId' }
    );
    assert.deepStrictEqual(points, [{ measurement: 'p1', tags: {}, fields: { value: 0 }, timestamp: TIME }]);
    assert.strictEqual(metadata.numberOfElement, 1);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
      '6 row(s) are not written in InfluxDB: no value for the fields "value", invalid timestamp in "timestamp", or no measurement in "pointId"'
    ]);
  });

  it('should refuse a mapping which can not write anything', () => {
    assert.throws(() => transform([], { columns: [column('reference', 'tag', 'pointId')] }), /at least one column which is not a tag/);
    assert.throws(() => transform([], { columns: [column('time', 'number', 'timestamp')] }), /A column can't be named "time"/);
  });
});

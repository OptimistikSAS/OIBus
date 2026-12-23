import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import type { FieldOperation } from '../../../shared/model/connector/field-process.model';

import type { ILogger } from '../../model/logger.model';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import type OIBusTransformer from '../oibus-transformer';
import FileToFileTransformer from './file-to-file/file-to-file-transformer';
import FileToMQTTTransformer from './file-to-mqtt/file-to-mqtt-transformer';
import FileToOIAnalyticsTransformer from './file-to-oianalytics/file-to-oianalytics-transformer';
import FileToOPCUATransformer from './file-to-opcua/file-to-opcua-transformer';
import FileToRecordListTransformer from './file-to-record-list/file-to-record-list-transformer';

const ISO_DATES: Array<[string, string]> = [
  ['2026-01-02T03:04:05Z', '2026-01-02T03:04:05.000Z'],
  ['2026-01-02T03:04:05.678Z', '2026-01-02T03:04:05.678Z'],
  ['2026-01-02T03:04Z', '2026-01-02T03:04:00.000Z'],
  ['2026-01-02T03:04:05+02:00', '2026-01-02T01:04:05.000Z'],
  ['2026-01-02T03:04:05.678-05:30', '2026-01-02T08:34:05.678Z']
];
const FROM_ISO: FieldOperation = { type: 'datetime', inputType: 'iso-string', outputType: 'iso-string' };
const FROM_EPOCH_MS: FieldOperation = { type: 'datetime', inputType: 'unix-epoch-ms', outputType: 'iso-string' };
const INPUT = { fileType: 'csv', delimiter: 'COMMA', hasHeader: true };

type TransformerClass = new (...args: ConstructorParameters<typeof FileToFileTransformer>) => OIBusTransformer;

// The parser gives the dates which have an offset as Date objects
describe('Dates of the CSV files', () => {
  const transform = async (Transformer: TransformerClass, csv: string, options: object): Promise<string> => {
    const logger: ILogger = new PinoLogger();
    const transformer = new Transformer(logger, testData.transformers.list[0], { input: INPUT, ...options });
    const { output } = await transformer.transform(Readable.from([Buffer.from(csv)]), { source: 'test' }, 'data.csv');
    return output.toString();
  };

  for (const [date, expected] of ISO_DATES) {
    const csv = `id,time,value\np1,${date},1.5`;

    it(`should read ${date} as a timestamp of OIAnalytics, with or without conversion`, async () => {
      const options = { reference: { referenceField: 'id' }, value: { valueField: 'value' } };
      const payload = { timestamps: [expected], values: [1.5], references: ['p1'] };
      for (const timestampProcess of [[], [FROM_ISO]]) {
        const output = await transform(FileToOIAnalyticsTransformer, csv, {
          ...options,
          timestamp: { timestampField: 'time', timestampProcess }
        });
        assert.deepStrictEqual(JSON.parse(output), payload);
      }
      const withoutHeader = await transform(FileToOIAnalyticsTransformer, `p1,${date},1.5`, {
        input: { ...INPUT, hasHeader: false },
        reference: { referenceField: '0' },
        timestamp: { timestampField: '1', timestampProcess: [FROM_ISO] },
        value: { valueField: '2' }
      });
      assert.deepStrictEqual(JSON.parse(withoutHeader), payload);
    });

    it(`should read ${date} as a MQTT payload, with or without conversion`, async () => {
      for (const valueProcess of [[], [FROM_ISO]]) {
        const output = await transform(FileToMQTTTransformer, csv, {
          topicField: 'id',
          payloadType: 'value',
          valueField: 'time',
          valueProcess
        });
        assert.deepStrictEqual(JSON.parse(output), [{ topic: 'p1', payload: expected }]);
      }
    });

    it(`should read ${date} as a field of a record, of a file and of an OPC UA value`, async () => {
      assert.deepStrictEqual(JSON.parse(await transform(FileToRecordListTransformer, csv, {})), [{ id: 'p1', time: expected, value: 1.5 }]);

      const file = await transform(FileToFileTransformer, csv, {
        output: { fileType: 'csv', encoding: 'UTF_8', compression: false },
        filename: 'out.csv',
        keepOtherFields: true,
        fields: [{ field: 'time', name: 'converted', fieldProcess: [FROM_ISO] }]
      });
      assert.strictEqual(file, `id,value,converted\np1,1.5,${expected}`);

      const opcua = await transform(FileToOPCUATransformer, csv, {
        pointIdColumn: 'id',
        valueColumn: 'time',
        mapping: [{ pointId: 'p1', nodeId: 'ns=1;s=p1' }]
      });
      assert.deepStrictEqual(JSON.parse(opcua), [{ nodeId: 'ns=1;s=p1', value: expected }]);
    });
  }

  // The parser has already read the date: it does not have the input format anymore
  it('should convert a date with an offset read with a custom format', async () => {
    const csv = 'id,time,value\np1,2026-01-02T03:04:05+02:00,1.5';
    const expected = '2026-01-02T01:04:05.000Z';
    const fromFormat: FieldOperation = {
      type: 'datetime',
      inputType: 'string',
      inputFormat: "yyyy-MM-dd'T'HH:mm:ssZZ",
      inputTimezone: 'Europe/Paris',
      inputLocale: 'en-US',
      outputType: 'iso-string'
    };

    const file = await transform(FileToFileTransformer, csv, {
      output: { fileType: 'csv', encoding: 'UTF_8', compression: false },
      filename: 'out.csv',
      keepOtherFields: true,
      fields: [
        { field: 'time', name: 'converted', fieldProcess: [fromFormat] },
        { field: 'time', name: 'raw', fieldProcess: [] }
      ]
    });
    assert.strictEqual(file, `id,value,converted,raw\np1,1.5,${expected},${expected}`);

    for (const valueProcess of [[fromFormat], []]) {
      const values = await transform(FileToOIAnalyticsTransformer, csv, {
        reference: { referenceField: 'id' },
        timestamp: { timestampField: 'time', timestampProcess: [fromFormat] },
        value: { valueField: 'time', valueProcess }
      });
      assert.deepStrictEqual(JSON.parse(values), { timestamps: [expected], values: [expected], references: ['p1'] });
    }

    const mqtt = await transform(FileToMQTTTransformer, csv, {
      topicField: 'id',
      payloadType: 'value',
      valueField: 'time',
      valueProcess: [fromFormat]
    });
    assert.deepStrictEqual(JSON.parse(mqtt), [{ topic: 'p1', payload: expected }]);
  });

  it('should still read the other dates, the empty ones and the other columns as fields of a MQTT payload', async () => {
    const output = await transform(FileToMQTTTransformer, 'id,time,epoch,empty,value\nt1,2026-01-02T03:04:05+02:00,1767323045000,,12', {
      topicField: 'id',
      payloadType: 'object',
      objectFields: [
        { key: 'iso', field: 'time', fieldProcess: [FROM_ISO] },
        { key: 'raw', field: 'time', fieldProcess: [] },
        { key: 'epoch', field: 'epoch', fieldProcess: [FROM_EPOCH_MS] },
        { key: 'missing', field: 'empty', fieldProcess: [FROM_ISO] },
        { key: 'value', field: 'value', fieldProcess: [] }
      ]
    });
    const [{ payload }] = JSON.parse(output) as Array<{ payload: string }>;
    assert.deepStrictEqual(JSON.parse(payload), {
      iso: '2026-01-02T01:04:05.000Z',
      raw: '2026-01-02T01:04:05.000Z',
      epoch: '2026-01-02T03:04:05.000Z',
      missing: null,
      value: 12
    });
  });
});

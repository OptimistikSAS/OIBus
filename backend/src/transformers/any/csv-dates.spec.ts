import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import testData from '../../tests/utils/test-data';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { CSV_CHUNK_SIZE } from '../large-content';
import CSVToTimeValuesTransformer from './csv-to-time-values/csv-to-time-values-transformer';
import CSVToMQTTTransformer from './csv-to-mqtt/csv-to-mqtt-transformer';

const ISO_DATES: Array<[string, string]> = [
  ['2026-01-02T03:04:05Z', '2026-01-02T03:04:05.000Z'],
  ['2026-01-02T03:04:05.678Z', '2026-01-02T03:04:05.678Z'],
  ['2026-01-02T03:04Z', '2026-01-02T03:04:00.000Z'],
  ['2026-01-02T03:04:05+02:00', '2026-01-02T01:04:05.000Z'],
  ['2026-01-02T03:04:05.678-05:30', '2026-01-02T08:34:05.678Z']
];
const ISO = { type: 'iso-string', timezone: 'UTC', format: '', locale: 'en-En' };
const EPOCH_MS = { type: 'unix-epoch-ms', timezone: 'UTC', format: '', locale: 'en-En' };

// The other specs of these transformers mock the parser, which is the one that converts the dates
describe('Dates of the CSV transformers', () => {
  const toTimeValues = async (csv: string, timestampSettings: object, hasHeader = true) => {
    const transformer = new CSVToTimeValuesTransformer(new PinoLogger(), testData.transformers.list[0], {
      delimiter: 'COMMA',
      hasHeader,
      pointIdColumn: hasHeader ? 'id' : '0',
      timestampColumn: hasHeader ? 'time' : '1',
      valueColumn: hasHeader ? 'value' : '2',
      timestampSettings
    });
    const { output } = await transformer.transform(Readable.from([Buffer.from(csv)]), { source: 'test' }, 'data.csv');
    return JSON.parse(output.toString()) as Array<{ pointId: string; timestamp: string; data: { value: unknown } }>;
  };

  const toMqtt = async (csv: string, options: object) => {
    const transformer = new CSVToMQTTTransformer(new PinoLogger(), testData.transformers.list[0], {
      delimiter: 'COMMA',
      hasHeader: true,
      topicColumn: 'id',
      valueColumn: null,
      ...options
    });
    const { output } = await transformer.transform(Readable.from([Buffer.from(csv)]), { source: 'test' }, 'data.csv');
    return (JSON.parse(output.toString()) as Array<{ payload: string }>).map(({ payload }) => payload);
  };
  const toMqttDates = (input: typeof ISO) => ({
    inputType: input.type,
    inputTimezone: input.timezone,
    inputFormat: input.format,
    inputLocale: input.locale,
    outputType: 'iso-string',
    outputTimezone: 'UTC',
    outputFormat: '',
    outputLocale: 'en-En'
  });

  it('should read the ISO dates with an offset as timestamps', async () => {
    for (const [date, expected] of ISO_DATES) {
      const expectedValues = [{ pointId: 'p1', timestamp: expected, data: { value: 1.5 } }];
      assert.deepStrictEqual(await toTimeValues(`id,time,value\np1,${date},1.5`, ISO), expectedValues, date);
      assert.deepStrictEqual(await toTimeValues(`p1,${date},1.5`, ISO, false), expectedValues, date);
    }
  });

  it('should still refuse a number when the timestamps are ISO dates', async () => {
    await assert.rejects(toTimeValues('id,time,value\np1,1767323045000,1', ISO), /The value must be a string for type "iso-string"/);
  });

  it('should still read the other dates, and convert the other columns', async () => {
    const [value] = await toTimeValues('id,time,value\np1,1767323045000,true', EPOCH_MS);
    assert.deepStrictEqual(value, { pointId: 'p1', timestamp: '2026-01-02T03:04:05.000Z', data: { value: true } });
  });

  it('should still ignore the rows without timestamp', async () => {
    for (const timestampSettings of [ISO, EPOCH_MS]) {
      assert.deepStrictEqual(await toTimeValues('id,time,value\np1,,1', timestampSettings), []);
    }
  });

  it('should read the dates of a large content', async () => {
    const rowCount = Math.ceil((CSV_CHUNK_SIZE * 1.5) / 'p1,2026-01-02T03:04:05Z,1\n'.length);
    const values = await toTimeValues(`id,time,value\n${'p1,2026-01-02T03:04:05Z,1\n'.repeat(rowCount)}`, ISO);
    assert.strictEqual(values.length, rowCount);
    assert.ok(values.every(value => value.timestamp === '2026-01-02T03:04:05.000Z' && value.data.value === 1));
  });

  it('should read the ISO dates with an offset as MQTT payloads', async () => {
    for (const [date, expected] of ISO_DATES) {
      const options = { payloadType: 'datetime', valueColumn: 'time', datetimeSettings: toMqttDates(ISO) };
      assert.deepStrictEqual(await toMqtt(`id,time\nt1,${date}`, options), [expected], date);
    }
  });

  it('should read the ISO dates with an offset as fields of MQTT payloads', async () => {
    const options = {
      payloadType: 'object',
      objectFields: [
        { key: 'iso', column: 'time', dataType: 'datetime', datetimeSettings: toMqttDates(ISO) },
        { key: 'epoch', column: 'epoch', dataType: 'datetime', datetimeSettings: toMqttDates(EPOCH_MS) },
        { key: 'missing', column: 'empty', dataType: 'datetime', datetimeSettings: toMqttDates(ISO) },
        { key: 'value', column: 'value', dataType: 'number' }
      ]
    };
    const [payload] = await toMqtt('id,time,epoch,empty,value\nt1,2026-01-02T03:04:05+02:00,1767323045000,,12', options);
    assert.deepStrictEqual(JSON.parse(payload), {
      iso: '2026-01-02T01:04:05.000Z',
      epoch: '2026-01-02T03:04:05.000Z',
      missing: null,
      value: 12
    });
  });
});

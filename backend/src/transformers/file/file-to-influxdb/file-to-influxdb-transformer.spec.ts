import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { beforeEach, describe, it } from 'node:test';

import PinoLogger from '../../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../../tests/utils/test-data';
import type { OIBusInfluxDBPoint } from '../../connector-types.model';
import FileToInfluxDBTransformer from './file-to-influxdb-transformer';
import manifest from './manifest';

const column = (name: string, type: string, field: string) => ({ name, type, field, fieldProcess: [] });

describe('FileToInfluxDBTransformer', () => {
  const timestamp = '2023-01-01T00:00:00.000Z';
  let logger: PinoLogger;

  beforeEach(() => {
    logger = new PinoLogger();
  });

  const transform = async (options: object, content: string): Promise<Array<OIBusInfluxDBPoint>> => {
    const transformer = new FileToInfluxDBTransformer(logger, testData.transformers.list[0], { timestampProcess: [], ...options });
    const { output } = await transformer.transform(Readable.from(content), { source: 'test' }, 'data');
    return JSON.parse(output.toString());
  };

  it('should have the manifest of its name', () => {
    assert.strictEqual(manifest.id, FileToInfluxDBTransformer.transformerName);
    assert.deepStrictEqual([manifest.inputType, manifest.outputType], ['file', 'influxdb']);
  });

  it('should write the rows of a CSV file, and warn about its errors', async () => {
    const points = await transform(
      {
        input: { fileType: 'csv', delimiter: 'COMMA', hasHeader: true },
        measurementSource: 'fixed',
        measurement: 'measures',
        timestampField: 'Date',
        columns: [column('id', 'tag', 'Id'), column('value', 'text', 'Value')]
      },
      `Id,Date,Value\n1,${timestamp},été\n2,${timestamp},2,3`
    );
    assert.deepStrictEqual(points, [
      { measurement: 'measures', tags: { id: '1' }, fields: { value: 'été' }, timestamp },
      { measurement: 'measures', tags: { id: '2' }, fields: { value: '2' }, timestamp }
    ]);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['[FileToInfluxDB] 1 parsing error(s) in the file of "{"source":"test"}"']);
  });

  it('should write the rows of a JSON file, its measurement, timestamp and fields being paths of the whole file', async () => {
    const points = await transform(
      {
        input: { fileType: 'json', rowIteratorPath: '$.metrics[*].points[*]' },
        measurementSource: 'field',
        measurementField: '$.metrics[*].name',
        measurementProcess: [],
        timestampField: '$.at',
        columns: [column('unit', 'tag', '$.metrics[*].unit'), column('value', 'number', 'v')]
      },
      JSON.stringify({ at: timestamp, metrics: [{ name: 'temp', unit: '°C', points: [{ v: 1 }] }] })
    );
    assert.deepStrictEqual(points, [{ measurement: 'temp', tags: { unit: '°C' }, fields: { value: 1 }, timestamp }]);
  });
});

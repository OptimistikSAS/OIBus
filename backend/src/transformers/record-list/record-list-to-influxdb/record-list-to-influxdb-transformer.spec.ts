import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import PinoLogger from '../../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../../tests/utils/test-data';
import manifest from './manifest';
import RecordListToInfluxDBTransformer from './record-list-to-influxdb-transformer';

describe('RecordListToInfluxDBTransformer', () => {
  const timestamp = '2023-01-01T00:00:00.000Z';
  const records = [
    { pointId: 'p1', timestamp, value: 1 },
    { pointId: 'p2', timestamp, value: '2.5' }
  ];
  const options = {
    measurementSource: 'fixed',
    measurement: 'measures',
    timestampField: 'timestamp',
    timestampProcess: [],
    columns: [
      { name: 'reference', type: 'tag', field: 'pointId', fieldProcess: [{ type: 'uppercase' }] },
      { name: 'value', type: 'number', field: 'value', fieldProcess: [] }
    ]
  };

  it('should have the manifest of its name', () => {
    assert.strictEqual(manifest.id, RecordListToInfluxDBTransformer.transformerName);
    assert.deepStrictEqual([manifest.inputType, manifest.outputType], ['record-list', 'influxdb']);
  });

  it('should write a point per record, from memory or from a stream', async () => {
    const transformer = new RecordListToInfluxDBTransformer(new PinoLogger(), testData.transformers.list[0], options);
    const expected = [
      { measurement: 'measures', tags: { reference: 'P1' }, fields: { value: 1 }, timestamp },
      { measurement: 'measures', tags: { reference: 'P2' }, fields: { value: 2.5 }, timestamp }
    ];
    const fromMemory = await transformer.transformInMemory(records, { source: 'test' }, null);
    assert.deepStrictEqual(JSON.parse(fromMemory.output.toString()), expected);
    assert.strictEqual(fromMemory.metadata.numberOfElement, 2);
    const fromStream = await transformer.transform(Readable.from(JSON.stringify(records)), { source: 'test' }, null);
    assert.deepStrictEqual(JSON.parse(fromStream.output.toString()), expected);
  });
});

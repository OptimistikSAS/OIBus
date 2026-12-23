import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import PinoLogger from '../../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../../tests/utils/test-data';
import manifest from './manifest';
import RecordListToSQLTransformer from './record-list-to-sql-transformer';

describe('RecordListToSQLTransformer', () => {
  const records = [
    { pointId: 'p1', timestamp: '2023-01-01T00:00:00.000Z', value: 1 },
    { pointId: 'p2', timestamp: '2023-01-01T00:00:01.000Z', value: 'on' }
  ];
  const options = {
    table: 'measures',
    writeMode: 'insert',
    columns: [
      { column: 'reference', field: 'pointId', isKey: false, fieldProcess: [{ type: 'uppercase' }] },
      { column: 'value', field: 'value', isKey: false, fieldProcess: [] }
    ]
  };

  it('should have the manifest of its name', () => {
    assert.strictEqual(manifest.id, RecordListToSQLTransformer.transformerName);
    assert.deepStrictEqual([manifest.inputType, manifest.outputType], ['record-list', 'sql']);
  });

  it('should write a row per record, from memory or from a stream', async () => {
    const transformer = new RecordListToSQLTransformer(new PinoLogger(), testData.transformers.list[0], options);
    const expected = [
      {
        table: 'measures',
        mode: 'insert',
        columns: ['reference', 'value'],
        keyColumns: [],
        rows: [
          ['P1', 1],
          ['P2', 'on']
        ]
      }
    ];
    const fromMemory = await transformer.transformInMemory(records, { source: 'test' }, null);
    assert.deepStrictEqual(JSON.parse(fromMemory.output.toString()), expected);
    assert.strictEqual(fromMemory.metadata.numberOfElement, 2);
    const fromStream = await transformer.transform(Readable.from(JSON.stringify(records)), { source: 'test' }, null);
    assert.deepStrictEqual(JSON.parse(fromStream.output.toString()), expected);
  });
});

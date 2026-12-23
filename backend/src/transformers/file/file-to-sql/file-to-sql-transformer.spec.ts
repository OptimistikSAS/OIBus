import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { beforeEach, describe, it } from 'node:test';

import PinoLogger from '../../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../../tests/utils/test-data';
import type { OIBusSQLWrite } from '../../connector-types.model';
import FileToSQLTransformer from './file-to-sql-transformer';
import manifest from './manifest';

const column = (name: string, field: string, isKey = false) => ({ column: name, field, isKey, fieldProcess: [] });

describe('FileToSQLTransformer', () => {
  let logger: PinoLogger;

  beforeEach(() => {
    logger = new PinoLogger();
  });

  const transform = async (input: object, columns: Array<object>, content: string): Promise<Array<OIBusSQLWrite>> => {
    const options = { input, table: 'measures', writeMode: 'upsert', columns };
    const transformer = new FileToSQLTransformer(logger, testData.transformers.list[0], options);
    const { output } = await transformer.transform(Readable.from(content), { source: 'test' }, 'data');
    return JSON.parse(output.toString());
  };

  it('should have the manifest of its name', () => {
    assert.strictEqual(manifest.id, FileToSQLTransformer.transformerName);
    assert.deepStrictEqual([manifest.inputType, manifest.outputType], ['file', 'sql']);
  });

  it('should write the rows of a CSV file', async () => {
    const input = { fileType: 'csv', delimiter: 'COMMA', hasHeader: true };
    const [write] = await transform(input, [column('id', 'Id', true), column('value', 'Value')], 'Id,Value\n1,été\n2,\n');
    assert.deepStrictEqual(write, {
      table: 'measures',
      mode: 'upsert',
      columns: ['id', 'value'],
      keyColumns: ['id'],
      rows: [
        [1, 'été'],
        [2, null]
      ]
    });
    assert.strictEqual(logger.warn.mock.callCount(), 0);
  });

  it('should warn about the errors in a CSV file', async () => {
    const input = { fileType: 'csv', delimiter: 'COMMA', hasHeader: true };
    const [write] = await transform(input, [column('id', 'Id', true)], 'Id,Value\n1,2,3');
    assert.deepStrictEqual(write.rows, [[1]]);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['[FileToSQL] 1 parsing error(s) in the file of "{"source":"test"}"']);
  });

  it('should write the rows of a JSON file, a field being a path of the whole file', async () => {
    const content = { metrics: [{ name: 'm1', points: [{ v: 1 }, { v: { nested: true } }] }] };
    const [write] = await transform(
      { fileType: 'json', rowIteratorPath: '$.metrics[*].points[*]' },
      [column('name', '$.metrics[*].name', true), column('value', 'v')],
      JSON.stringify(content)
    );
    assert.deepStrictEqual(write.rows, [
      ['m1', 1],
      ['m1', '{"nested":true}']
    ]);
  });
});

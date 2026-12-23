import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { FieldOperation } from '../../shared/model/connector/field-process.model';

import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import type { OIBusSQLWrite } from './connector-types.model';
import type { Row } from './record-list/point-record';
import type { SQLOutputSettings } from './sql-output';
import { toSQLOutput } from './sql-output';

const column = (name: string, field: string, fieldProcess: Array<FieldOperation> = [], isKey = false) => ({
  column: name,
  field,
  isKey,
  fieldProcess
});

describe('SQL output', () => {
  let logger: PinoLogger;

  beforeEach(() => {
    logger = new PinoLogger();
  });

  const transform = (rows: Array<Row>, options: SQLOutputSettings) => {
    const { output, metadata } = toSQLOutput(rows, options, logger);
    return { writes: JSON.parse(output.toString()) as Array<OIBusSQLWrite>, metadata };
  };

  it('should write the fields mapped in their column, in one write', () => {
    const { writes, metadata } = transform(
      [
        { pointId: 'p1', value: 1.5, quality: 'good' },
        { pointId: 'p2', value: false }
      ],
      { table: 'plant.measures', writeMode: 'upsert', columns: [column('reference', 'pointId', [], true), column('val', 'value')] }
    );
    assert.deepStrictEqual(writes, [
      {
        table: 'plant.measures',
        mode: 'upsert',
        columns: ['reference', 'val'],
        keyColumns: ['reference'],
        rows: [
          ['p1', 1.5],
          ['p2', false]
        ]
      }
    ]);
    assert.match(metadata.contentFile, /^.{10}\.json$/);
    assert.strictEqual(metadata.contentType, 'sql');
    assert.strictEqual(metadata.numberOfElement, 2);
    assert.strictEqual(logger.warn.mock.callCount(), 0);
  });

  it('should process the values, a date being written as an ISO string without operation', () => {
    const date = new Date('2023-01-01T10:20:30.400Z');
    const toText: FieldOperation = {
      type: 'datetime',
      inputType: 'iso-string',
      outputType: 'string',
      outputTimezone: 'Europe/Paris',
      outputFormat: 'yyyy-MM-dd HH:mm:ss'
    };
    const toEpoch: FieldOperation = { type: 'datetime', inputType: 'iso-string', outputType: 'unix-epoch' };
    const { writes } = transform([{ time: date, text: '2023-01-01T10:20:30Z', invalid: new Date('invalid') }], {
      table: 'measures',
      writeMode: 'insert',
      columns: [
        column('raw', 'time'),
        column('text', 'time', [toText]),
        column('epoch', 'text', [toEpoch]),
        column('invalid', 'invalid'),
        column('missing', 'missing')
      ]
    });
    assert.deepStrictEqual(writes[0].rows, [['2023-01-01T10:20:30.400Z', '2023-01-01 11:20:30', 1672568430, null, null]]);
  });

  it('should leave empty, with a warning, a value its operations fail on', () => {
    const { writes } = transform([{ id: 1, value: 'abc' }], {
      table: 'measures',
      writeMode: 'insert',
      columns: [column('id', 'id'), column('value', 'value', [{ type: 'number-operation', operator: 'divide', operand: 2 }])]
    });
    assert.deepStrictEqual(writes[0].rows, [[1, null]]);
    assert.strictEqual(logger.warn.mock.callCount(), 1);
  });

  it('should not write the rows without any of the fields', () => {
    const options: SQLOutputSettings = { table: 'measures', writeMode: 'insert', columns: [column('a', 'typo'), column('b', 'value')] };
    const { writes, metadata } = transform([{ value: 1 }, { other: 1 }], options);
    assert.deepStrictEqual(writes[0].rows, [[null, 1]]);
    assert.strictEqual(metadata.numberOfElement, 1);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
      '1 row(s) without any value for the columns of the table "measures" are not written: fields "typo", "value"'
    ]);
    assert.deepStrictEqual(transform([{ other: 1 }], options).writes, []);
    assert.deepStrictEqual(transform([], options).writes, []);
  });

  it('should fail when the mapping can not write anything', () => {
    assert.throws(
      () => transform([], { table: 'measures', writeMode: 'insert', columns: [] }),
      new Error('No column to write in the table "measures"')
    );
    assert.throws(
      () => transform([], { table: 'measures', writeMode: 'upsert', columns: [column('id', 'id')] }),
      new Error('Updating the rows of the table "measures" needs at least one key column')
    );
  });
});

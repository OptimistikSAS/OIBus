import type { FieldOperation } from '../../shared/model/connector/field-process.model';
import type { OIBusAttribute } from '../../shared/model/connector/form.model';
import type { CacheMetadata } from '../../shared/model/domain/engine.model';

import type { ILogger } from '../model/logger.model';
import { generateRandomId } from '../service/utils';
import type { OIBusSQLValue, OIBusSQLWrite } from './connector-types.model';
import { createFieldProcess } from './field-process';
import type { Row } from './record-list/point-record';

const KEY = 'configuration.oibus.manifest.transformers.sql-output';

/** Where and how the SQL transformers write their rows: the table, then the column each field goes in */
export interface SQLOutputSettings {
  table: string;
  writeMode: 'insert' | 'upsert';
  columns: Array<{ column: string; field: string; isKey: boolean; fieldProcess: Array<FieldOperation> }>;
}

/** The options of the transformers writing rows in a table of a database (see `toSQLOutput`) */
export const sqlOutputAttributes: Array<OIBusAttribute> = [
  {
    type: 'string',
    key: 'table',
    translationKey: `${KEY}.table`,
    defaultValue: null,
    validators: [{ type: 'REQUIRED', arguments: [] }],
    displayProperties: { row: 1, columns: 8, displayInViewMode: true }
  },
  {
    type: 'string-select',
    key: 'writeMode',
    translationKey: `${KEY}.write-mode`,
    defaultValue: 'insert',
    selectableValues: ['insert', 'upsert'],
    validators: [{ type: 'REQUIRED', arguments: [] }],
    displayProperties: { row: 1, columns: 4, displayInViewMode: true }
  },
  {
    type: 'array',
    key: 'columns',
    translationKey: `${KEY}.columns.title`,
    paginate: false,
    numberOfElementPerPage: 20,
    validators: [{ type: 'REQUIRED', arguments: [] }],
    rootAttribute: {
      type: 'object',
      key: 'column',
      translationKey: `${KEY}.columns.item`,
      displayProperties: { visible: true, wrapInBox: false },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          type: 'string',
          key: 'column',
          translationKey: `${KEY}.columns.column`,
          defaultValue: null,
          validators: [
            { type: 'REQUIRED', arguments: [] },
            { type: 'UNIQUE', arguments: [] }
          ],
          displayProperties: { row: 0, columns: 5, displayInViewMode: true }
        },
        {
          type: 'string',
          key: 'field',
          translationKey: `${KEY}.columns.field`,
          defaultValue: null,
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: { row: 0, columns: 5, displayInViewMode: true }
        },
        {
          type: 'boolean',
          key: 'isKey',
          translationKey: `${KEY}.columns.is-key`,
          defaultValue: false,
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: { row: 0, columns: 2, displayInViewMode: true }
        },
        {
          type: 'field-process',
          key: 'fieldProcess',
          translationKey: `${KEY}.columns.field-process`,
          fieldKey: 'field',
          validators: [],
          displayProperties: { row: 1, columns: 12, displayInViewMode: true }
        }
      ]
    }
  }
];

/**
 * The rows to write in the table: each column holds the value of its field, processed by its operations (a value they fail
 * on is left empty, with a warning). A row none of whose fields has a value is left out.
 *
 * Throws when the mapping can't write anything, so that the data is kept until it is fixed.
 */
export function toSQLOutput(rows: Array<Row>, options: SQLOutputSettings, logger: ILogger): { metadata: CacheMetadata; output: Buffer } {
  const mapping = options.columns ?? [];
  if (mapping.length === 0) {
    throw new Error(`No column to write in the table "${options.table}"`);
  }
  const keyColumns = mapping.filter(({ isKey }) => isKey).map(({ column }) => column);
  if (options.writeMode === 'upsert' && keyColumns.length === 0) {
    throw new Error(`Updating the rows of the table "${options.table}" needs at least one key column`);
  }

  const processes = mapping.map(({ field, fieldProcess }) => createFieldProcess(fieldProcess, `field "${field}"`, logger));
  const written = rows
    .map(row => mapping.map(({ field }, index) => toSQLValue(processes[index](row[field]))))
    .filter(values => values.some(value => value !== null));
  if (written.length < rows.length) {
    logger.warn(
      `${rows.length - written.length} row(s) without any value for the columns of the table "${options.table}" are not written: ` +
        `fields ${mapping.map(({ field }) => `"${field}"`).join(', ')}`
    );
  }

  const write: OIBusSQLWrite = {
    table: options.table,
    mode: options.writeMode,
    columns: mapping.map(({ column }) => column),
    keyColumns,
    rows: written
  };
  const metadata: CacheMetadata = {
    contentFile: `${generateRandomId(10)}.json`,
    contentSize: 0, // It will be set outside the transformer, once the file is written
    createdAt: '', // It will be set outside the transformer, once the file is written
    numberOfElement: written.length,
    contentType: 'sql'
  };
  return { output: Buffer.from(JSON.stringify(written.length > 0 ? [write] : [])), metadata };
}

/** A value a database driver takes as a parameter: a date as its ISO string, an object as its JSON text */
function toSQLValue(value: unknown): OIBusSQLValue {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return JSON.stringify(value);
}

import type { FieldOperation } from '../../shared/model/connector/field-process.model';
import type { OIBusAttribute, OIBusEnablingCondition } from '../../shared/model/connector/form.model';
import type { CacheMetadata } from '../../shared/model/domain/engine.model';

import type { ILogger } from '../model/logger.model';
import { generateRandomId } from '../service/utils';
import type { OIBusInfluxDBField, OIBusInfluxDBPoint } from './connector-types.model';
import { createFieldProcess } from './field-process';
import type { Row } from './record-list/point-record';
import { readInstant } from './record-list/point-record';

const KEY = 'configuration.oibus.manifest.transformers.influxdb-output';

/** The time of the points is in this column: no tag nor field can have its name */
const TIME_COLUMN = 'time';
const MIN_INTEGER = -(2n ** 63n);
const MAX_INTEGER = 2n ** 63n - 1n;

/** How the InfluxDB transformers write their points: their measurement, their time, then the fields read as tags or values */
export interface InfluxDBOutputSettings {
  measurementSource: 'fixed' | 'field';
  measurement?: string;
  measurementField?: string;
  measurementProcess?: Array<FieldOperation>;
  timestampField: string;
  timestampProcess: Array<FieldOperation>;
  columns: Array<{
    name: string;
    type: 'tag' | 'number' | 'integer' | 'text' | 'boolean';
    field: string;
    fieldProcess: Array<FieldOperation>;
  }>;
}

/** The options of the transformers writing points in InfluxDB (see `toInfluxDBOutput`) */
export const influxDBOutputAttributes: Array<OIBusAttribute> = [
  {
    type: 'string-select',
    key: 'measurementSource',
    translationKey: `${KEY}.measurement-source`,
    defaultValue: 'fixed',
    selectableValues: ['fixed', 'field'],
    validators: [{ type: 'REQUIRED', arguments: [] }],
    displayProperties: { row: 1, columns: 4, displayInViewMode: false }
  },
  {
    type: 'string',
    key: 'measurement',
    translationKey: `${KEY}.measurement`,
    defaultValue: null,
    validators: [{ type: 'REQUIRED', arguments: [] }],
    displayProperties: { row: 1, columns: 8, displayInViewMode: true }
  },
  {
    type: 'string',
    key: 'measurementField',
    translationKey: `${KEY}.measurement-field`,
    defaultValue: 'pointId',
    validators: [{ type: 'REQUIRED', arguments: [] }],
    displayProperties: { row: 1, columns: 4, displayInViewMode: true }
  },
  {
    type: 'field-process',
    key: 'measurementProcess',
    translationKey: `${KEY}.measurement-process`,
    fieldKey: 'measurementField',
    validators: [],
    displayProperties: { row: 2, columns: 12, displayInViewMode: false }
  },
  {
    type: 'string',
    key: 'timestampField',
    translationKey: `${KEY}.timestamp-field`,
    defaultValue: 'timestamp',
    validators: [{ type: 'REQUIRED', arguments: [] }],
    displayProperties: { row: 3, columns: 4, displayInViewMode: true }
  },
  {
    type: 'field-process',
    key: 'timestampProcess',
    translationKey: `${KEY}.timestamp-process`,
    fieldKey: 'timestampField',
    validators: [],
    displayProperties: { row: 3, columns: 8, displayInViewMode: false }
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
          key: 'name',
          translationKey: `${KEY}.columns.name`,
          defaultValue: null,
          validators: [
            { type: 'REQUIRED', arguments: [] },
            { type: 'UNIQUE', arguments: [] }
          ],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        },
        {
          type: 'string-select',
          key: 'type',
          translationKey: `${KEY}.columns.type`,
          defaultValue: 'number',
          selectableValues: ['tag', 'number', 'integer', 'text', 'boolean'],
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        },
        {
          type: 'string',
          key: 'field',
          translationKey: `${KEY}.columns.field`,
          defaultValue: null,
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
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

export const influxDBOutputEnablingConditions: Array<OIBusEnablingCondition> = [
  { referralPathFromRoot: 'measurementSource', targetPathFromRoot: 'measurement', values: ['fixed'] },
  { referralPathFromRoot: 'measurementSource', targetPathFromRoot: 'measurementField', values: ['field'] },
  { referralPathFromRoot: 'measurementSource', targetPathFromRoot: 'measurementProcess', values: ['field'] }
];

/**
 * The points to write in InfluxDB: one per row, with the tags and the values read from its fields, processed by their
 * operations. An empty one is left out of the point, and a row without measurement, time or any value gives no point.
 *
 * Throws when the mapping can't write anything, so that the data is kept until it is fixed.
 */
export function toInfluxDBOutput(
  rows: Array<Row>,
  options: InfluxDBOutputSettings,
  logger: ILogger
): { metadata: CacheMetadata; output: Buffer } {
  const mapping = options.columns ?? [];
  if (mapping.every(({ type }) => type === 'tag')) {
    throw new Error('An InfluxDB point needs at least one column which is not a tag');
  }
  if (mapping.some(({ name }) => name === TIME_COLUMN)) {
    throw new Error(`A column can't be named "${TIME_COLUMN}": InfluxDB keeps the time of the points in it`);
  }

  const readMeasurement = createMeasurementReader(options, logger);
  const processTimestamp = createFieldProcess(options.timestampProcess, `timestamp "${options.timestampField}"`, logger);
  const columns = mapping.map(({ field, fieldProcess, ...column }) => ({
    ...column,
    field,
    process: createFieldProcess(fieldProcess, `field "${field}"`, logger)
  }));

  let notConverted = 0;
  const points: Array<OIBusInfluxDBPoint> = [];
  for (const row of rows) {
    const measurement = readMeasurement(row);
    const timestamp = readInstant(row, options.timestampField, processTimestamp);
    const tags: OIBusInfluxDBPoint['tags'] = {};
    const fields: OIBusInfluxDBPoint['fields'] = {};
    for (const { name, type, field, process } of columns) {
      const value = toValue(process(row[field]));
      if (value === null) continue;
      if (type === 'tag') {
        tags[name] = String(value);
      } else {
        const fieldValue = toField(value, type);
        if (fieldValue === null) {
          notConverted++;
        } else {
          fields[name] = fieldValue;
        }
      }
    }
    if (measurement && timestamp && Object.keys(fields).length > 0) {
      points.push({ measurement, tags, fields, timestamp });
    }
  }
  if (notConverted > 0) {
    logger.warn(`${notConverted} value(s) can't be converted to the type of their InfluxDB field: they are left out`);
  }
  if (points.length < rows.length) {
    logger.warn(
      `${rows.length - points.length} row(s) are not written in InfluxDB: no value for the fields ` +
        `${mapping
          .filter(({ type }) => type !== 'tag')
          .map(({ field }) => `"${field}"`)
          .join(', ')}, invalid timestamp in "${options.timestampField}"` +
        (options.measurementSource === 'field' ? `, or no measurement in "${options.measurementField}"` : '')
    );
  }

  const metadata: CacheMetadata = {
    contentFile: `${generateRandomId(10)}.json`,
    contentSize: 0, // It will be set outside the transformer, once the file is written
    createdAt: '', // It will be set outside the transformer, once the file is written
    numberOfElement: points.length,
    contentType: 'influxdb'
  };
  return { output: Buffer.from(JSON.stringify(points)), metadata };
}

/** The measurement of a row, empty when its field is */
function createMeasurementReader(options: InfluxDBOutputSettings, logger: ILogger): (row: Row) => string {
  if (options.measurementSource === 'fixed') {
    return () => options.measurement ?? '';
  }
  const field = options.measurementField!;
  const process = createFieldProcess(options.measurementProcess, `measurement "${field}"`, logger);
  return row => String(toValue(process(row[field])) ?? '');
}

/** A value InfluxDB can store: a date as its ISO string, an object as its JSON text, null when there is none */
function toValue(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  return JSON.stringify(value);
}

/**
 * The value converted to the type of its field, null when it can't be: InfluxDB keeps the type of the first value of a field,
 * and many South connectors (OPC UA, Modbus...) give their numbers as text
 */
function toField(value: string | number | boolean, type: 'number' | 'integer' | 'text' | 'boolean'): OIBusInfluxDBField | null {
  switch (type) {
    case 'number': {
      const number = typeof value === 'string' && value.trim() === '' ? Number.NaN : Number(value);
      return Number.isFinite(number) ? number : null;
    }
    case 'integer': {
      const integer = toInteger(value);
      return integer === null ? null : { integer };
    }
    case 'text':
      return String(value);
    case 'boolean':
      return toBoolean(value);
  }
}

/** A boolean, or a number or a text holding one: null for anything else */
function toBoolean(value: string | number | boolean): boolean | null {
  switch (String(value).trim().toLowerCase()) {
    case 'true':
    case '1':
      return true;
    case 'false':
    case '0':
      return false;
    default:
      return null;
  }
}

/** The value rounded to an integer of 64 bits, as a text to keep all its digits, null when it is not a number */
function toInteger(value: Exclude<OIBusInfluxDBField, object>): string | null {
  const text = String(value).trim();
  let integer: bigint;
  if (/^[+-]?\d+$/.test(text)) {
    integer = BigInt(text.replace('+', ''));
  } else {
    const number = text === '' ? Number.NaN : Math.round(Number(typeof value === 'boolean' ? value : text));
    if (!Number.isFinite(number)) return null;
    integer = BigInt(number);
  }
  return integer >= MIN_INTEGER && integer <= MAX_INTEGER ? integer.toString() : null;
}

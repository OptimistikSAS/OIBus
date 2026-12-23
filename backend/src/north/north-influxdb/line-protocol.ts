import type { OIBusInfluxDBField, OIBusInfluxDBPoint } from '../../transformers/connector-types.model';

// The limits of a request: the number of lines InfluxDB recommends for a batch, under the 10 MB InfluxDB 3 accepts by default
const MAX_LINES = 10_000;
const MAX_LENGTH = 4_000_000;

/** The time of the points is in this column, whatever the version: no tag nor field can have its name */
export const TIME_COLUMN = 'time';

/**
 * The points of a content, checked: a custom transformer may give anything. They are all checked before any is sent.
 */
export function parseInfluxDBPoints(content: string): Array<OIBusInfluxDBPoint> {
  const points: unknown = JSON.parse(content);
  if (!Array.isArray(points)) {
    throw new Error('Invalid InfluxDB content: it must be an array of points');
  }
  points.forEach((point: unknown, index) => {
    const error = findError(point);
    if (error) {
      throw new Error(`Invalid InfluxDB content: ${error} (point ${index + 1} of ${points.length})`);
    }
  });
  return points as Array<OIBusInfluxDBPoint>;
}

function findError(point: unknown): string | null {
  if (!isObject(point)) {
    return 'a point must be an object';
  }
  const { measurement, tags, fields, timestamp } = point as Record<keyof OIBusInfluxDBPoint, unknown>;
  if (typeof measurement !== 'string' || !measurement) {
    return 'the measurement is missing';
  }
  if (measurement.startsWith('#')) {
    // InfluxDB would take its line for a comment, and ignore it
    return `the measurement "${measurement}" can't start with #`;
  }
  if (!isObject(tags) || !Object.values(tags).every(value => typeof value === 'string')) {
    return 'the tags must be an object with text values';
  }
  if (!isObject(fields) || Object.keys(fields).length === 0 || !Object.values(fields).every(isField)) {
    return 'the fields must be an object with at least one text, number, boolean or integer value';
  }
  if (Object.hasOwn(tags, TIME_COLUMN) || Object.hasOwn(fields, TIME_COLUMN)) {
    return `a tag or a field can't be named "${TIME_COLUMN}"`;
  }
  if (typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp))) {
    return 'the timestamp must be an ISO date time';
  }
  return null;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null && !Array.isArray(value);

const isField = (value: unknown): value is OIBusInfluxDBField =>
  ['string', 'number', 'boolean'].includes(typeof value) ||
  (isObject(value) && /^-?\d+$/.test(String((value as { integer?: unknown }).integer)));

/**
 * The points in line protocol, one per line, their time in ms, split in batches a request can hold
 */
export function toLineProtocolBatches(points: Array<OIBusInfluxDBPoint>): Array<string> {
  const batches: Array<string> = [];
  let lines: Array<string> = [];
  let length = 0;
  for (const point of points) {
    const line = toLine(point);
    const lineLength = Buffer.byteLength(line) + 1;
    if (lines.length > 0 && (lines.length === MAX_LINES || length + lineLength > MAX_LENGTH)) {
      batches.push(lines.join('\n'));
      lines = [];
      length = 0;
    }
    lines.push(line);
    length += lineLength;
  }
  if (lines.length > 0) {
    batches.push(lines.join('\n'));
  }
  return batches;
}

function toLine({ measurement, tags, fields, timestamp }: OIBusInfluxDBPoint): string {
  const series = [
    escapeName(measurement, /[, ]/g),
    // An empty tag is the same as no tag, and is refused
    ...Object.entries(tags)
      .map(([name, value]) => [escapeName(name), escapeName(value)])
      .filter(([, value]) => value !== '')
      .map(([name, value]) => `${name}=${value}`)
  ];
  const values = Object.entries(fields).map(([name, value]) => `${escapeName(name)}=${toFieldValue(value)}`);
  return `${series.join(',')} ${values.join(',')} ${Date.parse(timestamp)}`;
}

/**
 * A name or the value of a tag, its separators escaped. The line protocol can write neither a line break, replaced by a
 * space, nor a backslash before a separator, which it would escape: it is removed (`C:\data\` is written `C:\data`).
 */
const escapeName = (text: string, separators = /[,= ]/g): string =>
  text
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\+(?=[,= ]|$)/g, '')
    .replace(separators, '\\$&');

function toFieldValue(value: OIBusInfluxDBField): string {
  if (typeof value === 'string') return `"${value.replace(/["\\]/g, '\\$&')}"`;
  if (typeof value === 'object') return `${value.integer}i`;
  // A number is always written as a float: its field keeps the same type whether or not it has decimals
  return String(value);
}

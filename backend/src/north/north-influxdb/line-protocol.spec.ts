import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OIBusInfluxDBPoint } from '../../transformers/connector-types.model';
import { parseInfluxDBPoints, toLineProtocolBatches } from './line-protocol';

const point = (values: Partial<OIBusInfluxDBPoint> = {}): OIBusInfluxDBPoint => ({
  measurement: 'm',
  tags: {},
  fields: { v: 1 },
  timestamp: '2023-11-14T22:13:20.000Z',
  ...values
});

const line = (values: Partial<OIBusInfluxDBPoint>) => toLineProtocolBatches([point(values)])[0];

describe('InfluxDB line protocol', () => {
  it('should write the measurement, the tags, the fields and the time in ms', () => {
    assert.strictEqual(line({ tags: { a: '1', b: 'é' }, fields: { v: 1.5, w: true } }), 'm,a=1,b=é v=1.5,w=true 1700000000000');
    assert.strictEqual(line({ timestamp: '1969-12-31T00:00:00.000Z' }), 'm v=1 -86400000');
  });

  it('should write a number as a float, and an integer as such', () => {
    assert.strictEqual(
      line({ fields: { a: 1e21, b: 1e-7, c: { integer: '9007199254740993' }, d: { integer: -2 } } }),
      'm a=1e+21,b=1e-7,c=9007199254740993i,d=-2i 1700000000000'
    );
  });

  it('should escape the names and the values', () => {
    assert.strictEqual(
      line({ measurement: 'm 1,=', tags: { 't a=g': 'v, =' }, fields: { 'f i=e,ld': 'say "hi" \\ C:\\d\\\nbye' } }),
      'm\\ 1\\,=,t\\ a\\=g=v\\,\\ \\= f\\ i\\=e\\,ld="say \\"hi\\" \\\\ C:\\\\d\\\\\nbye" 1700000000000'
    );
  });

  it('should replace what a name or a tag can not hold, and leave out an empty tag', () => {
    assert.strictEqual(
      line({ tags: { path: 'C:\\data\\', other: 'a\\ b\r\nc', empty: '', slash: '\\' } }),
      'm,path=C:\\data,other=a\\ b\\ c v=1 1700000000000'
    );
  });

  it('should split the points in batches', () => {
    assert.deepStrictEqual(toLineProtocolBatches([]), []);
    const byLines = toLineProtocolBatches(Array.from({ length: 20_001 }, () => point()));
    assert.deepStrictEqual(
      byLines.map(batch => batch.split('\n').length),
      [10_000, 10_000, 1]
    );
    const bySize = toLineProtocolBatches(Array.from({ length: 5 }, () => point({ fields: { v: 'é'.repeat(900_000) } })));
    assert.deepStrictEqual(
      bySize.map(batch => batch.split('\n').length),
      [2, 2, 1]
    );
  });

  it('should read the points of a content', () => {
    const points = [point({ tags: { a: '' }, fields: { v: 'text', i: { integer: '1' } } })];
    assert.deepStrictEqual(parseInfluxDBPoints(JSON.stringify(points)), points);
  });

  it('should refuse a content which is not made of points', () => {
    const refuse = (content: unknown, message: RegExp) => assert.throws(() => parseInfluxDBPoints(JSON.stringify(content)), message);
    refuse({}, /^Error: Invalid InfluxDB content: it must be an array of points$/);
    refuse([point(), null], /a point must be an object \(point 2 of 2\)$/);
    refuse([{ ...point(), measurement: '' }], /the measurement is missing/);
    refuse([point({ measurement: '#m' })], /can't start with #/);
    refuse([{ ...point(), tags: { a: 1 } }], /the tags must be/);
    refuse([{ ...point(), tags: [] }], /the tags must be/);
    refuse([point({ fields: {} })], /the fields must be/);
    refuse([{ ...point(), fields: { v: null } }], /the fields must be/);
    refuse([point({ fields: { v: { integer: 1.5 } } })], /the fields must be/);
    refuse([point({ tags: { time: 'a' } })], /can't be named "time"/);
    refuse([point({ fields: { time: 1 } })], /can't be named "time"/);
    refuse([point({ timestamp: 'yesterday' })], /the timestamp must be/);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { JSONPath } from 'jsonpath-plus';

import { injectIndices } from '../service/utils';
import { createRowPathResolver, resolveJsonPath, resolveJsonPathRows } from './json-path';

describe('resolveJsonPath', () => {
  it('should resolve a plain path with no JSON-stringified intermediate node', () => {
    assert.strictEqual(resolveJsonPath('$[0].name', [{ name: 'point-1' }]), 'point-1');
  });

  it('should auto-parse a JSON-stringified intermediate node (e.g. an MQTT message payload)', () => {
    const content = [{ message: JSON.stringify({ metrics: [{ name: 'TAG.A' }] }) }];
    assert.strictEqual(resolveJsonPath('$[0].message.metrics[0].name', content), 'TAG.A');
  });

  it('should return undefined when the path does not resolve at all', () => {
    assert.strictEqual(resolveJsonPath('$[0].missing', [{ name: 'point-1' }]), undefined);
  });

  it('should return undefined when the top-level json is an invalid JSON string', () => {
    assert.strictEqual(resolveJsonPath('$.x', 'not valid json{'), undefined);
  });

  it('should return undefined when the top-level json is null or undefined', () => {
    assert.strictEqual(resolveJsonPath('$.x', null), undefined);
    assert.strictEqual(resolveJsonPath('$.x', undefined), undefined);
  });

  it('should skip an intermediate node that is a string but not valid JSON while scanning for a parseable node', () => {
    const content = [{ message: 'not-json-string', other: { value: 5 } }];
    assert.strictEqual(resolveJsonPath('$[0].message.foo', content), undefined);
  });

  it('should resolve a "length" field inside a JSON-stringified node instead of the raw string length', () => {
    // Before parsing, "message" is still a plain string, and native JSONPath traversal can
    // resolve ".length" against it directly (returning the string's character count) instead
    // of falling back to parsing the embedded JSON and reading its actual "length" field.
    const content = [{ message: JSON.stringify({ length: 0.04146180441257728 }) }];
    assert.strictEqual(resolveJsonPath('$[0].message.length', content), 0.04146180441257728);
  });

  it('should resolve an object field (e.g. an empty object) inside a JSON-stringified node', () => {
    const content = [{ message: JSON.stringify({ rejectCauses: {} }) }];
    assert.deepStrictEqual(resolveJsonPath('$[0].message.rejectCauses', content), {});
  });
});

describe('resolveJsonPath with a simple path', () => {
  const content = {
    a: { b: [10, { c: null }, 'text'], 'x-y': 0, é: false },
    list: [[1, 2], [3]],
    text: 'hello',
    toString: 'own'
  };

  it('should give the same value as jsonpath-plus', () => {
    for (const path of [
      '$.a',
      '$.a.b',
      '$.a.b[0]',
      '$.a.b[1].c',
      '$.a.b[1].c.d',
      '$.a.b[7]',
      '$.a.x-y',
      '$.a.é',
      '$.list[0][1]',
      '$.list.length',
      '$.list.map',
      '$.text.length',
      '$.a.constructor',
      '$.toString',
      '$.missing.b'
    ]) {
      const expected = (JSONPath({ path, json: content }) as Array<unknown>)[0];
      assert.deepStrictEqual(resolveJsonPath(path, content), expected, path);
    }
  });

  it('should resolve a content given as a JSON string', () => {
    assert.strictEqual(resolveJsonPath('$.a.b[0]', JSON.stringify(content)), 10);
    assert.strictEqual(resolveJsonPath('$.a.b[0]', 'not json'), undefined);
    assert.strictEqual(resolveJsonPath('$.a.b[0]', null), undefined);
  });

  it('should resolve nested JSON strings and keep the plain value when they are not JSON', () => {
    const nested = { m: JSON.stringify({ n: JSON.stringify({ o: 5 }) }), plain: 'not json' };
    assert.strictEqual(resolveJsonPath('$.m.n.o', nested), 5);
    assert.strictEqual(resolveJsonPath('$.plain.length', nested), 8);
    assert.strictEqual(resolveJsonPath('$.plain.other', nested), undefined);
  });
});

describe('createRowPathResolver', () => {
  const content = {
    'my key': 'k',
    rows: [
      { id: 'a', values: [1, 2] },
      { id: 'b', values: [3], message: JSON.stringify({ metrics: [{ v: 4 }] }) }
    ]
  };

  it('should give the same value as the path with the indices of the row', () => {
    for (const { path, indices } of [
      { path: '$.rows[*].id', indices: [1] },
      { path: '$.rows[*].values[*]', indices: [0, 1] },
      { path: '$.rows[*].id', indices: [1, 0] },
      { path: '$.rows[*].message.metrics[*].v', indices: [1, 0] },
      { path: '$.rows[0].id', indices: [1] },
      { path: '$.rows[*].values', indices: [5] },
      { path: '$.rows[*].values[*]', indices: [1] },
      { path: "$['my key']", indices: [0] },
      { path: '$..id', indices: [0] }
    ]) {
      const expected = resolveJsonPath(injectIndices(path, indices), content);
      assert.deepStrictEqual(createRowPathResolver(path)(indices, content), expected, `${path} ${indices}`);
    }
    assert.strictEqual(createRowPathResolver('$.rows[*].message.metrics[*].v')([1, 0], content), 4);
    assert.strictEqual(createRowPathResolver("$['my key']")([0], content), 'k');
  });
});

describe('resolveJsonPathRows', () => {
  it('should return one row per top-level array element when there is no string boundary', () => {
    const rows = resolveJsonPathRows('$[*]', [{ id: 1 }, { id: 2 }]);
    assert.deepStrictEqual(
      rows.map(r => r.indices),
      [[0], [1]]
    );
  });

  it('should resolve nested wildcards on plain (non-stringified) JSON exactly like native JSONPath', () => {
    const content = { items: [{ tags: ['a', 'b'] }, { tags: ['c'] }] };
    const rows = resolveJsonPathRows('$.items[*].tags[*]', content);
    assert.deepStrictEqual(
      rows.map(r => r.indices),
      [
        [0, 0],
        [0, 1],
        [1, 0]
      ]
    );
  });

  it('should return an empty array when the row iterator matches nothing', () => {
    assert.deepStrictEqual(resolveJsonPathRows('$[*]', []), []);
  });

  it('should split multiple metrics embedded in a single JSON-stringified MQTT message into separate rows', () => {
    const content = [
      {
        message: JSON.stringify({
          metrics: [
            { name: 'TAG.A', value: 1.1 },
            { name: 'TAG.B', value: 2.2 }
          ]
        }),
        item: { name: 'topic1' }
      },
      {
        message: JSON.stringify({ metrics: [{ name: 'TAG.C', value: 3.3 }] }),
        item: { name: 'topic2' }
      }
    ];

    const rows = resolveJsonPathRows('$[*].message.metrics[*]', content);

    assert.deepStrictEqual(
      rows.map(r => r.indices),
      [
        [0, 0],
        [0, 1],
        [1, 0]
      ]
    );
  });

  it('should return an empty array when the top-level json is an invalid JSON string', () => {
    assert.deepStrictEqual(resolveJsonPathRows('$[*]', 'not valid json{'), []);
  });

  it('should return an empty array when the top-level json is null or undefined', () => {
    assert.deepStrictEqual(resolveJsonPathRows('$[*]', null), []);
    assert.deepStrictEqual(resolveJsonPathRows('$[*]', undefined), []);
  });

  it('should auto-parse a top-level JSON-stringified array', () => {
    const rows = resolveJsonPathRows('$[*]', JSON.stringify([{ id: 1 }, { id: 2 }]));
    assert.deepStrictEqual(
      rows.map(r => r.indices),
      [[0], [1]]
    );
  });

  it('should keep the indices written in the path itself', () => {
    assert.deepStrictEqual(resolveJsonPathRows('$.items[1].tags[*]', { items: [{ tags: ['a'] }, { tags: ['b', 'c'] }] }), [
      { indices: [1, 0] },
      { indices: [1, 1] }
    ]);
  });

  it('should give the same rows as jsonpath-plus when a wildcard is on an object', () => {
    const content = { lines: { l1: [1, 2], l2: [3] } };
    const nodes = JSONPath({ path: '$.lines[*][*]', json: content, resultType: 'all' }) as Array<{ path: string }>;
    assert.strictEqual(nodes.length, 3);
    assert.deepStrictEqual(
      resolveJsonPathRows('$.lines[*][*]', content),
      nodes.map(node => ({ indices: Array.from(node.path.matchAll(/\[(\d+)\]/g), match => Number(match[1])) }))
    );
  });

  it('should skip prefix matches that are not strings or that fail to parse, and still collect rows from a valid one', () => {
    const content = [
      { message: 123, item: { name: 'a' } },
      { message: JSON.stringify({ metrics: [{ name: 'X' }] }), item: { name: 'b' } },
      { message: 'bad{json', item: { name: 'c' } }
    ];

    const rows = resolveJsonPathRows('$[*].message.metrics[*]', content);

    assert.deepStrictEqual(
      rows.map(r => r.indices),
      [[1, 0]]
    );
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import v8 from 'node:v8';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { HeapSnapshotRedactor, writeRedactedHeapSnapshot } from './heap-snapshot';

const NODE_TYPES = ['hidden', 'string', 'object', 'closure', 'regexp', 'concatenated string'];
const EDGE_TYPES = ['context', 'element', 'property', 'hidden'];

interface SnapshotNode {
  type: string;
  name: string;
}
interface SnapshotEdge {
  type: string;
  name: string | number;
}

/** A heap snapshot as V8 writes it: same order, same line breaks */
const toSnapshot = (nodes: Array<SnapshotNode>, edges: Array<SnapshotEdge>, meta: object = {}): string => {
  const texts = ['<dummy>'];
  const toIndex = (text: string) => {
    if (!texts.includes(text)) texts.push(text);
    return texts.indexOf(text);
  };
  const nodeRecords = nodes.map(({ type, name }, index) => [NODE_TYPES.indexOf(type), toIndex(name), index * 2 + 1, 1234, 1, 0].join(','));
  const edgeRecords = edges.map(({ type, name }) =>
    [EDGE_TYPES.indexOf(type), typeof name === 'string' ? toIndex(name) : name, 6].join(',')
  );
  const header = {
    meta: {
      node_fields: ['type', 'name', 'id', 'self_size', 'edge_count', 'detachedness'],
      node_types: [NODE_TYPES, 'string', 'number', 'number', 'number', 'number'],
      edge_fields: ['type', 'name_or_index', 'to_node'],
      edge_types: [EDGE_TYPES, 'string_or_number', 'node'],
      ...meta
    },
    node_count: nodes.length,
    edge_count: edges.length
  };
  return (
    `{"snapshot":${JSON.stringify(header)},\n"nodes":[${nodeRecords.join('\n,')}\n],\n"edges":[${edgeRecords.join('\n,')}\n],\n` +
    `"trace_function_infos":[\n],\n"trace_tree":[\n],\n"samples":[\n],\n"locations":[0,1,2,3\n,6,1,4,5\n],\n` +
    `"strings":[${texts.map(text => JSON.stringify(text)).join(',\n')}]}`
  );
};

const redact = async (snapshot: string, chunkSize = snapshot.length): Promise<string> => {
  const data = Buffer.from(snapshot);
  const chunks = Array.from({ length: Math.ceil(data.length / chunkSize) }, (_, index) =>
    data.subarray(index * chunkSize, (index + 1) * chunkSize)
  );
  return (await buffer(Readable.from(chunks).compose(new HeapSnapshotRedactor()))).toString();
};

const textsOf = (snapshot: string): Array<string> => (JSON.parse(snapshot) as { strings: Array<string> }).strings;

describe('Heap snapshot', () => {
  describe('redactor', () => {
    const snapshot = toSnapshot(
      [
        { type: 'object', name: 'MqttClient' },
        { type: 'string', name: 'my password' },
        { type: 'string', name: 'quote " and backslash \\' },
        { type: 'string', name: 'a "quoted\\" 水\n]}' },
        { type: 'string', name: '' },
        { type: 'regexp', name: 'my pattern' },
        { type: 'closure', name: 'connect' },
        { type: 'concatenated string', name: '(concatenated string)' }
      ],
      [
        { type: 'property', name: 'password' },
        { type: 'context', name: 'été "\\' },
        // Indexes, not names: 2 and 3 are the ones of two values
        { type: 'element', name: 2 },
        { type: 'hidden', name: 3 }
      ]
    );

    it('should remove the values, and keep the names and everything else', async () => {
      const redacted = await redact(snapshot);

      assert.deepStrictEqual(textsOf(redacted), [
        '[redacted]',
        'MqttClient',
        '[redacted]',
        '[redacted]',
        '[redacted]',
        '[redacted]',
        '[redacted]',
        'connect',
        '(concatenated string)',
        'password',
        'été "\\'
      ]);
      const withoutTexts = (text: string) => text.slice(0, text.indexOf('"strings":['));
      assert.strictEqual(withoutTexts(redacted), withoutTexts(snapshot));
    });

    it('should give the same snapshot wherever its chunks are cut', async () => {
      const redacted = await redact(snapshot);
      for (const chunkSize of [1, 2, 3, 7, 64, 1000]) {
        assert.strictEqual(await redact(snapshot, chunkSize), redacted, `chunks of ${chunkSize} bytes`);
      }
    });

    it('should keep a text used both as a name and as a value', async () => {
      const redacted = await redact(toSnapshot([{ type: 'string', name: 'status' }], [{ type: 'property', name: 'status' }]));
      assert.deepStrictEqual(textsOf(redacted), ['[redacted]', 'status']);
    });

    it('should remove the secrets of the names, and cut the names too long', async () => {
      const longName = 'n'.repeat(500);
      const redacted = await redact(
        toSnapshot(
          [{ type: 'closure', name: longName }],
          [
            { type: 'property', name: 'http://user:my-password@proxy:3128/' },
            { type: 'property', name: 'localhost:443:::-----BEGIN PRIVATE KEY-----\nMIGH' },
            { type: 'property', name: 'https://proxy:3128/' },
            { type: 'property', name: '/node_modules/@azure/identity' }
          ]
        )
      );
      assert.deepStrictEqual(textsOf(redacted), [
        '[redacted]',
        `${'n'.repeat(128)}…`,
        '[redacted]',
        '[redacted]',
        'https://proxy:3128/',
        '/node_modules/@azure/identity'
      ]);
    });

    it('should remove the keys and the values of the names given to the references of a WeakMap', async () => {
      const pair = (key: string, value: string) => `part of key (${key} @7) -> value (${value} @9) pair in WeakMap (table @5)`;
      const names = [
        `3 / ${pair('Client', 'my-password')}`,
        pair('my pattern', 'Object'),
        // Longer than a name, over two lines, or written like the name itself
        `1 / ${pair('Client', 'p'.repeat(900))}`,
        `12 / ${pair('Client', 'my "password"\n) @1')}`,
        `4 / ${pair('Client', pair('a', 'my-password'))}`,
        // Cut, or in another format
        '5 / part of key (Client @7) -> value (my-passw'
      ];
      const redacted = await redact(
        toSnapshot(
          [],
          names.map(name => ({ type: 'property', name }))
        )
      );
      const redactedPair = pair('[redacted]', '[redacted]');
      assert.deepStrictEqual(textsOf(redacted), [
        '[redacted]',
        `3 / ${redactedPair}`,
        redactedPair,
        `1 / ${redactedPair}`,
        `12 / ${redactedPair}`,
        `4 / ${redactedPair}`,
        '[redacted]'
      ]);
    });

    it('should read a snapshot with more names than expected', async () => {
      const names = Array.from({ length: 70_000 }, (_, index) => `name${index}`);
      const edges = names.map(name => ({ type: 'property', name }));
      // Built here: toSnapshot looks for each text in the list of the others
      const text = toSnapshot([{ type: 'string', name: 'value' }], [])
        .replace('"edges":[', `"edges":[${edges.map((_, index) => `2,${index + 2},6`).join('\n,')}`)
        .replace(/\]\}$/, `,\n${names.map(name => JSON.stringify(name)).join(',\n')}]}`);
      assert.deepStrictEqual(textsOf(await redact(text, 65_536)), ['[redacted]', '[redacted]', ...names]);
    });

    it('should refuse a snapshot in another format', async () => {
      const nodes = [{ type: 'string', name: 'value' }];
      for (const meta of [
        { node_fields: ['type', 'id'] },
        { edge_fields: ['name_or_index', 'type', 'to_node'] },
        { node_types: [['object', 'text'], 'string'] }
      ]) {
        await assert.rejects(redact(toSnapshot(nodes, [], meta)), { message: 'Unexpected format of the heap snapshot' });
      }
      const textsFirst = toSnapshot(nodes, []).replace(',\n"nodes"', ',\n"strings":["value"],\n"nodes"');
      await assert.rejects(redact(textsFirst), { message: 'Unexpected format of the heap snapshot' });
    });

    it('should refuse a snapshot which is not complete', async () => {
      const text = toSnapshot([{ type: 'string', name: 'value' }], []);
      for (const end of ['"nodes":[', '"edges":[', '"strings":[', 'value']) {
        await assert.rejects(redact(text.slice(0, text.indexOf(end) + 3)), { message: 'Unexpected end of the heap snapshot' });
      }
    });
  });

  describe('file', () => {
    let folder: string;
    let filePath: string;

    beforeEach(async () => {
      folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-heap-snapshot-'));
      filePath = path.join(folder, 'test.heapsnapshot');
    });

    afterEach(async () => {
      mock.restoreAll();
      await fs.rm(folder, { recursive: true, force: true });
    });

    it('should write the snapshot of this process, without its secrets', async () => {
      // The snapshot of the Node.js version in use: this test fails if its format changes
      class RedactedSnapshotTestClient {
        // Built when it runs: written as it is, the source of this file would hold it too
        readonly redactedSnapshotTestPassword = ['my', 'secret', 'password', process.pid].join('-');
      }
      const client = new RedactedSnapshotTestClient();
      // As a private field compiled for an older target
      const passwords = new WeakMap([[client, ['my', 'weak', 'secret', process.pid].join('-')]]);

      await writeRedactedHeapSnapshot(filePath);

      const content = await fs.readFile(filePath, 'utf8');
      assert.ok(!content.includes(client.redactedSnapshotTestPassword));
      assert.ok(!content.includes(passwords.get(client)!));
      assert.match(content, /"\d+ \/ part of key \(\[redacted\] @\d+\) -> value \(\[redacted\] @\d+\) pair in WeakMap \(table @\d+\)"/);
      assert.deepStrictEqual(await fs.readdir(folder), [path.basename(filePath)]);
      const snapshot = JSON.parse(content) as {
        snapshot: { meta: { node_fields: Array<string>; edge_fields: Array<string> }; node_count: number; edge_count: number };
        nodes: Array<number>;
        edges: Array<number>;
        strings: Array<string>;
      };
      assert.ok(snapshot.strings.includes('RedactedSnapshotTestClient'));
      assert.ok(snapshot.strings.includes('redactedSnapshotTestPassword'));
      assert.strictEqual(snapshot.nodes.length, snapshot.snapshot.node_count * snapshot.snapshot.meta.node_fields.length);
      assert.strictEqual(snapshot.edges.length, snapshot.snapshot.edge_count * snapshot.snapshot.meta.edge_fields.length);
      if (process.platform !== 'win32') {
        assert.strictEqual((await fs.stat(filePath)).mode & 0o777, 0o600);
      }
    });

    it('should leave no file when the snapshot cannot be redacted', async () => {
      mock.method(v8, 'getHeapSnapshot', () => Readable.from([Buffer.from('{"snapshot":')]));
      await assert.rejects(writeRedactedHeapSnapshot(filePath), { message: 'Unexpected end of the heap snapshot' });
      assert.deepStrictEqual(await fs.readdir(folder), []);
    });

    it('should give its name to the file once it is complete', async () => {
      const [start, end] = [toSnapshot([], []).slice(0, 100), toSnapshot([], []).slice(100)];
      let filesWhenWriting: Array<string> = [];
      mock.method(v8, 'getHeapSnapshot', () =>
        Readable.from(
          (async function* () {
            yield Buffer.from(start);
            while (filesWhenWriting.length === 0) {
              filesWhenWriting = await fs.readdir(folder);
            }
            yield Buffer.from(end);
          })()
        )
      );
      await writeRedactedHeapSnapshot(filePath);
      assert.deepStrictEqual(filesWhenWriting, ['test.partial.heapsnapshot']);
      assert.deepStrictEqual(await fs.readdir(folder), ['test.heapsnapshot']);
    });

    it('should fail when the file cannot be written', async () => {
      mock.method(v8, 'getHeapSnapshot', () => Readable.from([Buffer.from(toSnapshot([], []))]));
      await assert.rejects(writeRedactedHeapSnapshot(path.join(folder, 'missing', 'test.heapsnapshot')), { code: 'ENOENT' });
    });
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Papa, { ParseConfig, ParseError } from 'papaparse';
import { JsonArrayBuilder, parseCsv, yieldToEventLoop } from './large-content';

type Row = Record<string, unknown>;

const config: ParseConfig<Row> = { header: true, delimiter: ';', skipEmptyLines: true, dynamicTyping: true };

const parse = async (content: string, chunkSize?: number) => {
  const batches: Array<Array<Row>> = [];
  const errors: Array<Array<ParseError>> = [];
  await parseCsv<Row>(
    content,
    config,
    rows => batches.push(rows),
    parsingErrors => errors.push(parsingErrors),
    chunkSize
  );
  return { batches, rows: batches.flat(), errors };
};

describe('parseCsv', () => {
  const content = ['id;name;value', '1;"a;b";1.5', '2;"multi\nline";true', '', '3;"es""c";', '4;é😀;-2'].join('\n');

  it('should parse a small content at once', async () => {
    const { batches, errors } = await parse(content);
    assert.deepStrictEqual(batches, [
      [
        { id: 1, name: 'a;b', value: 1.5 },
        { id: 2, name: 'multi\nline', value: true },
        { id: 3, name: 'es"c', value: null },
        { id: 4, name: 'é😀', value: -2 }
      ]
    ]);
    assert.deepStrictEqual(errors, []);
  });

  it('should give the same rows whatever the place where the content is cut', async () => {
    const expected = Papa.parse<Row>(content, config as ParseConfig<Row> & { download?: false; worker?: false }).data;
    // The first chunk always holds the first line ending, as with the default size
    for (let chunkSize = 15; chunkSize < content.length; chunkSize++) {
      const { batches, rows, errors } = await parse(content, chunkSize);
      assert.deepStrictEqual(rows, expected, `chunks of ${chunkSize} characters`);
      assert.deepStrictEqual(errors, [], `chunks of ${chunkSize} characters`);
      assert.ok(batches.length > 1);
    }
  });

  it('should give the parsing errors once', async () => {
    const invalidContent = `${content}\n5;too;many;fields\n6;c;3\n7;"never closed;4\n8;d;5`;
    const { errors: expected } = Papa.parse<Row>(invalidContent, config as ParseConfig<Row> & { download?: false; worker?: false });
    for (const chunkSize of [20, 40, 1000]) {
      const { errors } = await parse(invalidContent, chunkSize);
      assert.strictEqual(errors.length, 1);
      assert.deepStrictEqual(errors[0].map(error => error.code).sort(), expected.map(error => error.code).sort());
    }
  });

  it('should let other tasks run between two chunks', async () => {
    let turns = 0;
    let running = true;
    const count = () => {
      turns++;
      if (running) setImmediate(count);
    };
    setImmediate(count);
    const { batches } = await parse(content, 20);
    running = false;
    assert.ok(turns >= batches.length - 1, `${turns} turns for ${batches.length} chunks`);
  });

  it('should stop at the first chunk whose rows are refused and still give the errors found', async () => {
    const errors: Array<ParseError> = [];
    let calls = 0;
    await assert.rejects(
      parseCsv<Row>(
        `id;name\n1;a;b\n${'2;c\n'.repeat(50)}`,
        config,
        () => {
          calls++;
          throw new Error('row error');
        },
        parsingErrors => errors.push(...parsingErrors),
        20
      ),
      new Error('row error')
    );
    await yieldToEventLoop();
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(
      errors.map(error => error.code),
      ['TooManyFields']
    );
  });
});

describe('JsonArrayBuilder', () => {
  it('should build the same JSON as JSON.stringify', () => {
    const batches = [[], [{ a: 'é' }, null], [], [undefined, 1.5], ['x']];
    const builder = new JsonArrayBuilder();
    batches.forEach(batch => builder.add(batch));
    assert.strictEqual(builder.toBuffer().toString(), JSON.stringify(batches.flat()));
    assert.strictEqual(builder.length, 5);
  });

  it('should build an empty array', () => {
    const builder = new JsonArrayBuilder();
    assert.strictEqual(builder.toBuffer().toString(), '[]');
    assert.strictEqual(builder.length, 0);
  });
});

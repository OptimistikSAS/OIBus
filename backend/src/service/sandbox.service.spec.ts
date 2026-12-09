import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type ivm from 'isolated-vm';

import { DEFAULT_TRANSFORMATION_SETTINGS } from '../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../model/engine.model';
import type { CustomTransformer } from '../model/transformer.model';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createMock, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type SandboxServiceClass from './sandbox.service';
// The real singleton, loaded before any mock with the real luxon/jsonpath-plus/papaparse files: production code
// always reaches it through a module mocked in its own spec, so it is exercised only by the last suite below.
import { LONG_WAIT_MS, sandboxService as realSandboxService } from './sandbox.service';

const nodeRequire = require;
// The custom transformers running at once by default
const MAX_CONCURRENT_RUNS = DEFAULT_TRANSFORMATION_SETTINGS.maxConcurrentCustomTransformers;

// Mocked module exports: the same objects for the whole file
const utilsExports = {
  __esModule: true,
  resolveBypassingExports: (pkgName: string, subPath: string) => `/mock/path/${pkgName}/${subPath}`
};

// Mocked isolated-vm exports, for the suites that mock it: the same object for the whole file, each suite setting its
// Isolate with Object.assign
const isolatedVmExports = { __esModule: true, default: { Isolate: mockIsolateClass(() => createMock<ivm.Isolate>()) } };

// A mocked Isolate class: `new ivm.Isolate(options)` returns the mock built by `createIsolate`
function mockIsolateClass(createIsolate: (options?: ivm.IsolateOptions) => Mocked<ivm.Isolate>) {
  return Object.assign(
    function Isolate(options?: ivm.IsolateOptions) {
      return createIsolate(options);
    },
    { createSnapshot: () => ({}) }
  );
}

// Fake library files (luxon / jsonpath-plus / papaparse) read by the SandboxService constructor
function fakeReadFileSync(filePath: unknown): string {
  const pathStr = String(filePath);

  if (pathStr.includes('luxon')) {
    return `
      module.exports = {
        DateTime: {
          fromISO: function() { return { year: 2026, isValid: true }; }
        }
      };
    `;
  }
  if (pathStr.includes('jsonpath')) {
    return `
      module.exports = {
        JSONPath: function() { return ['Nigel Rees', 'Evelyn Waugh']; }
      };
    `;
  }
  if (pathStr.includes('papaparse')) {
    return `
      module.exports = {
        parse: function() { return { data: [{ name: 'Alice', age: '30' }, { name: 'Bob', age: '25' }] }; }
      };
    `;
  }
  return '';
}

const buildTransformer = (customCode: string, timeout = 5000, language: CustomTransformer['language'] = 'javascript') =>
  ({ language, customCode, timeout }) as CustomTransformer;

const source: CacheMetadataSource = { source: 'test' };

const hasMetricsLog = (logger: PinoLogger) =>
  logger.trace.mock.calls.some(
    c =>
      c.arguments[0] !== null &&
      typeof c.arguments[0] === 'object' &&
      String((c.arguments[0] as Record<string, unknown>).msg).includes('Sandbox Execution Metrics')
  );

let logger: PinoLogger;

before(() => {
  mockModule(nodeRequire, './utils', utilsExports);
});

beforeEach(() => {
  logger = new PinoLogger();
});

afterEach(() => {
  mock.restoreAll();
});

// ---------------------------------------------------------------------------
// Main suite — uses the real isolated-vm, only ./utils and node:fs are mocked
// ---------------------------------------------------------------------------
describe('SandboxService', () => {
  let SandboxService: typeof SandboxServiceClass;
  let sandboxService: SandboxServiceClass;

  before(() => {
    SandboxService = reloadModule<{ default: typeof SandboxServiceClass }>(nodeRequire, './sandbox.service').default;
  });

  beforeEach(() => {
    mock.method(fs, 'readFileSync', fakeReadFileSync);
    sandboxService = new SandboxService();
  });

  describe('Initialization', () => {
    it('should log snapshot created successfully on first execute', async () => {
      const transformer = buildTransformer(`function transform() { return { data: 'ok' }; }`);

      await sandboxService.execute('', source, 'file', transformer, {}, logger);
      const infoMessages: Array<string> = logger.info.mock.calls.map(c => String(c.arguments[0]));
      assert.ok(
        infoMessages.some(m => m.includes('Sandbox snapshot created successfully')),
        'Expected info log containing "Sandbox snapshot created successfully"'
      );
    });

    it('should only log the init message once across multiple executions', async () => {
      const transformer = buildTransformer(`function transform() { return { data: 'ok' }; }`);

      await sandboxService.execute('', source, 'file1', transformer, {}, logger);
      await sandboxService.execute('', source, 'file2', transformer, {}, logger);

      const initLogCount = logger.info.mock.calls.filter(
        c => typeof c.arguments[0] === 'string' && (c.arguments[0] as string).includes('Sandbox snapshot created successfully')
      ).length;
      assert.strictEqual(initLogCount, 1);
    });

    it('should fail gracefully and log a fatal error if library files are missing', async () => {
      // Force a throw on the very first readFileSync call (library loading in constructor)
      mock.restoreAll();
      mock.method(fs, 'readFileSync', () => {
        throw new Error('File not found simulation');
      });

      const brokenService = new SandboxService();

      await assert.rejects(
        async () => brokenService.execute('test', source, 'file.txt', buildTransformer(''), {}, logger),
        /Custom code execution failed: global is not defined/
      );

      const errorMessages: Array<string> = logger.error.mock.calls.map(c => String(c.arguments[0]));
      assert.ok(
        errorMessages.some(m => m.includes('Could not load sandbox libraries or create snapshot')),
        'Expected error log containing "Could not load sandbox libraries or create snapshot"'
      );
    });
  });

  describe('Execution (Success Cases)', () => {
    it('should execute basic Javascript successfully', async () => {
      const transformer = buildTransformer(
        `
          function transform(content, source, filename, options) {
            return {
              data: { originalContent: content, passedOption: options.myVar },
              filename: 'out_' + filename,
              numberOfElement: 1
            };
          }
        `,
        5000
      );

      const result = await sandboxService.execute('hello world', source, 'test.txt', transformer, { myVar: 42 }, logger);

      const parsedOutput = JSON.parse(result.output as string);
      assert.strictEqual(parsedOutput.originalContent, 'hello world');
      assert.strictEqual(parsedOutput.passedOption, 42);
      assert.strictEqual(result.metadata.contentFile, 'out_test.txt');
      assert.strictEqual(result.metadata.numberOfElement, 1);
    });

    it('should coerce a non-string filename to the fallback so contentFile is always a string', async () => {
      // A custom transformer can return any shape (it runs arbitrary user code). If it returns a
      // non-string filename (e.g. a JSON payload), contentFile must NOT become that object —
      // otherwise it would later be bound to the metrics database and crash better-sqlite3.
      const transformer = buildTransformer(
        `
          function transform(content, source, filename, options) {
            return { data: 'ok', filename: { unexpected: 'json', value: [1, 2, 3] }, numberOfElement: 'not-a-number' };
          }
        `,
        5000
      );

      const result = await sandboxService.execute('payload', source, 'fallback.json', transformer, {}, logger);

      assert.strictEqual(typeof result.metadata.contentFile, 'string');
      assert.strictEqual(result.metadata.contentFile, 'fallback.json');
      assert.strictEqual(result.metadata.numberOfElement, 0);
    });

    it('should transpile and execute Typescript successfully', async () => {
      const transformer = buildTransformer(
        `
          // Using TS types
          interface Input { message: string; }
          export default function transform(content: string): unknown {
            const parsed: Input = JSON.parse(content);
            return {
              data: { response: parsed.message.toUpperCase() },
              filename: 'ts_file.json',
              numberOfElement: 1
            };
          }
        `,
        5000,
        'typescript'
      );

      const result = await sandboxService.execute(
        JSON.stringify({ message: 'typescript works' }),
        source,
        'test.txt',
        transformer,
        {},
        logger
      );
      const parsedOutput = JSON.parse(result.output as string);
      assert.strictEqual(parsedOutput.response, 'TYPESCRIPT WORKS');
    });

    it('should use the transpilation cache on repeated executions of the same TypeScript transformer', async () => {
      const transformer = buildTransformer(
        `
          export default function transform(content: string): unknown {
            return { data: content, filename: 'cached.json' };
          }
        `,
        undefined,
        'typescript'
      );

      const result1 = await sandboxService.execute('first', source, 'f1.txt', transformer, {}, logger);
      const result2 = await sandboxService.execute('second', source, 'f2.txt', transformer, {}, logger);

      assert.strictEqual(result1.output, 'first');
      assert.strictEqual(result2.output, 'second');
    });

    it('should keep a limited number of transpiled transformers', async () => {
      const { tsCache } = sandboxService as unknown as { tsCache: { set: (key: string, value: string) => void; map: Map<string, string> } };
      for (let i = 0; i < 100; i++) {
        tsCache.set(`code ${i}`, 'transpiled');
      }
      const customCode = `export default function transform(content: string): unknown { return { data: content }; }`;
      const transformer = { language: 'typescript', customCode, timeout: 5000 } as CustomTransformer;
      await sandboxService.execute('content', defaultSource, 'f.txt', transformer, {}, logger);

      assert.strictEqual(tsCache.map.size, 100);
      assert.ok(tsCache.map.has(customCode));
      assert.ok(!tsCache.map.has('code 0'));
    });

    it('should successfully require and use Luxon', async () => {
      const transformer = buildTransformer(
        `
          const { DateTime } = require('luxon');
          function transform(content) {
            const dt = DateTime.fromISO(content);
            return { data: { year: dt.year }, filename: 'out.json' };
          }
        `,
        5000
      );

      const result = await sandboxService.execute('2026-01-01', source, 'test.txt', transformer, {}, logger);
      assert.strictEqual(JSON.parse(result.output as string).year, 2026);
    });

    it('should successfully require and use JSONPath-Plus', async () => {
      const transformer = buildTransformer(
        `
          const { JSONPath } = require('jsonpath-plus');
          function transform() {
            const results = JSONPath({ path: '$.store.book[*].author', json: {} });
            return { data: results, filename: 'out.json' };
          }
        `,
        5000
      );

      const result = await sandboxService.execute('{}', source, 'test.txt', transformer, {}, logger);
      assert.deepStrictEqual(JSON.parse(result.output as string), ['Nigel Rees', 'Evelyn Waugh']);
    });

    it('should successfully require and use PapaParse', async () => {
      const transformer = buildTransformer(
        `
          const Papa = require('papaparse');
          function transform() {
            const result = Papa.parse('name,age');
            return { data: result.data, filename: 'out.json' };
          }
        `,
        5000
      );

      const result = await sandboxService.execute('', source, 'test.txt', transformer, {}, logger);
      assert.deepStrictEqual(JSON.parse(result.output as string), [
        { name: 'Alice', age: '30' },
        { name: 'Bob', age: '25' }
      ]);
    });

    it('should log execution metrics on success', async () => {
      const transformer = buildTransformer(`function transform() { return { data: 'ok', filename: 'f.json' }; }`, 5000);

      await sandboxService.execute('', source, 'metrics.txt', transformer, {}, logger);

      assert.ok(hasMetricsLog(logger), 'Expected a trace log with "Sandbox Execution Metrics"');
    });
  });

  describe('Logs of the transformers', () => {
    const PREFIX = 'CUSTOM TRANSFORMER: ';

    const run = (body: string, timeout = 5000) =>
      sandboxService.execute(
        '',
        { source: 'test' },
        'log.txt',
        { language: 'javascript', customCode: `function transform() { ${body}; return { data: 'ok' }; }`, timeout } as CustomTransformer,
        {},
        logger
      );
    const logsOf = (level: 'debug' | 'info' | 'warn' | 'error') =>
      logger[level].mock.calls
        .map(call => call.arguments[0])
        .filter((message): message is string => typeof message === 'string' && message.startsWith(PREFIX))
        .map(message => message.slice(PREFIX.length));

    it('should log several arguments of any type', async () => {
      await run(`
        console.log('a', 1, true, null, undefined, { b: 1 }, [1, [2, 3]], 10n);
        console.log();
        console.log(new Error('failure'), Symbol('s'), Object.create(null));
        console.log({ toString() { throw new Error('no text'); } }, 'after');
        console.log(new Proxy({}, { get() { throw new Error('no property'); } }), 'after');
      `);
      assert.deepStrictEqual(logsOf('debug'), [
        'a 1 true   [object Object] 1,2,3 10',
        '',
        'Error: failure Symbol(s) [object Object]',
        '[object Object] after',
        '[object] after'
      ]);
    });

    it('should not block OIBus beyond the timeout of the transformer', async () => {
      let lastTick = performance.now();
      let longestBlock = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        longestBlock = Math.max(longestBlock, now - lastTick);
        lastTick = now;
      }, 10);
      try {
        // An array whose text has a billion items, which would take minutes to build
        await assert.rejects(
          run(`let items = ['x']; for (let i = 0; i < 30; i++) { items = [items, items]; } while (true) { console.log(items); }`, 300),
          /TIMEOUT_ERROR|MEMORY_LIMIT_EXCEEDED/
        );
      } finally {
        clearInterval(timer);
      }
      assert.ok(longestBlock < 2000, `The main thread was blocked for ${longestBlock} ms`);
    });

    it('should truncate the long messages and ignore the calls above the limit of a run', async () => {
      await run(`
        console.info('x'.repeat(50000), 'end');
        console.info('y'.repeat(10000));
        for (let i = 0; i < 5000; i++) { console.info(i); }
      `);
      const logs = logsOf('info');
      assert.strictEqual(logs[0], 'x'.repeat(10_000) + '... (truncated)');
      assert.strictEqual(logs[1], 'y'.repeat(10_000));
      assert.strictEqual(logs.length, 1_001);
      assert.strictEqual(logs.at(-1), 'Too many console.info calls, the next ones of this run are ignored');

      // The limit is the one of a run
      await run(`console.info('next run')`);
      assert.strictEqual(logsOf('info').at(-1), 'next run');
    });

    it('should still log the warnings and errors after many debug logs', async () => {
      await run(`
        for (let i = 0; i < 1500; i++) { console.log(i); console.debug(i); console.trace(i); }
        console.info('done');
        console.warn('warning');
        console.error('invalid batch');
      `);
      assert.deepStrictEqual(logsOf('info'), ['done']);
      assert.deepStrictEqual(logsOf('warn'), ['warning']);
      assert.deepStrictEqual(logsOf('error'), ['invalid batch']);
    });

    it('should keep the limits when the transformer replaces the built-in functions', async () => {
      await run(`
        const long = 'x'.repeat(50000);
        String.prototype.slice = () => long;
        Reflect.apply = () => long;
        Function.prototype.call = Function.prototype.apply = () => long;
        Array.prototype[Symbol.iterator] = function* () { yield long; };
        Object.prototype.toString = () => long;
        globalThis.String = () => long;
        console.info('text', {});
      `);
      const logs = logsOf('info');
      assert.strictEqual(logs.length, 1);
      assert.strictEqual(logs[0], 'text ' + 'x'.repeat(9_995) + '... (truncated)');
    });

    it('should not give the transformer access to the functions of OIBus', async () => {
      const result = await sandboxService.execute(
        '',
        { source: 'test' },
        'log.txt',
        {
          language: 'javascript',
          customCode: `
            function transform() {
              const found = Object.getOwnPropertyNames(globalThis).filter(name => /^(_(trace|debug|log|info|warn|error)|\\$\\d|send)$/.test(name));
              // The functions calling this one, as given by the stack trace
              Error.prepareStackTrace = (_error, callSites) => callSites;
              let callers;
              console.log({ toString() { callers = new Error().stack.map(site => site.getFunction()); return ''; } });
              const reachable = callers.filter(caller => typeof caller === 'function').map(caller => caller.name);
              let args;
              try { args = String(console.log.arguments); } catch (e) { args = e.name; }
              return { data: { found, reachable, args } };
            }
          `,
          timeout: 5000
        } as CustomTransformer,
        {},
        logger
      );
      const { found, reachable, args } = JSON.parse(result.output as string);
      assert.deepStrictEqual(found, []);
      // Neither the console functions nor "send" are given
      assert.ok(!reachable.some((name: string) => ['send', 'format', 'createLog'].includes(name)), reachable.join());
      assert.strictEqual(args, 'TypeError');
    });
  });

  describe('Execution (Error Handling)', () => {
    it('should catch syntax errors', async () => {
      const transformer = buildTransformer(`this is not valid javascript !!!`, 5000);

      await assert.rejects(async () => sandboxService.execute('', source, 'syntax-err.txt', transformer, {}, logger), /\[RUNTIME_ERROR\]/);
    });

    it('should throw if the code does not export a transform function (ReferenceError)', async () => {
      // Forgot to name it transform
      const transformer = buildTransformer(`const myFunc = () => { return { data: 'ok' }; };`, 5000);

      await assert.rejects(
        async () => sandboxService.execute('', source, 'no-fn.txt', transformer, {}, logger),
        /\[RUNTIME_ERROR\].*Custom code execution failed: transform is not defined/
      );
    });

    it('should kill the isolate and throw a timeout error on infinite loops', async () => {
      const transformer = buildTransformer(
        `
          function transform() {
            while(true) {}
          }
        `,
        100
      );

      await assert.rejects(async () => sandboxService.execute('', source, 'timeout.txt', transformer, {}, logger), /\[TIMEOUT_ERROR\]/);
    });

    it('should stop a transform whose promise never settles after its timeout and dispose of its isolate', async () => {
      const transformer = buildTransformer(
        `
          async function transform() {
            await new Promise(() => {});
          }
        `,
        100
      );

      const startTime = Date.now();
      await assert.rejects(
        async () => sandboxService.execute('', source, 'never-settles.txt', transformer, {}, logger),
        new Error('[TIMEOUT_ERROR] Custom code execution failed: Script execution timed out after 100 ms')
      );

      assert.ok(Date.now() - startTime < 2000, 'Expected the run to stop soon after its timeout');
      // The metrics are logged only for an isolate still alive at the end of the run: the deadline disposed of it
      assert.ok(!hasMetricsLog(logger), 'Expected no "Sandbox Execution Metrics" trace log for a disposed isolate');
    });

    it('should cap a timeout longer than a Node.js timer allows', async () => {
      // Uncapped, the timer would fire after 1 ms, before the end of the transform
      const transformer = buildTransformer(
        `function transform() { const end = Date.now() + 20; while (Date.now() < end) {} return { data: 'ok', filename: 'long.txt' }; }`,
        3_000_000_000
      );

      const result = await sandboxService.execute('', source, 'long-timeout.txt', transformer, {}, logger);
      assert.strictEqual(result.output, 'ok');
    });

    it('should run more transforms than MAX_CONCURRENT_RUNS, each in turn', async () => {
      const transformer = buildTransformer(`function transform(content) { return { data: content, filename: 'turn.txt' }; }`, 5000);

      const results = await Promise.all(
        Array.from({ length: 2 * MAX_CONCURRENT_RUNS + 1 }, (_, i) =>
          sandboxService.execute(`content ${i}`, source, `turn-${i}.txt`, transformer, {}, logger)
        )
      );

      assert.deepStrictEqual(
        results.map(result => result.output),
        Array.from({ length: 2 * MAX_CONCURRENT_RUNS + 1 }, (_, i) => `content ${i}`)
      );
    });

    it('should give the slot of a timed-out run to a run waiting its turn', async () => {
      const neverSettles = buildTransformer(`async function transform() { await new Promise(() => {}); }`, 100);
      const quick = buildTransformer(`function transform() { return { data: 'ok', filename: 'quick.txt' }; }`, 5000);
      const settled: Array<string> = [];

      const timedOutRuns = Array.from({ length: MAX_CONCURRENT_RUNS }, (_, i) =>
        assert
          .rejects(sandboxService.execute('', source, `stuck-${i}.txt`, neverSettles, {}, logger), /\[TIMEOUT_ERROR\]/)
          .then(() => settled.push(`stuck-${i}`))
      );
      const waitingRun = sandboxService.execute('', source, 'quick.txt', quick, {}, logger).then(result => {
        settled.push('quick');
        return result;
      });

      await Promise.all(timedOutRuns);
      assert.strictEqual((await waitingRun).output, 'ok');
      assert.ok(settled.indexOf('quick') > 0, 'Expected the waiting run to start after a timed-out run');
    });

    it('should return the result of a transform that settles before its timeout', async () => {
      const transformer = buildTransformer(
        `
          async function transform(content) {
            await Promise.resolve();
            return { data: content.toUpperCase(), filename: 'async.txt' };
          }
        `,
        5000
      );

      const result = await sandboxService.execute('async', source, 'async.txt', transformer, {}, logger);
      assert.strictEqual(result.output, 'ASYNC');
    });

    it('should map sandbox console.log to the host logger', async () => {
      const transformer = buildTransformer(
        `
          function transform() {
            console.trace('This is a trace from the sandbox');
            console.debug('This is a debug from the sandbox');
            console.log('This is a log from the sandbox');
            console.info('This is an info from the sandbox');
            console.warn('This is a warning from the sandbox');
            console.error('This is an error from the sandbox');
            return { data: 'ok' };
          }
        `,
        5000
      );

      await sandboxService.execute('', source, 'log.txt', transformer, {}, logger);

      assert.ok(
        logger.trace.mock.calls.some(c => c.arguments[0] === 'CUSTOM TRANSFORMER: This is a trace from the sandbox'),
        'Expected trace log from sandbox'
      );
      assert.ok(
        logger.debug.mock.calls.some(c => c.arguments[0] === 'CUSTOM TRANSFORMER: This is a debug from the sandbox'),
        'Expected debug log from sandbox'
      );
      assert.ok(
        logger.debug.mock.calls.some(c => c.arguments[0] === 'CUSTOM TRANSFORMER: This is a log from the sandbox'),
        'Expected log (debug) from sandbox'
      );
      assert.ok(
        logger.info.mock.calls.some(c => c.arguments[0] === 'CUSTOM TRANSFORMER: This is an info from the sandbox'),
        'Expected info log from sandbox'
      );
      assert.ok(
        logger.warn.mock.calls.some(c => c.arguments[0] === 'CUSTOM TRANSFORMER: This is a warning from the sandbox'),
        'Expected warn log from sandbox'
      );
      assert.ok(
        logger.error.mock.calls.some(c => c.arguments[0] === 'CUSTOM TRANSFORMER: This is an error from the sandbox'),
        'Expected error log from sandbox'
      );
    });

    it('should throw an error when requiring unauthorized modules', async () => {
      const transformer = buildTransformer(
        `
          const fs = require('fs'); // Unauthorized module
          function transform() { return { data: "ok" }; }
        `,
        5000
      );

      await assert.rejects(
        async () => sandboxService.execute('', source, 'err.txt', transformer, {}, logger),
        /Module "fs" is not allowed/
      );
    });

    it('should throw an error when the transform function returns an invalid shape', async () => {
      const transformer = buildTransformer(
        `
          function transform() {
            return { wrongKey: "missing data property" };
          }
        `,
        5000
      );

      await assert.rejects(
        async () => sandboxService.execute('', source, 'err.txt', transformer, {}, logger),
        /Transform function returned an invalid or empty result/
      );
    });

    it('should JSON-serialize non-string data returned by the transform', async () => {
      const transformer = buildTransformer(`function transform() { return { data: [{ a: 1 }, { b: 2 }], filename: 'out.json' }; }`, 5000);

      const result = await sandboxService.execute('', source, 'arr.txt', transformer, {}, logger);
      assert.strictEqual(typeof result.output, 'string');
      assert.deepStrictEqual(JSON.parse(result.output as string), [{ a: 1 }, { b: 2 }]);
    });

    it('should fail with a clear error when data cannot be serialized to a string (function)', async () => {
      const transformer = buildTransformer(`function transform() { return { data: function () {}, filename: 'out.json' }; }`, 5000);

      await assert.rejects(
        async () => sandboxService.execute('', source, 'fn.txt', transformer, {}, logger),
        /could not be serialized to a string/
      );
    });

    it('should write a Uint8Array data as raw bytes (binary output)', async () => {
      const transformer = buildTransformer(
        `function transform() { return { data: new Uint8Array([72, 105, 0, 255]), filename: 'out.bin' }; }`,
        5000
      );

      const result = await sandboxService.execute('', source, 'bin.txt', transformer, {}, logger);
      assert.deepStrictEqual([...Buffer.from(result.output as ArrayBuffer)], [72, 105, 0, 255]);
    });

    it('should preserve the exact bytes of a non-uint8 typed array', async () => {
      // Int16Array([256, 1]) little-endian bytes: 256 -> [0,1], 1 -> [1,0]
      const transformer = buildTransformer(
        `function transform() { return { data: new Int16Array([256, 1]), filename: 'out.bin' }; }`,
        5000
      );

      const result = await sandboxService.execute('', source, 'bin.txt', transformer, {}, logger);
      assert.deepStrictEqual([...Buffer.from(result.output as ArrayBuffer)], [0, 1, 1, 0]);
    });

    it('should write an ArrayBuffer data as raw bytes', async () => {
      const transformer = buildTransformer(
        `function transform() { return { data: new Uint8Array([1, 2, 3]).buffer, filename: 'out.bin' }; }`,
        5000
      );

      const result = await sandboxService.execute('', source, 'bin.txt', transformer, {}, logger);
      assert.deepStrictEqual([...Buffer.from(result.output as ArrayBuffer)], [1, 2, 3]);
    });

    it('should fail with a clear error when data is a circular structure', async () => {
      const transformer = buildTransformer(
        `function transform() { const o = {}; o.self = o; return { data: o, filename: 'out.json' }; }`,
        5000
      );

      await assert.rejects(async () => sandboxService.execute('', source, 'circular.txt', transformer, {}, logger), /\[RUNTIME_ERROR\]/);
    });

    it('should throw if the code does not export a transform function (non-function value)', async () => {
      const transformer = buildTransformer(`var transform = "I am a string, not a function!";`, 5000);

      await assert.rejects(
        async () => sandboxService.execute('', source, 'err.txt', transformer, {}, logger),
        /Custom code must export a "transform" function/
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Suite: mocked typescript whose transpileModule throws (the real one reports syntax errors as diagnostics
// instead of throwing). Uses the real isolated-vm, like the main suite.
// ---------------------------------------------------------------------------
describe('SandboxService - TypeScript compilation error', () => {
  let SandboxService: typeof SandboxServiceClass;
  let sandboxService: SandboxServiceClass;
  const realTypescript: unknown = nodeRequire('typescript');

  before(() => {
    mockModule(nodeRequire, 'typescript', {
      ...(realTypescript as object),
      transpileModule: () => {
        throw new Error('Unexpected token');
      }
    });
    SandboxService = reloadModule<{ default: typeof SandboxServiceClass }>(nodeRequire, './sandbox.service').default;
  });

  after(() => {
    mockModule(nodeRequire, 'typescript', realTypescript);
  });

  beforeEach(() => {
    mock.method(fs, 'readFileSync', fakeReadFileSync);
    sandboxService = new SandboxService();
  });

  it('should catch TypeScript transpilation errors and map them to SYNTAX_ERROR', async () => {
    const transformer = buildTransformer(`function transform() { const a = ; }`, undefined, 'typescript');

    await assert.rejects(
      async () => sandboxService.execute('', source, 'ts-err.txt', transformer, {}, logger),
      new Error('[SYNTAX_ERROR] Custom code execution failed: TypeScript compilation failed: Unexpected token')
    );
  });
});

// ---------------------------------------------------------------------------
// Suite: mocked isolated-vm whose createContext fails — context stays null (no context.release())
// ---------------------------------------------------------------------------
describe('SandboxService - failing createContext', () => {
  let SandboxService: typeof SandboxServiceClass;
  let sandboxService: SandboxServiceClass;
  let getHeapStatisticsSync: () => unknown;
  let createContextError: Error;
  let isDisposed: boolean;
  let dispose: ReturnType<typeof mock.fn>;

  before(() => {
    Object.assign(isolatedVmExports.default, {
      Isolate: mockIsolateClass(() =>
        createMock<ivm.Isolate>({
          createContext: async () => {
            throw createContextError;
          },
          isDisposed,
          dispose: () => dispose(),
          cpuTime: BigInt(0),
          getHeapStatisticsSync: () => getHeapStatisticsSync()
        })
      )
    });
    mockModule(nodeRequire, 'isolated-vm', isolatedVmExports);
    SandboxService = reloadModule<{ default: typeof SandboxServiceClass }>(nodeRequire, './sandbox.service').default;
  });

  beforeEach(() => {
    getHeapStatisticsSync = () => ({ used_heap_size: 0 });
    createContextError = new Error('createContext failed');
    isDisposed = false;
    dispose = mock.fn();
    sandboxService = new SandboxService();
  });

  it('should skip context.release() when context is null', async () => {
    const transformer = buildTransformer('function transform() {}');

    await assert.rejects(
      async () => sandboxService.execute('', source, 'null-ctx.txt', transformer, {}, logger),
      /\[RUNTIME_ERROR\] Custom code execution failed: createContext failed/
    );
  });

  it('should silently ignore getHeapStatisticsSync failures in the metrics block', async () => {
    getHeapStatisticsSync = () => {
      throw new Error('heap stats failed');
    };
    const transformer = buildTransformer('function transform() {}');

    await assert.rejects(
      async () => sandboxService.execute('', source, 'heap-fail.txt', transformer, {}, logger),
      /\[RUNTIME_ERROR\] Custom code execution failed: createContext failed/
    );

    assert.ok(!hasMetricsLog(logger), 'Expected no "Sandbox Execution Metrics" trace log when heap stats fail');
  });

  // A real out-of-memory is simulated: when an isolate hits its memory limit, isolated-vm keeps tearing it down on a
  // background thread after the error, and a process exiting meanwhile (like the test runner after its last test)
  // aborts with "Assertion failed: (environment != nullptr)".
  it('should map an isolate killed by its memory limit to MEMORY_LIMIT_EXCEEDED, without disposing it again', async () => {
    // The error and the state of the isolate as isolated-vm leaves them
    createContextError = new Error('Isolate was disposed during execution due to memory limit');
    isDisposed = true;
    const transformer = buildTransformer('function transform() {}');

    await assert.rejects(
      async () => sandboxService.execute('', source, 'oom.txt', transformer, {}, logger),
      new Error('[MEMORY_LIMIT_EXCEEDED] Custom code execution failed: Isolate was disposed during execution due to memory limit')
    );

    assert.strictEqual(dispose.mock.callCount(), 0);
    assert.ok(!hasMetricsLog(logger), 'Expected no "Sandbox Execution Metrics" trace log for a disposed isolate');
  });
});

// ---------------------------------------------------------------------------
// Suite: mocked isolated-vm whose createContext waits for the test — counts the isolates running at once
// ---------------------------------------------------------------------------
describe('SandboxService - concurrent runs', () => {
  let SandboxService: typeof SandboxServiceClass;
  let sandboxService: SandboxServiceClass;
  // The pending createContext() of each isolate created, in order, and the options of each isolate
  let createContexts: Array<{ reject: (error: Error) => void }>;
  let isolateOptions: Array<ivm.IsolateOptions | undefined>;

  const flush = () => new Promise(resolve => setImmediate(resolve));

  before(() => {
    Object.assign(isolatedVmExports.default, {
      Isolate: mockIsolateClass(options => {
        isolateOptions.push(options);
        return createMock<ivm.Isolate>({
          createContext: () => new Promise((_resolve, reject) => createContexts.push({ reject })),
          isDisposed: false,
          cpuTime: BigInt(0),
          getHeapStatisticsSync: () => ({ used_heap_size: 0 })
        });
      })
    });
    mockModule(nodeRequire, 'isolated-vm', isolatedVmExports);
    SandboxService = reloadModule<{ default: typeof SandboxServiceClass }>(nodeRequire, './sandbox.service').default;
  });

  beforeEach(() => {
    createContexts = [];
    isolateOptions = [];
    sandboxService = new SandboxService();
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('should run at most MAX_CONCURRENT_RUNS transforms at once, the others in turn when a run fails', async () => {
    const runs = Array.from({ length: MAX_CONCURRENT_RUNS + 2 }, (_, i) =>
      assert.rejects(
        sandboxService.execute('', source, `file-${i}.txt`, buildTransformer(`function transform() {}`), {}, logger),
        new Error(`[RUNTIME_ERROR] Custom code execution failed: failure ${i}`)
      )
    );

    await flush();
    assert.strictEqual(createContexts.length, MAX_CONCURRENT_RUNS);

    createContexts[0].reject(new Error('failure 0'));
    await flush();
    assert.strictEqual(createContexts.length, MAX_CONCURRENT_RUNS + 1);

    for (let i = 1; i < MAX_CONCURRENT_RUNS + 2; i++) {
      createContexts[i].reject(new Error(`failure ${i}`));
      await flush();
    }
    await Promise.all(runs);
    assert.strictEqual(createContexts.length, MAX_CONCURRENT_RUNS + 2);

    // Every slot is free again
    const nextRuns = Array.from({ length: MAX_CONCURRENT_RUNS }, () =>
      assert.rejects(sandboxService.execute('', source, 'next.txt', buildTransformer(`function transform() {}`), {}, logger))
    );
    await flush();
    assert.strictEqual(createContexts.length, 2 * MAX_CONCURRENT_RUNS + 2);
    createContexts.slice(MAX_CONCURRENT_RUNS + 2).forEach(createContext => createContext.reject(new Error('failure')));
    await Promise.all(nextRuns);
  });

  it('should start with the default limits', () => {
    assert.strictEqual(sandboxService.maxConcurrentRuns, DEFAULT_TRANSFORMATION_SETTINGS.maxConcurrentCustomTransformers);
    assert.strictEqual(sandboxService.memoryLimit, DEFAULT_TRANSFORMATION_SETTINGS.customTransformerMemory);
  });

  it('should give each isolate the memory set, from the next run on', async () => {
    const first = assert.rejects(sandboxService.execute('', source, 'first.txt', buildTransformer(`function transform() {}`), {}, logger));
    await flush();
    sandboxService.setLimits(MAX_CONCURRENT_RUNS, 64);
    const second = assert.rejects(
      sandboxService.execute('', source, 'second.txt', buildTransformer(`function transform() {}`), {}, logger)
    );
    await flush();

    assert.deepStrictEqual(
      isolateOptions.map(options => options?.memoryLimit),
      [DEFAULT_TRANSFORMATION_SETTINGS.customTransformerMemory, 64]
    );
    createContexts.forEach(createContext => createContext.reject(new Error('failure')));
    await Promise.all([first, second]);
  });

  it('should run as many transforms at once as set, a higher number starting the runs waiting at once', async () => {
    sandboxService.setLimits(1, 256);
    const runs = Array.from({ length: 3 }, (_, i) =>
      assert.rejects(sandboxService.execute('', source, `file-${i}.txt`, buildTransformer(`function transform() {}`), {}, logger))
    );
    await flush();
    assert.strictEqual(createContexts.length, 1);

    sandboxService.setLimits(2, 256);
    await flush();
    assert.strictEqual(sandboxService.maxConcurrentRuns, 2);
    assert.strictEqual(createContexts.length, 2);

    createContexts[0].reject(new Error('failure'));
    await flush();
    assert.strictEqual(createContexts.length, 3);
    createContexts.slice(1).forEach(createContext => createContext.reject(new Error('failure')));
    await Promise.all(runs);
  });

  it('should let the runs going on finish when the number of runs is lowered', async () => {
    const runs = Array.from({ length: MAX_CONCURRENT_RUNS + 1 }, (_, i) =>
      assert.rejects(sandboxService.execute('', source, `file-${i}.txt`, buildTransformer(`function transform() {}`), {}, logger))
    );
    await flush();
    assert.strictEqual(createContexts.length, MAX_CONCURRENT_RUNS);

    sandboxService.setLimits(1, 256);
    // The runs going on finish, the one waiting starts once a single one is left
    for (let i = 0; i < MAX_CONCURRENT_RUNS - 1; i++) {
      createContexts[i].reject(new Error('failure'));
      await flush();
      assert.strictEqual(createContexts.length, MAX_CONCURRENT_RUNS);
    }
    createContexts[MAX_CONCURRENT_RUNS - 1].reject(new Error('failure'));
    await flush();
    assert.strictEqual(createContexts.length, MAX_CONCURRENT_RUNS + 1);
    createContexts[MAX_CONCURRENT_RUNS].reject(new Error('failure'));
    await Promise.all(runs);
  });

  it('should log a run waiting for long, with the transformers running', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const runs = Array.from({ length: MAX_CONCURRENT_RUNS + 1 }, (_, i) =>
      assert.rejects(
        sandboxService.execute(
          '',
          source,
          `file-${i}.txt`,
          { ...buildTransformer(`function transform() {}`), name: `transformer ${i}` },
          {},
          logger
        )
      )
    );
    await flush();

    mock.timers.tick(LONG_WAIT_MS - 1);
    assert.strictEqual(logger.warn.mock.callCount(), 0);
    mock.timers.tick(1);
    const running = Array.from({ length: MAX_CONCURRENT_RUNS }, (_, i) => `"transformer ${i}" (running for ${LONG_WAIT_MS / 1000} s)`);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
      `Custom transformer "transformer ${MAX_CONCURRENT_RUNS}" has been waiting for ${LONG_WAIT_MS / 1000} s to transform file-${MAX_CONCURRENT_RUNS}.txt: ` +
        `${MAX_CONCURRENT_RUNS} custom transformers run at most at once, and ${running.join(', ')} are running`
    ]);

    createContexts.forEach(createContext => createContext.reject(new Error('failure')));
    await flush();
    createContexts[MAX_CONCURRENT_RUNS].reject(new Error('failure'));
    await Promise.all(runs);
    assert.strictEqual(logger.warn.mock.callCount(), 1);
  });

  it('should not log a run that gets its turn before waiting for long', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const runs = Array.from({ length: MAX_CONCURRENT_RUNS + 1 }, (_, i) =>
      assert.rejects(sandboxService.execute('', source, `file-${i}.txt`, buildTransformer(`function transform() {}`), {}, logger))
    );
    await flush();

    createContexts[0].reject(new Error('failure'));
    await flush();
    mock.timers.tick(LONG_WAIT_MS);
    createContexts.slice(1).forEach(createContext => createContext.reject(new Error('failure')));
    await Promise.all(runs);
    assert.strictEqual(logger.warn.mock.callCount(), 0);
  });

  it('should not start a long wait timer for a run getting a free slot', async () => {
    const setTimeoutMock = mock.method(global, 'setTimeout');
    const run = assert.rejects(sandboxService.execute('', source, 'file.txt', buildTransformer(`function transform() {}`), {}, logger));
    await flush();
    const longWaitTimers = setTimeoutMock.mock.calls.filter(call => call.arguments[1] === LONG_WAIT_MS).length;
    createContexts[0].reject(new Error('failure'));
    await run;
    setTimeoutMock.mock.restore();
    assert.strictEqual(longWaitTimers, 0);
  });
});

// ---------------------------------------------------------------------------
// Suite: the real exported singleton, built at module-load time with the real
// luxon / jsonpath-plus / papaparse library files (no mocking at all).
// ---------------------------------------------------------------------------
describe('SandboxService - real exported singleton', () => {
  it('should execute a transform with the real, production sandboxService singleton', async () => {
    const transformer = buildTransformer(
      `
        const { DateTime } = require('luxon');
        function transform(content) {
          return { data: { valid: DateTime.fromISO(content).isValid }, filename: 'real.json' };
        }
      `,
      5000
    );

    const result = await realSandboxService.execute('2026-01-01', source, 'real.txt', transformer, {}, logger);

    const parsed = JSON.parse(result.output as string);
    assert.strictEqual(parsed.valid, true);
    assert.strictEqual(result.metadata.contentFile, 'real.json');
  });
});

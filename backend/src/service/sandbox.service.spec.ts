import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { mockModule, reloadModule } from '../tests/utils/test-utils';
import type { CustomTransformer } from '../model/transformer.model';
import type { CacheMetadataSource } from '../../shared/model/engine.model';
import type SandboxServiceClass from './sandbox.service';
// Real, unmocked singleton export - every other suite in this file only ever exercises `SandboxService`
// (the class) via a reloaded module with `fs`/`./utils` mocked, so the real `sandboxService` singleton
// created at module-load time (with the real luxon/jsonpath-plus/papaparse files) is otherwise never
// actually instantiated/used by any test in the codebase (production code always imports it through a
// module that gets mocked in its own spec).
import { sandboxService as realSandboxService } from './sandbox.service';

const nodeRequire = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Shared readFileSync mock implementation (luxon / jsonpath-plus / papaparse)
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Main suite — uses the real isolated-vm, only ./utils and node:fs are mocked
// ---------------------------------------------------------------------------
describe('SandboxService', () => {
  let SandboxService: typeof SandboxServiceClass;
  let sandboxService: SandboxServiceClass;

  const logger = new PinoLogger();

  const utilsExports = {
    __esModule: true,
    resolveBypassingExports: mock.fn((pkgName: string, subPath: string) => `/mock/path/${pkgName}/${subPath}`)
  };

  before(() => {
    mockModule(nodeRequire, './utils', utilsExports);
    SandboxService = reloadModule<{ default: typeof SandboxServiceClass }>(nodeRequire, './sandbox.service').default;
  });

  beforeEach(() => {
    mock.method(fs, 'readFileSync', fakeReadFileSync);
    utilsExports.resolveBypassingExports.mock.resetCalls();
    logger.trace.mock.resetCalls();
    logger.debug.mock.resetCalls();
    logger.info.mock.resetCalls();
    logger.warn.mock.resetCalls();
    logger.error.mock.resetCalls();
    sandboxService = new SandboxService();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  describe('Initialization', () => {
    it('should log snapshot created successfully on first execute', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { return { data: 'ok' }; }`
      } as CustomTransformer;

      await sandboxService.execute('', { source: 'test' }, 'file', transformer, {}, logger);
      const infoMessages: Array<string> = logger.info.mock.calls.map(c => String(c.arguments[0]));
      assert.ok(
        infoMessages.some(m => m.includes('Sandbox snapshot created successfully')),
        'Expected info log containing "Sandbox snapshot created successfully"'
      );
    });

    it('should only log the init message once across multiple executions', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { return { data: 'ok' }; }`
      } as CustomTransformer;

      await sandboxService.execute('', { source: 'test' }, 'file1', transformer, {}, logger);
      await sandboxService.execute('', { source: 'test' }, 'file2', transformer, {}, logger);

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

      const dummyTransformer = { customCode: '', language: 'javascript' } as CustomTransformer;

      await assert.rejects(
        async () => brokenService.execute('test', { source: 'test' }, 'file.txt', dummyTransformer, {}, logger),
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
    const defaultSource: CacheMetadataSource = { source: 'test' };

    it('should execute basic Javascript successfully', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          function transform(content, source, filename, options) {
            return {
              data: { originalContent: content, passedOption: options.myVar },
              filename: 'out_' + filename,
              numberOfElement: 1
            };
          }
        `,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('hello world', defaultSource, 'test.txt', transformer, { myVar: 42 }, logger);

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
      const transformer = {
        language: 'javascript',
        customCode: `
          function transform(content, source, filename, options) {
            return { data: 'ok', filename: { unexpected: 'json', value: [1, 2, 3] }, numberOfElement: 'not-a-number' };
          }
        `,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('payload', defaultSource, 'fallback.json', transformer, {}, logger);

      assert.strictEqual(typeof result.metadata.contentFile, 'string');
      assert.strictEqual(result.metadata.contentFile, 'fallback.json');
      assert.strictEqual(result.metadata.numberOfElement, 0);
    });

    it('should transpile and execute Typescript successfully', async () => {
      const transformer = {
        language: 'typescript',
        customCode: `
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
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute(
        JSON.stringify({ message: 'typescript works' }),
        defaultSource,
        'test.txt',
        transformer,
        {},
        logger
      );
      const parsedOutput = JSON.parse(result.output as string);
      assert.strictEqual(parsedOutput.response, 'TYPESCRIPT WORKS');
    });

    it('should use the transpilation cache on repeated executions of the same TypeScript transformer', async () => {
      const transformer = {
        language: 'typescript',
        customCode: `
          export default function transform(content: string): unknown {
            return { data: content, filename: 'cached.json' };
          }
        `
      } as CustomTransformer;

      const result1 = await sandboxService.execute('first', defaultSource, 'f1.txt', transformer, {}, logger);
      const result2 = await sandboxService.execute('second', defaultSource, 'f2.txt', transformer, {}, logger);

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
      const transformer = {
        language: 'javascript',
        customCode: `
          const { DateTime } = require('luxon');
          function transform(content) {
            const dt = DateTime.fromISO(content);
            return { data: { year: dt.year }, filename: 'out.json' };
          }
        `,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('2026-01-01', defaultSource, 'test.txt', transformer, {}, logger);
      assert.strictEqual(JSON.parse(result.output as string).year, 2026);
    });

    it('should successfully require and use JSONPath-Plus', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          const { JSONPath } = require('jsonpath-plus');
          function transform() {
            const results = JSONPath({ path: '$.store.book[*].author', json: {} });
            return { data: results, filename: 'out.json' };
          }
        `,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('{}', defaultSource, 'test.txt', transformer, {}, logger);
      assert.deepStrictEqual(JSON.parse(result.output as string), ['Nigel Rees', 'Evelyn Waugh']);
    });

    it('should successfully require and use PapaParse', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          const Papa = require('papaparse');
          function transform() {
            const result = Papa.parse('name,age');
            return { data: result.data, filename: 'out.json' };
          }
        `,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('', defaultSource, 'test.txt', transformer, {}, logger);
      assert.deepStrictEqual(JSON.parse(result.output as string), [
        { name: 'Alice', age: '30' },
        { name: 'Bob', age: '25' }
      ]);
    });

    it('should log execution metrics on success', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { return { data: 'ok', filename: 'f.json' }; }`,
        timeout: 5000
      } as CustomTransformer;

      await sandboxService.execute('', defaultSource, 'metrics.txt', transformer, {}, logger);

      const hasMetricsLog = logger.trace.mock.calls.some(
        c =>
          c.arguments[0] !== null &&
          typeof c.arguments[0] === 'object' &&
          String((c.arguments[0] as Record<string, unknown>).msg).includes('Sandbox Execution Metrics')
      );
      assert.ok(hasMetricsLog, 'Expected a trace log with "Sandbox Execution Metrics"');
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
    const defaultSource: CacheMetadataSource = { source: 'test' };

    it('should catch syntax errors', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `this is not valid javascript !!!`,
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'syntax-err.txt', transformer, {}, logger),
        /\[RUNTIME_ERROR\]/
      );
    });

    it('should throw if the code does not export a transform function (ReferenceError)', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `const myFunc = () => { return { data: 'ok' }; };`, // Forgot to name it transform
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'no-fn.txt', transformer, {}, logger),
        /\[RUNTIME_ERROR\].*Custom code execution failed: transform is not defined/
      );
    });

    it('should kill the isolate and throw a timeout error on infinite loops', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          function transform() {
            while(true) {}
          }
        `,
        timeout: 100
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'timeout.txt', transformer, {}, logger),
        /\[TIMEOUT_ERROR\]/
      );
    });

    it('should map sandbox console.log to the host logger', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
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
        timeout: 5000
      } as CustomTransformer;

      await sandboxService.execute('', defaultSource, 'log.txt', transformer, {}, logger);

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
      const transformer = {
        language: 'javascript',
        customCode: `
          const fs = require('fs'); // Unauthorized module
          function transform() { return { data: "ok" }; }
        `,
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'err.txt', transformer, {}, logger),
        /Module "fs" is not allowed/
      );
    });

    it('should throw an error when the transform function returns an invalid shape', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          function transform() {
            return { wrongKey: "missing data property" };
          }
        `,
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'err.txt', transformer, {}, logger),
        /Transform function returned an invalid or empty result/
      );
    });

    it('should JSON-serialize non-string data returned by the transform', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { return { data: [{ a: 1 }, { b: 2 }], filename: 'out.json' }; }`,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('', defaultSource, 'arr.txt', transformer, {}, logger);
      assert.strictEqual(typeof result.output, 'string');
      assert.deepStrictEqual(JSON.parse(result.output as string), [{ a: 1 }, { b: 2 }]);
    });

    it('should fail with a clear error when data cannot be serialized to a string (function)', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { return { data: function () {}, filename: 'out.json' }; }`,
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'fn.txt', transformer, {}, logger),
        /could not be serialized to a string/
      );
    });

    it('should write a Uint8Array data as raw bytes (binary output)', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { return { data: new Uint8Array([72, 105, 0, 255]), filename: 'out.bin' }; }`,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('', defaultSource, 'bin.txt', transformer, {}, logger);
      assert.deepStrictEqual([...Buffer.from(result.output as ArrayBuffer)], [72, 105, 0, 255]);
    });

    it('should preserve the exact bytes of a non-uint8 typed array', async () => {
      const transformer = {
        language: 'javascript',
        // Int16Array([256, 1]) little-endian bytes: 256 -> [0,1], 1 -> [1,0]
        customCode: `function transform() { return { data: new Int16Array([256, 1]), filename: 'out.bin' }; }`,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('', defaultSource, 'bin.txt', transformer, {}, logger);
      assert.deepStrictEqual([...Buffer.from(result.output as ArrayBuffer)], [0, 1, 1, 0]);
    });

    it('should write an ArrayBuffer data as raw bytes', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { return { data: new Uint8Array([1, 2, 3]).buffer, filename: 'out.bin' }; }`,
        timeout: 5000
      } as CustomTransformer;

      const result = await sandboxService.execute('', defaultSource, 'bin.txt', transformer, {}, logger);
      assert.deepStrictEqual([...Buffer.from(result.output as ArrayBuffer)], [1, 2, 3]);
    });

    it('should fail with a clear error when data is a circular structure', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `function transform() { const o = {}; o.self = o; return { data: o, filename: 'out.json' }; }`,
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'circular.txt', transformer, {}, logger),
        /\[RUNTIME_ERROR\]/
      );
    });

    it('should catch out-of-memory errors and map them to MEMORY_LIMIT_EXCEEDED', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          function transform() {
            const hugeArray = [];
            // Intentionally crash the 256MB V8 heap
            while(true) {
              hugeArray.push(new Array(1000000).fill('memory leak'));
            }
          }
        `,
        // Large timeout so OOM always fires before the timer; 256MB heap exhausts in <5s
        timeout: 60000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'oom.txt', transformer, {}, logger),
        /\[MEMORY_LIMIT_EXCEEDED\]/
      );
    });

    it('should catch TypeScript transpilation errors and map them to SYNTAX_ERROR', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          function transform() {
            throw new Error('TypeScript compilation failed: Invalid syntax');
          }
        `,
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'ts-err.txt', transformer, {}, logger),
        /\[SYNTAX_ERROR\] Custom code execution failed: TypeScript compilation failed/
      );
    });

    it('should throw if the code does not export a transform function (non-function value)', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          var transform = "I am a string, not a function!";
        `,
        timeout: 5000
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'err.txt', transformer, {}, logger),
        /Custom code must export a "transform" function/
      );
    });

    it('should throw when transform is a non-function value (no timeout)', async () => {
      const transformer = {
        language: 'javascript',
        customCode: `
          var transform = "I am a string, not a function!";
        `
      } as CustomTransformer;

      await assert.rejects(
        async () => sandboxService.execute('', defaultSource, 'err.txt', transformer, {}, logger),
        /Custom code must export a "transform" function/
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Suite: failing heap stats — createContext fails AND getHeapStatisticsSync throws
// ---------------------------------------------------------------------------
describe('SandboxService - failing heap stats', () => {
  let SandboxService: typeof SandboxServiceClass;
  let sandboxService: SandboxServiceClass;

  const logger = new PinoLogger();

  const createContextMock = mock.fn(async () => {
    throw new Error('createContext failed');
  });
  const disposeMock = mock.fn();
  const getHeapStatisticsSync = mock.fn(() => {
    throw new Error('heap stats failed');
  });

  function MockIsolate() {
    return {
      createContext: createContextMock,
      isDisposed: false,
      dispose: disposeMock,
      cpuTime: BigInt(0),
      getHeapStatisticsSync
    };
  }

  const ivmExports = {
    __esModule: true,
    default: {
      Isolate: Object.assign(MockIsolate, { createSnapshot: mock.fn(() => ({})) }),
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      ExternalCopy: function () {},
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      Callback: function () {}
    }
  };

  const utilsExports = {
    __esModule: true,
    resolveBypassingExports: mock.fn()
  };

  before(() => {
    mockModule(nodeRequire, 'isolated-vm', ivmExports);
    mockModule(nodeRequire, './utils', utilsExports);
    SandboxService = reloadModule<{ default: typeof SandboxServiceClass }>(nodeRequire, './sandbox.service').default;
  });

  beforeEach(() => {
    createContextMock.mock.resetCalls();
    disposeMock.mock.resetCalls();
    logger.trace.mock.resetCalls();
    logger.debug.mock.resetCalls();
    logger.info.mock.resetCalls();
    logger.warn.mock.resetCalls();
    logger.error.mock.resetCalls();
    sandboxService = new SandboxService();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should silently ignore getHeapStatisticsSync failures in the metrics block', async () => {
    const transformer = { language: 'javascript', customCode: 'function transform() {}' } as CustomTransformer;

    await assert.rejects(
      async () => sandboxService.execute('', { source: 'test' }, 'heap-fail.txt', transformer, {}, logger),
      /\[RUNTIME_ERROR\] Custom code execution failed: createContext failed/
    );

    const hasMetricsLog = logger.trace.mock.calls.some(
      c =>
        c.arguments[0] !== null &&
        typeof c.arguments[0] === 'object' &&
        String((c.arguments[0] as Record<string, unknown>).msg).includes('Sandbox Execution Metrics')
    );
    assert.ok(!hasMetricsLog, 'Expected no "Sandbox Execution Metrics" trace log when heap stats fail');
  });
});

// ---------------------------------------------------------------------------
// Suite: createContext fails — context should remain null (no context.release())
// ---------------------------------------------------------------------------
describe('SandboxService - failing createContext', () => {
  let SandboxService: typeof SandboxServiceClass;
  let sandboxService: SandboxServiceClass;

  const logger = new PinoLogger();

  const createContextMock = mock.fn(async () => {
    throw new Error('createContext failed');
  });
  const disposeMock = mock.fn();
  const getHeapStatisticsSync = mock.fn(() => ({ used_heap_size: 0 }));

  function MockIsolate() {
    return {
      createContext: createContextMock,
      isDisposed: false,
      dispose: disposeMock,
      cpuTime: BigInt(0),
      getHeapStatisticsSync
    };
  }

  const ivmExports = {
    __esModule: true,
    default: {
      Isolate: Object.assign(MockIsolate, { createSnapshot: mock.fn(() => ({})) }),
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      ExternalCopy: function () {},
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      Callback: function () {}
    }
  };

  const utilsExports = {
    __esModule: true,
    resolveBypassingExports: mock.fn()
  };

  before(() => {
    mockModule(nodeRequire, 'isolated-vm', ivmExports);
    mockModule(nodeRequire, './utils', utilsExports);
    SandboxService = reloadModule<{ default: typeof SandboxServiceClass }>(nodeRequire, './sandbox.service').default;
  });

  beforeEach(() => {
    createContextMock.mock.resetCalls();
    disposeMock.mock.resetCalls();
    logger.trace.mock.resetCalls();
    logger.debug.mock.resetCalls();
    logger.info.mock.resetCalls();
    logger.warn.mock.resetCalls();
    logger.error.mock.resetCalls();
    sandboxService = new SandboxService();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should skip context.release() when context is null', async () => {
    const transformer = { language: 'javascript', customCode: 'function transform() {}' } as CustomTransformer;

    await assert.rejects(
      async () => sandboxService.execute('', { source: 'test' }, 'null-ctx.txt', transformer, {}, logger),
      /\[RUNTIME_ERROR\] Custom code execution failed: createContext failed/
    );
  });
});

// ---------------------------------------------------------------------------
// Suite: the real exported singleton, built at module-load time with the real
// luxon / jsonpath-plus / papaparse library files (no mocking at all).
// ---------------------------------------------------------------------------
describe('SandboxService - real exported singleton', () => {
  const logger = new PinoLogger();

  it('should execute a transform with the real, production sandboxService singleton', async () => {
    const transformer = {
      language: 'javascript',
      customCode: `
        const { DateTime } = require('luxon');
        function transform(content) {
          return { data: { valid: DateTime.fromISO(content).isValid }, filename: 'real.json' };
        }
      `,
      timeout: 5000
    } as CustomTransformer;

    const result = await realSandboxService.execute('2026-01-01', { source: 'test' }, 'real.txt', transformer, {}, logger);

    const parsed = JSON.parse(result.output as string);
    assert.strictEqual(parsed.valid, true);
    assert.strictEqual(result.metadata.contentFile, 'real.json');
  });
});

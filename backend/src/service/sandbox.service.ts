import * as fs from 'node:fs';

import ivm from 'isolated-vm';
import type * as TypeScript from 'typescript';

import type { CacheMetadata } from '../../shared/model/domain/engine.model';
import { DEFAULT_TRANSFORMATION_SETTINGS } from '../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import type { CustomTransformer } from '../model/transformer.model';
import { BoundedCache } from './bounded-cache';
import Semaphore from './semaphore';
import { resolveBypassingExports } from './utils';

const MAX_TRANSPILED_TRANSFORMERS = 100;
// Limits on what a run can log with each function of the console: the messages are written by the main thread, outside the
// timeout of the transformer
const MAX_LOGS = 1_000;
const MAX_LOG_LENGTH = 10_000;

type SandboxLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

/**
 * Defines the console of the custom transformers, inside the isolate. Each message is built there, within the memory and
 * time limits of the transformer, and only a string of limited length is sent to OIBus.
 *
 * The transformer runs in the same context, so it must not get hold of `send` ($0), nor change how this code works by
 * replacing the built-in functions: the ones needed are kept before the transformer runs, and strict mode hides the
 * functions from the stack traces.
 */
const CONSOLE_CODE = `
  'use strict';
  const send = $0;
  const maxLogs = $1;
  const maxLength = $2;
  const toText = String;
  const apply = Reflect.apply;
  const slice = String.prototype.slice;
  const objectToString = Object.prototype.toString;

  // Same text as Array.prototype.join, but never throws: logging must not make a transformer fail
  const format = value => {
    if (value === null || value === undefined) return '';
    try {
      return toText(value);
    } catch {
      try {
        return apply(objectToString, value, []);
      } catch {
        return '[object]';
      }
    }
  };

  // Each function has its own count: many debug logs must not hide an error
  const createLog = (name, level) => {
    let logs = 0;
    return (...args) => {
      if (logs > maxLogs) return;
      logs++;
      if (logs > maxLogs) {
        send(level, 'Too many console.' + name + ' calls, the next ones of this run are ignored');
        return;
      }
      let message = '';
      for (let i = 0; i < args.length && message.length <= maxLength; i++) {
        message += (i > 0 ? ' ' : '') + apply(slice, format(args[i]), [0, maxLength + 1]);
      }
      send(level, message.length > maxLength ? apply(slice, message, [0, maxLength]) + '... (truncated)' : message);
    };
  };

  global.console = {
    trace: createLog('trace', 'trace'),
    debug: createLog('debug', 'debug'),
    log: createLog('log', 'debug'),
    info: createLog('info', 'info'),
    warn: createLog('warn', 'warn'),
    error: createLog('error', 'error')
  };
`;

// Shape returned by the in-sandbox wrapper (see `wrappedCode`). The wrapper normalises whatever the
// custom transform returns into exactly this shape BEFORE it is copied out of the isolate:
//   - `data` is either a string (text/JSON, written UTF-8) or an ArrayBuffer (raw binary bytes),
//   - `filename` is always a string (it becomes `CacheMetadata.contentFile` → `lastContentSent`,
//     persisted to the metrics database),
//   - `numberOfElement` is always a number.
interface ResultOutput {
  data: string | ArrayBuffer;
  filename: string;
  numberOfElement: number;
}

// A run waiting longer than this for its turn is logged
export const LONG_WAIT_MS = 10_000;

// The longest delay of a Node.js timer: a longer one fires at once
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

interface RunningRun {
  transformerName: string;
  startTime: number;
}

/**
 * Settles as `run`, unless it is still pending after `timeout` ms: then rejects with a timeout error and disposes of the
 * isolate, which stops the code still running in it and abandons `run`.
 */
async function withDeadline<T>(isolate: ivm.Isolate, run: Promise<T>, timeout: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // Rejected before the disposal, so that the race reports the timeout and not the abandoned call
      reject(new Error(`Script execution timed out after ${timeout} ms`));
      if (!isolate.isDisposed) {
        isolate.dispose();
      }
    }, timeout);
  });
  try {
    return await Promise.race([run, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export default class SandboxService {
  private readonly snapshot: ivm.ExternalCopy<ArrayBuffer> | null = null;
  private readonly initMessage: { level: 'info' | 'error'; text: string };
  private initLogged = false;
  private readonly tsCache = new BoundedCache<string, string>(MAX_TRANSPILED_TRANSFORMERS);
  // The custom transformers running at once, and the memory of the isolate of each one, in MB: see `setLimits`
  private readonly runSlots = new Semaphore(DEFAULT_TRANSFORMATION_SETTINGS.maxConcurrentCustomTransformers);
  private _memoryLimit = DEFAULT_TRANSFORMATION_SETTINGS.customTransformerMemory;
  // The runs going on, named when a run waits for long
  private readonly runningRuns = new Set<RunningRun>();

  constructor() {
    try {
      const luxonSource = fs.readFileSync(resolveBypassingExports('luxon', 'build/global/luxon.min.js'), 'utf8');
      const jsonPathSource = fs.readFileSync(resolveBypassingExports('jsonpath-plus', 'dist/index-browser-umd.min.cjs'), 'utf8');
      const papaParseSource = fs.readFileSync(resolveBypassingExports('papaparse', 'papaparse.min.js'), 'utf8');

      // This script runs ONCE during service initialization to build the frozen heap.
      const snapshotSetupCode = `
        var window = this;
        var global = this;
        var globalThis = this;
        var self = this;

        // Load Luxon
        var module = { exports: {} };
        var exports = module.exports;
        ${luxonSource}
        global.luxon = module.exports.DateTime ? module.exports : (globalThis.luxon || window.luxon);

        // Load JSONPath-Plus
        module = { exports: {} };
        exports = module.exports;
        ${jsonPathSource}
        global.jsonpath = module.exports.JSONPath || module.exports || globalThis.JSONPath;

        // Load PapaParse
        module = { exports: {} };
        exports = module.exports;
        ${papaParseSource}
        global.papaparse = module.exports.parse ? module.exports : (globalThis.Papa || window.Papa);
      `;

      // We store the snapshot in memory to instantly clone new Isolates from it.
      this.snapshot = ivm.Isolate.createSnapshot([{ code: snapshotSetupCode }]);
      this.initMessage = { level: 'info', text: 'Sandbox snapshot created successfully.' };
    } catch (e) {
      this.initMessage = { level: 'error', text: `Could not load sandbox libraries or create snapshot: ${(e as Error).message}` };
      this.snapshot = null;
    }
  }

  /**
   * Set from the transformation settings of the engine: how many custom transformers run at once, and the memory of the
   * isolate of each one, in MB. They apply to the runs starting next: a lower number of runs lets the runs going on finish.
   */
  setLimits(maxConcurrentRuns: number, memoryLimit: number): void {
    this.runSlots.limit = maxConcurrentRuns;
    this._memoryLimit = memoryLimit;
  }

  /** The most custom transformers running at once */
  get maxConcurrentRuns(): number {
    return this.runSlots.limit;
  }

  /** The memory of the isolate of a custom transformer run, in MB */
  get memoryLimit(): number {
    return this._memoryLimit;
  }

  /**
   * Runs the transform of a custom transformer in a new isolate, once fewer than `maxConcurrentRuns` other runs are
   * going on: each isolate can take up to `memoryLimit`, and Norths and history queries transform their data at the same
   * time.
   */
  public async execute(
    stringContent: string,
    source: CacheMetadataSource,
    filename: string,
    transformer: CustomTransformer,
    options: object,
    logger: ILogger
  ): Promise<{ metadata: CacheMetadata; output: string | ArrayBuffer }> {
    if (!this.initLogged) {
      logger[this.initMessage.level](this.initMessage.text);
      this.initLogged = true;
    }
    const releaseRunSlot = await this.acquireRunSlot(transformer, filename, logger);
    const run: RunningRun = { transformerName: transformer.name, startTime: Date.now() };
    this.runningRuns.add(run);
    try {
      return await this.executeInIsolate(stringContent, source, filename, transformer, options, logger);
    } finally {
      this.runningRuns.delete(run);
      releaseRunSlot();
    }
  }

  /**
   * Waits for a free slot, in turn with the other runs waiting for one, and logs a run waiting for long
   */
  private async acquireRunSlot(transformer: CustomTransformer, filename: string, logger: ILogger): Promise<() => void> {
    if (this.runSlots.active < this.runSlots.limit) {
      // A free slot: given at once, nothing to wait for
      return this.runSlots.acquire();
    }
    const longWaitTimer = setTimeout(() => {
      const runningRuns = [...this.runningRuns]
        .map(run => `"${run.transformerName}" (running for ${Math.round((Date.now() - run.startTime) / 1000)} s)`)
        .join(', ');
      logger.warn(
        `Custom transformer "${transformer.name}" has been waiting for ${LONG_WAIT_MS / 1000} s to transform ${filename}: ` +
          `${this.runSlots.limit} custom transformers run at most at once, and ${runningRuns} are running`
      );
    }, LONG_WAIT_MS);
    try {
      return await this.runSlots.acquire();
    } finally {
      clearTimeout(longWaitTimer);
    }
  }

  private async executeInIsolate(
    stringContent: string,
    source: CacheMetadataSource,
    filename: string,
    transformer: CustomTransformer,
    options: object,
    logger: ILogger
  ): Promise<{ metadata: CacheMetadata; output: string | ArrayBuffer }> {
    const startTime = process.hrtime.bigint();
    const memoryLimitMb = this._memoryLimit;
    const timeout = Math.min(transformer.timeout, MAX_TIMEOUT_MS);

    const isolateOptions: ivm.IsolateOptions = { memoryLimit: memoryLimitMb };
    if (this.snapshot) {
      isolateOptions.snapshot = this.snapshot;
    }
    const isolate = new ivm.Isolate(isolateOptions);
    let context: ivm.Context | null = null;

    try {
      context = await isolate.createContext();
      const jail = context.global;

      // This cannot be snapshotted, so we do it at execution time. In "ignored" mode, the isolate does not wait for the log
      // to be written.
      const sendLog = new ivm.Callback((level: SandboxLogLevel, message: string) => logger[level](`CUSTOM TRANSFORMER: ${message}`), {
        ignored: true
      });
      await context.evalClosure(CONSOLE_CODE, [sendLog, MAX_LOGS, MAX_LOG_LENGTH]);

      let codeToExecute = transformer.customCode;
      if (transformer.language === 'typescript') {
        const cached = this.tsCache.get(transformer.customCode);
        if (cached !== undefined) {
          codeToExecute = cached;
        } else {
          // Loaded on first use only: the compiler is big, and most OIBus never run a TypeScript transformer
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const ts = require('typescript') as typeof TypeScript;
          try {
            const transpileResult = ts.transpileModule(transformer.customCode, {
              compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
            });
            codeToExecute = transpileResult.outputText;
            this.tsCache.set(transformer.customCode, codeToExecute);
          } catch (e) {
            throw new Error(`TypeScript compilation failed: ${(e as Error).message}`);
          }
        }
      }

      // We wrap the user code, and because of the snapshot,
      // global.luxon, global.papaparse, etc., are ALREADY populated instantly!
      const wrappedCode = `
        function require(name) {
          if (name === 'luxon') {
            if (!global.luxon || !global.luxon.DateTime) throw new Error("Luxon is missing from the snapshot.");
            return global.luxon;
          }
          if (name === 'jsonpath-plus' || name === 'jsonpath') {
            if (!global.jsonpath) throw new Error("JSONPath is missing from the snapshot.");
            // Wrap the function in an object to support TS destructuring: import { JSONPath } from ...
            return { JSONPath: global.jsonpath, default: global.jsonpath };
          }
          if (name === 'papaparse') {
            if (!global.papaparse) throw new Error("PapaParse is missing from the snapshot.");
            return global.papaparse;
          }
          throw new Error('Module "' + name + '" is not allowed.');
        }

        var exports = {}; var module = { exports: exports };
        ${codeToExecute}
        var __userTransform = module.exports.default || module.exports.transform || transform;

        // Normalise the custom transform's return value to the exact shape OIBus expects, INSIDE the
        // isolate (before the result is copied out). This guarantees the host receives a string data,
        // a string filename (falling back to the cache filename) and a numeric numberOfElement — so a
        // JSON payload returned as "filename" can never reach the metrics database and crash it.
        // Only wrap when transform is actually a function; otherwise leave the value as-is so the host
        // still reports "must export a transform function" / "transform is not defined" as before.
        global.__sandbox_transform = typeof __userTransform === 'function'
          ? async function (content, source, filename, options) {
              var result = await __userTransform(content, source, filename, options);
              if (!result || typeof result !== 'object' || !result.data) {
                throw new Error('Transform function returned an invalid or empty result.');
              }
              // "data" is written to the cache file as-is. It may be:
              //   - a string                                   -> written verbatim (UTF-8),
              //   - binary (ArrayBuffer / TypedArray / DataView) -> written as raw bytes,
              //   - any other value                            -> JSON-serialized (so typed Norths
              //     such as record-list/mqtt still receive valid JSON text).
              // Binary is normalized to the exact bytes it covers; if a non-string value cannot be
              // serialized (e.g. a function, or a value JSON.stringify drops), fail with a clear
              // error instead of letting "undefined" crash later when the output is written.
              var data = result.data;
              if (data instanceof ArrayBuffer) {
                // keep the raw bytes as-is
              } else if (ArrayBuffer.isView(data)) {
                data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
              } else if (typeof data !== 'string') {
                data = JSON.stringify(data);
                if (typeof data !== 'string') {
                  throw new Error('Transform "data" could not be serialized to a string.');
                }
              }
              return {
                data: data,
                filename: typeof result.filename === 'string' ? result.filename : filename,
                numberOfElement: typeof result.numberOfElement === 'number' ? result.numberOfElement : 0
              };
            }
          : __userTransform;
      `;

      const script = await isolate.compileScript(wrappedCode);
      await script.run(context, { timeout });

      const transformFnRef = await jail.get('__sandbox_transform', { reference: true });
      if (typeof transformFnRef === 'undefined' || transformFnRef.typeof !== 'function') {
        throw new Error('Custom code must export a "transform" function.');
      }

      // The timeout of isolated-vm stops the code while it runs, but not a promise that never settles: the deadline
      // does. script.run() above needs none, since it does not wait for promises.
      const _resultRef = (await withDeadline(
        isolate,
        transformFnRef.apply(
          undefined,
          [
            new ivm.ExternalCopy(stringContent).copyInto({ release: true }),
            new ivm.ExternalCopy(source).copyInto({ release: true }),
            new ivm.ExternalCopy(filename).copyInto({ release: true }),
            new ivm.ExternalCopy(options).copyInto({ release: true })
          ],
          {
            result: { copy: true, promise: true },
            timeout
          }
        ),
        timeout
      )) as ResultOutput;

      // The in-sandbox wrapper guarantees the normalised shape (string data/filename, numeric
      // numberOfElement) and throws on an invalid/empty result, so the host can trust it directly.
      return {
        output: _resultRef.data,
        metadata: {
          contentFile: _resultRef.filename,
          contentSize: Buffer.byteLength(stringContent, 'utf8'),
          createdAt: new Date().toISOString(),
          numberOfElement: _resultRef.numberOfElement,
          contentType: transformer.outputType
        }
      };
    } catch (error: unknown) {
      let errorCategory = 'RUNTIME_ERROR';
      if ((error as Error).message.includes('Script execution timed out')) {
        errorCategory = 'TIMEOUT_ERROR';
      } else if ((error as Error).message.includes('Isolate was disposed') || (error as Error).message.includes('memory')) {
        errorCategory = 'MEMORY_LIMIT_EXCEEDED';
      } else if ((error as Error).message.includes('TypeScript compilation failed')) {
        errorCategory = 'SYNTAX_ERROR';
      }
      throw new Error(`[${errorCategory}] Custom code execution failed: ${(error as Error).message}`);
    } finally {
      if (!isolate.isDisposed) {
        try {
          const heapStats = isolate.getHeapStatisticsSync();
          const cpuTimeNs = isolate.cpuTime;
          const totalDurationMs = Number(process.hrtime.bigint() - startTime) / 1e6;

          logger.trace({
            msg: `Sandbox Execution Metrics for ${filename}: ${JSON.stringify(
              {
                cpuTimeMs: Number(cpuTimeNs) / 1e6,
                totalDurationMs: totalDurationMs,
                heapUsedMb: (heapStats.used_heap_size / (1024 * 1024)).toFixed(2)
              },
              null,
              2
            )}`
          });
        } catch {
          /* ignore */
        }
      }
      if (context) {
        context.release();
      }
      if (!isolate.isDisposed) {
        isolate.dispose();
      }
    }
  }
}

export const sandboxService = new SandboxService();

import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { reloadModule } from '../../tests/utils/test-utils';
import type * as OdbcLoaderType from './odbc-loader';

const nodeRequire = createRequire(import.meta.url);

type ModuleLoad = (request: string, parent: unknown, isMain: boolean) => unknown;

describe('odbc-loader', () => {
  let odbcLoader: typeof OdbcLoaderType;
  const odbcModule = { connect: mock.fn() };
  // Stands in for require('odbc'), whether the optional odbc module is installed or not
  let loadOdbcModule: ReturnType<typeof mock.fn<() => unknown>>;

  beforeEach(() => {
    loadOdbcModule = mock.fn(() => odbcModule);
    const moduleWithLoad = Module as unknown as { _load: ModuleLoad };
    const load = moduleWithLoad._load;
    mock.method(moduleWithLoad, '_load', function (this: unknown, request: string, parent: unknown, isMain: boolean) {
      return request === 'odbc' ? loadOdbcModule() : load.call(this, request, parent, isMain);
    });
    odbcLoader = reloadModule<typeof OdbcLoaderType>(nodeRequire, './odbc-loader');
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should load the odbc module once', () => {
    assert.strictEqual(odbcLoader.loadOdbc(), odbcModule);
    assert.strictEqual(odbcLoader.loadOdbc(), odbcModule);
    assert.strictEqual(loadOdbcModule.mock.calls.length, 1);
  });

  it('should throw with the reason the odbc module cannot be loaded, and try again at the next call', () => {
    const loadError = new Error('The specified module could not be found.');
    loadOdbcModule.mock.mockImplementationOnce(() => {
      throw loadError;
    });

    assert.throws(
      () => odbcLoader.loadOdbc(),
      (error: Error) => {
        assert.strictEqual(error.message, 'ODBC library not available: The specified module could not be found.');
        assert.strictEqual(error.cause, loadError);
        return true;
      }
    );
    assert.strictEqual(odbcLoader.loadOdbc(), odbcModule);
    assert.strictEqual(loadOdbcModule.mock.calls.length, 2);
  });

  it('should return null when requiring odbc throws', () => {
    const resolved = nodeRequire.resolve('odbc');
    const cacheEntry = nodeRequire.cache[resolved]!;
    Object.defineProperty(cacheEntry, 'exports', {
      configurable: true,
      get() {
        throw new Error('boom');
      }
    });

    const result = odbcLoader.importOdbc();
    assert.strictEqual(result, null);

    // restore so subsequent tests / files aren't impacted
    Object.defineProperty(cacheEntry, 'exports', { configurable: true, writable: true, value: null });
  });

  it('should cache the loaded odbc module and not re-import on subsequent calls', () => {
    const freshOdbcLoader = reloadModule<typeof OdbcLoaderType>(nodeRequire, './odbc-loader');
    const resolved = nodeRequire.resolve('odbc');
    const cacheEntry = nodeRequire.cache[resolved]!;
    const fakeOdbc = { connect: async () => ({ query: async () => [], close: async () => undefined }) };
    cacheEntry.exports = fakeOdbc;

    const first = freshOdbcLoader.loadOdbc();
    assert.strictEqual(first, fakeOdbc);

    // Make a subsequent import throw - if loadOdbc() re-imported, this would surface as null or throw.
    Object.defineProperty(cacheEntry, 'exports', {
      configurable: true,
      get() {
        throw new Error('should not be called again');
      }
    });

    const second = freshOdbcLoader.loadOdbc();
    assert.strictEqual(second, fakeOdbc);

    // restore
    Object.defineProperty(cacheEntry, 'exports', { configurable: true, writable: true, value: null });
  });
});

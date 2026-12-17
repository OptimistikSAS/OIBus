import assert from 'node:assert/strict';
import Module from 'node:module';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { reloadModule } from '../../tests/utils/test-utils';
import type * as OdbcLoaderType from './odbc-loader';

const nodeRequire = require;

interface ModuleWithLoad {
  _load: (request: string, ...args: Array<unknown>) => unknown;
}

describe('odbc-loader', () => {
  let odbcLoader: typeof OdbcLoaderType;
  // What require('odbc') does: returns the module, or throws (not installed, or native module failing to load)
  let requireOdbc: ReturnType<typeof mock.fn<() => unknown>>;

  const fakeOdbc = { connect: async () => ({ query: async () => [], close: async () => undefined }) };

  beforeEach(() => {
    requireOdbc = mock.fn(() => fakeOdbc);
    // Intercept require('odbc') so the tests do not depend on the optional native module being installed
    const moduleLoader = Module as unknown as ModuleWithLoad;
    const originalLoad = moduleLoader._load;
    mock.method(moduleLoader, '_load', function (this: unknown, request: string, ...args: Array<unknown>) {
      return request === 'odbc' ? requireOdbc() : originalLoad.call(this, request, ...args);
    });
    // A fresh loader, with nothing cached yet
    odbcLoader = reloadModule<typeof OdbcLoaderType>(nodeRequire, './odbc-loader');
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should load the odbc module once and cache it', () => {
    assert.strictEqual(odbcLoader.loadOdbc(), fakeOdbc);
    assert.strictEqual(odbcLoader.loadOdbc(), fakeOdbc);
    assert.strictEqual(requireOdbc.mock.callCount(), 1);
  });

  it('should throw with the reason the odbc module cannot be loaded, and try again at the next call', () => {
    const loadError = new Error('The specified module could not be found.');
    requireOdbc.mock.mockImplementationOnce(() => {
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
    assert.strictEqual(odbcLoader.loadOdbc(), fakeOdbc);
    assert.strictEqual(requireOdbc.mock.callCount(), 2);
  });

  it('should throw when the odbc module is not installed', () => {
    requireOdbc.mock.mockImplementation(() => {
      throw new Error("Cannot find module 'odbc'");
    });

    assert.throws(() => odbcLoader.loadOdbc(), { message: "ODBC library not available: Cannot find module 'odbc'" });
  });
});

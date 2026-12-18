/**
 * Tests for the bootstrap() and runAsMain() functions exported from index.ts.
 * All external services and the filesystem are mocked so the test process
 * never starts real databases, HTTP servers, or connectivity.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import LoggerMock from './tests/__mocks__/service/logger/logger.mock';
import { flushPromises, mockModule, reloadModule } from './tests/utils/test-utils';

const nodeRequire = require;

interface IndexModule {
  bootstrap: () => Promise<void>;
  runAsMain: () => boolean;
}

// ─── Shared mock objects ────────────────────────────────────────────────────

const loggerInst = new LoggerMock();

const makeLoggerServiceMock = () => ({
  logger: loggerInst,
  init: mock.fn(() => undefined),
  start: mock.fn(async () => undefined),
  stop: mock.fn(() => undefined),
  createChildLogger: mock.fn(() => loggerInst)
});

const fakeEngineSettings = {
  id: 'oibus-id-1',
  general: { name: 'OIBus' },
  webServer: { port: 2223, authTokenDuration: '7d' },
  version: '3.0.0',
  launcherVersion: '3.0.0'
};

const fakeCryptoSettings = {
  id: 'oibus-id-1',
  securityKey: 'sk'
};

function makeCryptoRepoMock(settingsValue: unknown) {
  return {
    getCryptoSettings: mock.fn(() => settingsValue),
    createCryptoSettings: mock.fn()
  };
}

function makeEngineRepoMock(settingsValue: unknown) {
  return { get: mock.fn(() => settingsValue), update: mock.fn(), updateVersion: mock.fn() };
}

function makeRepositoryServiceMock(engineSettings: unknown, cryptoSettings: unknown) {
  return {
    engineRepository: makeEngineRepoMock(engineSettings),
    cryptoRepository: makeCryptoRepoMock(cryptoSettings),
    oianalyticsRegistrationRepository: {
      get: mock.fn((): { status: string; host: string } | null => null),
      getReachedAuthorities: mock.fn(() => null),
      setReachedAuthorities: mock.fn((_reachedAuthorities: unknown): void => undefined)
    },
    oianalyticsMessageRepository: {},
    scanModeRepository: {},
    ipFilterRepository: {},
    certificateRepository: { list: mock.fn(() => []) },
    userRepository: {},
    logRepository: {},
    southConnectorRepository: {},
    northConnectorRepository: {},
    historyQueryRepository: {},
    historyQueryMetricsRepository: {},
    southCacheRepository: {},
    southMetricsRepository: {},
    northMetricsRepository: {},
    metricsHistoryRepository: {},
    oianalyticsCommandRepository: {},
    engineMetricsRepository: {},
    southItemGroupRepository: {},
    transformerRepository: {}
  };
}

function makeServiceMock() {
  return { start: mock.fn(async () => undefined), stop: mock.fn(async () => undefined) };
}

function makeWebServerMock() {
  return { init: mock.fn(async () => undefined), stop: mock.fn(async () => undefined) };
}

// ─── Setup: mock all dependencies and load bootstrap ────────────────────────

describe('index.ts bootstrap()', () => {
  let indexMod: IndexModule;
  let loggerServiceMock: ReturnType<typeof makeLoggerServiceMock>;
  let repoServiceMock: ReturnType<typeof makeRepositoryServiceMock>;
  let webServerMock: ReturnType<typeof makeWebServerMock>;
  let oibusServiceMock: ReturnType<typeof makeServiceMock> & { getEngineSettings: ReturnType<typeof mock.fn> };
  let oianalyticsCommandServiceMock: ReturnType<typeof makeServiceMock>;
  let oianalyticsSessionServiceMock: ReturnType<typeof makeServiceMock>;
  let oianalyticsMessageServiceMock: { start: ReturnType<typeof mock.fn>; stop: ReturnType<typeof mock.fn> };
  let cleanupServiceMock: ReturnType<typeof makeServiceMock>;
  let metricsHistoryServiceMock: ReturnType<typeof makeServiceMock>;
  let oianalyticsRegistrationServiceMock: { start: ReturnType<typeof mock.fn>; stop: ReturnType<typeof mock.fn> };
  let createOwnerOnlyFileMock: ReturnType<typeof mock.fn>;
  let initFileServiceMock: { start: ReturnType<typeof mock.fn>; stop: ReturnType<typeof mock.fn> };
  let prepareInitFileMock: ReturnType<typeof mock.fn>;
  let repositoryServiceArguments: Array<unknown>;
  let reachedServerListener: ((hostname: string, authorities: Array<string>) => void) | null;

  beforeEach(() => {
    mock.method(console, 'info', () => undefined);
    mock.method(console, 'error', () => undefined);
  });

  function setupMocks(
    engineSettings: unknown,
    cryptoSettings: unknown,
    version = false,
    { prepareInit = null, initFile = null }: { prepareInit?: string | true | null; initFile?: unknown } = {}
  ) {
    // Mock process methods that index.ts calls at runtime (not in before() since afterEach restores).
    mock.method(process, 'chdir', mock.fn());

    loggerServiceMock = makeLoggerServiceMock();
    createOwnerOnlyFileMock = mock.fn(async () => undefined);
    repoServiceMock = makeRepositoryServiceMock(engineSettings, cryptoSettings);
    webServerMock = makeWebServerMock();
    oibusServiceMock = { ...makeServiceMock(), getEngineSettings: mock.fn(() => engineSettings) };
    oianalyticsCommandServiceMock = makeServiceMock();
    oianalyticsSessionServiceMock = makeServiceMock();
    oianalyticsMessageServiceMock = { start: mock.fn(), stop: mock.fn(async () => undefined) };
    cleanupServiceMock = makeServiceMock();
    metricsHistoryServiceMock = makeServiceMock();
    oianalyticsRegistrationServiceMock = { start: mock.fn(), stop: mock.fn() };

    mockModule(nodeRequire, './service/utils', {
      __esModule: true,
      INIT_CONFIG_FILENAME: 'init-config.json',
      getCommandLineArguments: () => ({
        configFile: '/tmp',
        version,
        ignoreIpFilters: false,
        ignoreRemoteUpdate: false,
        ignoreRemoteConfig: false,
        launcherVersion: '3.0.0',
        prepareInit
      }),
      createFolder: async () => undefined,
      createOwnerOnlyFile: createOwnerOnlyFileMock,
      readInitConfig: () => ({ adminUsername: 'from-environment' }),
      getOIBusInfo: () => ({})
    });

    reachedServerListener = null;
    mockModule(nodeRequire, './service/utils-tls', {
      ...nodeRequire('./service/utils-tls'),
      __esModule: true,
      setReachedServerListener: (listener: typeof reachedServerListener) => {
        reachedServerListener = listener;
      }
    });

    prepareInitFileMock = mock.fn(async () => true);
    mockModule(nodeRequire, './service/init-file', {
      ...nodeRequire('./service/init-file'),
      __esModule: true,
      prepareInitFile: prepareInitFileMock
    });
    initFileServiceMock = { start: mock.fn(async () => undefined), stop: mock.fn() };
    const initMock = initFileServiceMock;
    mockModule(nodeRequire, './service/init-file.service', {
      __esModule: true,
      loadInitFile: async () => initFile,
      default: class FakeInitFileService {
        constructor() {
          Object.assign(this, initMock);
        }
      }
    });

    mockModule(nodeRequire, './migration/migration-service', {
      __esModule: true,
      migrateEntities: async () => undefined,
      migrateLogs: async () => undefined,
      migrateMetrics: async () => undefined,
      migrateCrypto: async () => undefined,
      migrateSouthCache: async () => undefined,
      migrateDataFolder: async () => undefined
    });

    const repoMock = repoServiceMock;
    repositoryServiceArguments = [];
    const repositoryArguments = repositoryServiceArguments;
    mockModule(nodeRequire, './service/repository.service', {
      __esModule: true,
      default: class FakeRepositoryService {
        constructor(...args: Array<unknown>) {
          repositoryArguments.push(...args);
          Object.assign(this, repoMock);
        }
      }
    });

    mockModule(nodeRequire, './service/encryption.service', {
      __esModule: true,
      encryptionService: { init: async () => undefined }
    });

    const loggerMock = loggerServiceMock;
    mockModule(nodeRequire, './service/logger/logger.service', {
      __esModule: true,
      loggerService: loggerMock,
      default: class FakeLoggerService {
        constructor() {
          Object.assign(this, loggerMock);
        }
      }
    });

    mockModule(nodeRequire, './service/oia/oianalytics-client.service', {
      __esModule: true,
      default: class FakeOIAnalyticsClient {}
    });

    const regMock = oianalyticsRegistrationServiceMock;
    mockModule(nodeRequire, './service/oia/oianalytics-registration.service', {
      __esModule: true,
      default: class FakeOIAnalyticsRegistrationService {
        constructor() {
          Object.assign(this, regMock);
        }
      }
    });

    const msgMock = oianalyticsMessageServiceMock;
    mockModule(nodeRequire, './service/oia/oianalytics-message.service', {
      __esModule: true,
      default: class FakeOIAnalyticsMessageService {
        constructor() {
          Object.assign(this, msgMock);
        }
      }
    });

    mockModule(nodeRequire, './engine/data-stream-engine', {
      __esModule: true,
      default: class FakeDataStreamEngine {
        setWorkflowRunCallback = mock.fn();
        restartCertificateUsers = mock.fn();
      }
    });

    mockModule(nodeRequire, './service/transformer.service', {
      __esModule: true,
      default: class FakeTransformerService {}
    });

    mockModule(nodeRequire, './service/north.service', {
      __esModule: true,
      default: class FakeNorthService {}
    });

    mockModule(nodeRequire, './service/south.service', {
      __esModule: true,
      default: class FakeSouthService {
        closeAllExploreSessions = mock.fn(async () => undefined);
      }
    });

    mockModule(nodeRequire, './service/history-query.service', {
      __esModule: true,
      default: class FakeHistoryQueryService {}
    });

    mockModule(nodeRequire, './service/user.service', {
      __esModule: true,
      default: class FakeUserService {}
    });

    mockModule(nodeRequire, './service/log.service', {
      __esModule: true,
      default: class FakeLogService {}
    });

    mockModule(nodeRequire, './service/ip-filter.service', {
      __esModule: true,
      default: class FakeIPFilterService {}
    });

    const oibusMock = oibusServiceMock;
    mockModule(nodeRequire, './service/oibus.service', {
      __esModule: true,
      default: class FakeOIBusService {
        constructor() {
          Object.assign(this, oibusMock);
        }
      }
    });

    mockModule(nodeRequire, './service/scan-mode.service', {
      __esModule: true,
      default: class FakeScanModeService {}
    });

    mockModule(nodeRequire, './service/certificate.service', {
      ...nodeRequire('./service/certificate.service'),
      __esModule: true,
      default: class FakeCertificateService {
        setRevocationListener = mock.fn();
        setRegistrationReach = mock.fn();
      }
    });

    const sessionMock = oianalyticsSessionServiceMock;
    mockModule(nodeRequire, './service/oia/oianalytics-session.service', {
      __esModule: true,
      default: class FakeOIAnalyticsSessionService {
        constructor() {
          Object.assign(this, sessionMock);
        }
      }
    });

    const cmdMock = oianalyticsCommandServiceMock;
    mockModule(nodeRequire, './service/oia/oianalytics-command.service', {
      __esModule: true,
      default: class FakeOIAnalyticsCommandService {
        constructor() {
          Object.assign(this, cmdMock);
        }
      }
    });

    const cleanMock = cleanupServiceMock;
    mockModule(nodeRequire, './service/retention-cleanup.service', {
      __esModule: true,
      default: class FakeRetentionCleanupService {
        start = async () => undefined;
        stop = async () => undefined;
      }
    });

    const metricsHistoryMock = metricsHistoryServiceMock;
    mockModule(nodeRequire, './service/metrics/metrics-history.service', {
      __esModule: true,
      default: class FakeMetricsHistoryService {
        constructor() {
          Object.assign(this, metricsHistoryMock);
        }
      }
    });

    mockModule(nodeRequire, './service/cache/cleanup.service', {
      __esModule: true,
      default: class FakeCleanupService {
        constructor() {
          Object.assign(this, cleanMock);
        }
      }
    });

    const wsMock = webServerMock;
    mockModule(nodeRequire, './web-server/web-server', {
      __esModule: true,
      default: class FakeWebServer {
        constructor() {
          Object.assign(this, wsMock);
        }
      }
    });

    mockModule(nodeRequire, './web-server/controllers/validators/joi.validator', {
      __esModule: true,
      default: class FakeJoiValidator {}
    });

    indexMod = reloadModule<IndexModule>(nodeRequire, './index');
  }

  afterEach(() => {
    mock.restoreAll();
  });

  it('returns early when engineRepository.get() returns null', async () => {
    setupMocks(null, null);
    await assert.doesNotReject(() => indexMod.bootstrap());
    assert.equal(webServerMock.init.mock.calls.length, 0);
  });

  it('returns early when cryptoSettings is null after createCryptoSettings', async () => {
    setupMocks(fakeEngineSettings, null);
    await assert.doesNotReject(() => indexMod.bootstrap());
    assert.equal(webServerMock.init.mock.calls.length, 0);
  });

  it('calls process.exit(0) when version=true', async () => {
    const exitMock = mock.fn();
    mock.method(process, 'exit', exitMock as never);
    setupMocks(fakeEngineSettings, fakeCryptoSettings, true);
    await assert.doesNotReject(() => indexMod.bootstrap());
    assert.equal(exitMock.mock.calls.length, 1);
    assert.equal(exitMock.mock.calls[0]?.arguments[0], 0);
  });

  it('completes the happy-path bootstrap and starts the web server', async () => {
    setupMocks(fakeEngineSettings, fakeCryptoSettings);
    await assert.doesNotReject(() => indexMod.bootstrap());
    assert.equal(webServerMock.init.mock.calls.length, 1);
    assert.equal(oibusServiceMock.start.mock.calls.length, 1);
    assert.equal(oianalyticsCommandServiceMock.start.mock.calls.length, 1);
    assert.equal(cleanupServiceMock.start.mock.calls.length, 1);
    assert.equal(metricsHistoryServiceMock.start.mock.calls.length, 1);
  });

  it('keeps the certification authorities through which the registration reaches OIAnalytics', async () => {
    setupMocks(fakeEngineSettings, fakeCryptoSettings);
    const registrationRepository = repoServiceMock.oianalyticsRegistrationRepository;
    registrationRepository.get = mock.fn(() => ({ status: 'REGISTERED', host: 'https://oia.example.com' }));
    await indexMod.bootstrap();

    reachedServerListener!('other.example.com', ['AA']);
    reachedServerListener!('oia.example.com', ['AA', 'BB']);
    reachedServerListener!('oia.example.com', ['BB', 'AA']);

    assert.deepEqual(
      registrationRepository.setReachedAuthorities.mock.calls.map(call => call.arguments),
      [[{ host: 'oia.example.com', authorities: ['AA', 'BB'] }]]
    );
  });

  it('logs an error keeping the certification authorities of the registration, without throwing in the validation', async () => {
    setupMocks(fakeEngineSettings, fakeCryptoSettings);
    const registrationRepository = repoServiceMock.oianalyticsRegistrationRepository;
    registrationRepository.get = mock.fn(() => ({ status: 'REGISTERED', host: 'https://oia.example.com' }));
    registrationRepository.setReachedAuthorities = mock.fn(() => {
      throw new Error('database is locked');
    });
    loggerInst.error = mock.fn();
    await indexMod.bootstrap();

    assert.doesNotThrow(() => reachedServerListener!('oia.example.com', ['AA']));
    assert.deepEqual(
      (loggerInst.error as ReturnType<typeof mock.fn>).mock.calls.map(call => call.arguments),
      [['Could not keep the certification authorities through which oia.example.com was reached: database is locked']]
    );
  });

  it('creates the configuration and crypto databases for their owner only', async () => {
    setupMocks(fakeEngineSettings, fakeCryptoSettings);
    await indexMod.bootstrap();
    assert.deepStrictEqual(
      createOwnerOnlyFileMock.mock.calls.map(call => call.arguments),
      [[path.resolve('oibus.db')], [path.resolve('crypto.db')]]
    );
  });

  describe('init file', () => {
    it('creates a new OIBus from the environment without init file, and applies none', async () => {
      setupMocks(fakeEngineSettings, fakeCryptoSettings);
      await indexMod.bootstrap();
      assert.deepStrictEqual(repositoryServiceArguments[6], { adminUsername: 'from-environment' });
      assert.equal(initFileServiceMock.start.mock.calls.length, 0);
    });

    it('creates a new OIBus from its init file, and applies it before the web server starts', async () => {
      const initFile = {
        engine: { general: { name: 'Line 1' }, webServer: { port: 3000, https: { enabled: false, certificateId: null } } },
        admin: { login: 'operator', password: 'a long password' }
      };
      setupMocks(fakeEngineSettings, fakeCryptoSettings, false, { initFile });
      webServerMock.init.mock.mockImplementation(async () => {
        assert.equal(initFileServiceMock.start.mock.calls.length, 1);
      });

      await indexMod.bootstrap();

      assert.deepStrictEqual(repositoryServiceArguments[6], {
        engineName: 'Line 1',
        port: 3000,
        https: false,
        adminUsername: 'operator',
        adminPassword: 'a long password'
      });
      // no oibus.db in the folder the test runs in: a new OIBus
      assert.deepStrictEqual(initFileServiceMock.start.mock.calls[0].arguments, [initFile, true]);
      assert.equal(webServerMock.init.mock.calls.length, 1);
    });

    it('writes the init file of the installers and stops', async () => {
      const exitMock = mock.fn();
      mock.method(process, 'exit', exitMock as never);
      setupMocks(fakeEngineSettings, fakeCryptoSettings, false, { prepareInit: 'deployment.json' });

      await indexMod.bootstrap();

      assert.deepStrictEqual(prepareInitFileMock.mock.calls[0].arguments.slice(0, 3), [
        path.resolve('/tmp'),
        path.resolve('deployment.json'),
        { adminUsername: 'from-environment' }
      ]);
      assert.deepStrictEqual(
        exitMock.mock.calls.map(call => call.arguments),
        [[0]]
      );
      assert.equal(createOwnerOnlyFileMock.mock.calls.length, 0);
      assert.equal(webServerMock.init.mock.calls.length, 0);
    });

    it('writes the template when no init file is given, and says when the data folder has a configuration', async () => {
      const exitMock = mock.fn();
      mock.method(process, 'exit', exitMock as never);
      setupMocks(fakeEngineSettings, fakeCryptoSettings, false, { prepareInit: true });
      prepareInitFileMock.mock.mockImplementation(async () => false);
      const consoleInfo = mock.method(console, 'info', () => undefined);

      await indexMod.bootstrap();

      assert.strictEqual(prepareInitFileMock.mock.calls[0].arguments[1], null);
      assert.ok(consoleInfo.mock.calls.some(call => String(call.arguments[0]).includes('already has an OIBus configuration')));
      assert.deepStrictEqual(exitMock.mock.calls[0].arguments, [0]);
    });

    it('stops with the code 1 when the init file is not valid', async () => {
      const exitMock = mock.fn();
      mock.method(process, 'exit', exitMock as never);
      setupMocks(fakeEngineSettings, fakeCryptoSettings, false, { prepareInit: 'deployment.json' });
      const { InitFileError } = nodeRequire('./service/init-file');
      prepareInitFileMock.mock.mockImplementation(async () => {
        throw new InitFileError(['scanModes[0]: invalid']);
      });
      const consoleError = mock.method(console, 'error', () => undefined);

      await indexMod.bootstrap();

      assert.ok(consoleError.mock.calls.some(call => String(call.arguments[0]).includes('scanModes[0]: invalid')));
      assert.deepStrictEqual(exitMock.mock.calls[0].arguments, [1]);
    });

    it('stops with the code 1 when the init file cannot be written', async () => {
      const exitMock = mock.fn();
      mock.method(process, 'exit', exitMock as never);
      setupMocks(fakeEngineSettings, fakeCryptoSettings, false, { prepareInit: 'deployment.json' });
      prepareInitFileMock.mock.mockImplementation(async () => {
        throw new Error('ENOENT');
      });
      const consoleError = mock.method(console, 'error', () => undefined);

      await indexMod.bootstrap();

      assert.ok(consoleError.mock.calls.some(call => call.arguments[0] === 'Could not write the init file: ENOENT'));
      assert.deepStrictEqual(exitMock.mock.calls[0].arguments, [1]);
    });
  });

  describe('helper extract folders', () => {
    const variables = ['OIBUS_OLEDB_EXTRACT_DIR', 'OIBUS_OPC_CLASSIC_EXTRACT_DIR', 'OIBUS_PI_EXTRACT_DIR'];
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const variable of variables) {
        saved[variable] = process.env[variable];
        delete process.env[variable];
      }
    });

    afterEach(() => {
      for (const variable of variables) {
        if (saved[variable] === undefined) delete process.env[variable];
        else process.env[variable] = saved[variable];
      }
    });

    it('points the Windows drivers to the helpers folder of the data folder', async () => {
      setupMocks(fakeEngineSettings, fakeCryptoSettings);
      await indexMod.bootstrap();
      for (const variable of variables) {
        assert.equal(process.env[variable], path.resolve('helpers'), variable);
      }
    });

    it('keeps a folder already set', async () => {
      process.env.OIBUS_PI_EXTRACT_DIR = 'C:\\OIBus\\helpers';
      setupMocks(fakeEngineSettings, fakeCryptoSettings);
      await indexMod.bootstrap();
      assert.equal(process.env.OIBUS_PI_EXTRACT_DIR, 'C:\\OIBus\\helpers');
      assert.equal(process.env.OIBUS_OLEDB_EXTRACT_DIR, path.resolve('helpers'));
    });
  });

  it('SIGINT handler stops all services', async () => {
    setupMocks(fakeEngineSettings, fakeCryptoSettings);

    const processOnMock = mock.fn();
    mock.method(process, 'on', processOnMock as never);
    // The handler ends with process.exit(): the real one would end the test process, and every test with it
    const exitMock = mock.fn();
    mock.method(process, 'exit', exitMock as never);

    await indexMod.bootstrap();

    const sigintCall = processOnMock.mock.calls.find(c => c.arguments[0] === 'SIGINT');
    const sigintHandler = sigintCall?.arguments[1] as (() => Promise<void>) | undefined;
    assert.ok(sigintHandler, 'SIGINT handler should be registered');

    await sigintHandler!();

    assert.equal(oibusServiceMock.stop.mock.calls.length, 1);
    assert.equal(oianalyticsSessionServiceMock.stop.mock.calls.length, 1);
    assert.equal(oianalyticsCommandServiceMock.stop.mock.calls.length, 1);
    assert.equal(oianalyticsMessageServiceMock.stop.mock.calls.length, 1);
    assert.equal(webServerMock.stop.mock.calls.length, 1);
    assert.equal(cleanupServiceMock.stop.mock.calls.length, 1);
    assert.equal(metricsHistoryServiceMock.stop.mock.calls.length, 1);
    assert.equal(oianalyticsRegistrationServiceMock.stop.mock.calls.length, 1);
    assert.equal(initFileServiceMock.stop.mock.calls.length, 1);
    assert.equal(loggerServiceMock.stop.mock.calls.length, 1);
    assert.equal(exitMock.mock.calls.length, 1);
  });

  it('SIGINT handler is guarded against concurrent invocations (stopping=true)', async () => {
    setupMocks(fakeEngineSettings, fakeCryptoSettings);

    const processOnMock = mock.fn();
    mock.method(process, 'on', processOnMock as never);
    // The handler ends with process.exit(): the real one would end the test process, and every test with it
    const exitMock = mock.fn();
    mock.method(process, 'exit', exitMock as never);

    await indexMod.bootstrap();

    const sigintCall = processOnMock.mock.calls.find(c => c.arguments[0] === 'SIGINT');
    const sigintHandler = sigintCall?.arguments[1] as (() => Promise<void>) | undefined;
    assert.ok(sigintHandler);

    const firstCall = sigintHandler!();
    const secondCall = sigintHandler!();
    await Promise.all([firstCall, secondCall]);

    // oibusService.stop should be called exactly once despite two SIGINT calls.
    assert.equal(oibusServiceMock.stop.mock.calls.length, 1);
  });

  describe('runAsMain()', () => {
    it('returns false and does not bootstrap when not the entry point', () => {
      setupMocks(fakeEngineSettings, fakeCryptoSettings);
      const originalArgv1 = process.argv[1];
      process.argv[1] = '/some/test-runner.js';
      try {
        assert.equal(indexMod.runAsMain(), false);
      } finally {
        process.argv[1] = originalArgv1;
      }
    });

    it('returns true and triggers bootstrap when invoked as the entry point', async () => {
      setupMocks(fakeEngineSettings, fakeCryptoSettings);
      const originalArgv1 = process.argv[1];
      process.argv[1] = '/app/index.js';
      try {
        assert.equal(indexMod.runAsMain(), true);
        await flushPromises();
        // bootstrap() was invoked, so the web server was initialised.
        assert.equal(webServerMock.init.mock.calls.length, 1);
      } finally {
        process.argv[1] = originalArgv1;
      }
    });

    it('returns true and triggers bootstrap when invoked as index.ts directly (ts-node/tsx entry point)', async () => {
      setupMocks(fakeEngineSettings, fakeCryptoSettings);
      const originalArgv1 = process.argv[1];
      process.argv[1] = '/app/index.ts';
      try {
        assert.equal(indexMod.runAsMain(), true);
        await flushPromises();
        assert.equal(webServerMock.init.mock.calls.length, 1);
      } finally {
        process.argv[1] = originalArgv1;
      }
    });

    it('returns false when process.argv[1] is not set', () => {
      setupMocks(fakeEngineSettings, fakeCryptoSettings);
      const originalArgv = process.argv;
      process.argv = [originalArgv[0]!];
      try {
        assert.equal(indexMod.runAsMain(), false);
      } finally {
        process.argv = originalArgv;
      }
    });
  });
});

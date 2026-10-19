import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import Database from 'better-sqlite3';

import { CertificateCommandDTO } from '../../../shared/model/api/certificate.model';
import { HistoryQueryItemDTO } from '../../../shared/model/api/history-query.model';
import { IPFilterCommandDTO } from '../../../shared/model/api/ip-filter.model';
import { ScanModeCommandDTO } from '../../../shared/model/api/scan-mode.model';
import { SouthConnectorItemDTO, SouthConnectorItemTestResult, SouthItemGroupDTO } from '../../../shared/model/api/south-connector.model';
import { OIBusContent } from '../../../shared/model/common/content.model';
import { createPageFromArray } from '../../../shared/model/common/types';
import { CacheSearchResult, FileCacheContent } from '../../../shared/model/domain/engine.model';
import { SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';
import { OIBUS_COMMAND_TYPES } from '../../../shared/model/oia/command.model';

import { version } from '../../../package.json';
import { EngineSettings } from '../../model/engine.model';
import {
  OIBusCommand,
  OIBusCreateCertificateCommand,
  OIBusCreateCustomTransformerCommand,
  OIBusCreateHistoryQueryCommand,
  OIBusCreateIPFilterCommand,
  OIBusCreateNorthConnectorCommand,
  OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand,
  OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand,
  OIBusCreateScanModeCommand,
  OIBusCreateSouthConnectorCommand,
  OIBusDeleteCertificateCommand,
  OIBusDeleteCustomTransformerCommand,
  OIBusDeleteHistoryQueryCommand,
  OIBusDeleteIPFilterCommand,
  OIBusDeleteNorthConnectorCommand,
  OIBusDeleteScanModeCommand,
  OIBusDeleteSouthConnectorCommand,
  OIBusDumpMemoryCommand,
  OIBusGetHistoryCacheFileContentCommand,
  OIBusGetNorthCacheFileContentCommand,
  OIBusImportConfigurationCommand,
  OIBusRetrieveLogsDatabaseCommand,
  OIBusSearchHistoryCacheContentCommand,
  OIBusSearchNorthCacheContentCommand,
  OIBusSetpointCommand,
  OIBusTestCustomTransformerCommand,
  OIBusTestHistoryQueryNorthConnectionCommand,
  OIBusTestHistoryQuerySouthConnectionCommand,
  OIBusTestHistoryQuerySouthItemCommand,
  OIBusTestNorthConnectorCommand,
  OIBusTestSouthConnectorCommand,
  OIBusTestSouthConnectorItemCommand,
  OIBusTestTransformerCommand,
  OIBusUpdateCertificateCommand,
  OIBusUpdateCustomTransformerCommand,
  OIBusUpdateEngineGeneralCommand,
  OIBusUpdateEngineLoggerCommand,
  OIBusUpdateEngineProxyCommand,
  OIBusUpdateEngineWebServerCommand,
  OIBusUpdateHistoryCacheContentCommand,
  OIBusUpdateHistoryQueryCommand,
  OIBusUpdateHistoryQueryStatusCommand,
  OIBusUpdateIPFilterCommand,
  OIBusUpdateNorthCacheContentCommand,
  OIBusUpdateNorthConnectorCommand,
  OIBusUpdateRegistrationSettingsCommand,
  OIBusUpdateScanModeCommand,
  OIBusUpdateSouthConnectorCommand,
  OIBusUpdateVersionCommand
} from '../../model/oianalytics-command.model';
import { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import { NotFoundError } from '../../model/types';
import OIAnalyticsCommandRepositoryMock from '../../tests/__mocks__/repository/config/oianalytics-command-repository.mock';
import CertificateServiceMock from '../../tests/__mocks__/service/certificate-service.mock';
import ConfigImportServiceMock from '../../tests/__mocks__/service/config-import-service.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import HistoryQueryServiceMock from '../../tests/__mocks__/service/history-query-service.mock';
import IpFilterServiceMock from '../../tests/__mocks__/service/ip-filter-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import NorthServiceMock from '../../tests/__mocks__/service/north-service.mock';
import OianalyticsClientMock from '../../tests/__mocks__/service/oia/oianalytics-client.mock';
import OIAnalyticsMessageServiceMock from '../../tests/__mocks__/service/oia/oianalytics-message-service.mock';
import OIAnalyticsRegistrationServiceMock from '../../tests/__mocks__/service/oia/oianalytics-registration-service.mock';
import OibusServiceMock from '../../tests/__mocks__/service/oibus-service.mock';
import ScanModeServiceMock from '../../tests/__mocks__/service/scan-mode-service.mock';
import SouthServiceMock from '../../tests/__mocks__/service/south-service.mock';
import TransformerServiceMock from '../../tests/__mocks__/service/transformer-service.mock';
import testData from '../../tests/utils/test-data';
import { flushPromises, mockModule, reloadModule, seq } from '../../tests/utils/test-utils';
import { ConfigImportError } from '../config-transfer/config-import.service';
import { toHistoryQueryItemDTO } from '../history-query-item-dto.utils';
import { toSouthConnectorItemDTO } from '../south-connector-dto.utils';
import { getErrorMessage, sanitizeFilename } from '../utils';
import type OIAnalyticsCommandServiceType from './oianalytics-command.service';
import type { toOIBusCommandDTO as toOIBusCommandDTOType } from './oianalytics-command.service';

const nodeRequire = createRequire(import.meta.url);

// --- mock instances ---
const logger = new PinoLogger();
const anotherLogger = new PinoLogger();
const oIAnalyticsCommandRepository = new OIAnalyticsCommandRepositoryMock();
const oIAnalyticsRegistrationService = new OIAnalyticsRegistrationServiceMock();
const oIAnalyticsMessageService = new OIAnalyticsMessageServiceMock();
const oIBusService = new OibusServiceMock();
const scanModeService = new ScanModeServiceMock();
const ipFilterService = new IpFilterServiceMock();
const certificateService = new CertificateServiceMock();
const southService = new SouthServiceMock();
const northService = new NorthServiceMock();
const historyQueryService = new HistoryQueryServiceMock();
const transformerService = new TransformerServiceMock();
const configImportService = new ConfigImportServiceMock();
const oIAnalyticsClient = new OianalyticsClientMock();
const encryptionService = new EncryptionServiceMock('', '');

// --- mocked utility modules (mutated in-place between tests) ---
const mockUtils = {
  delay: mock.fn(async () => undefined),
  getOIBusInfo: mock.fn(() => testData.engine.oIBusInfo),
  makeExecutable: mock.fn(async (_filePath: string) => undefined),
  unzip: mock.fn(),
  zipFile: mock.fn(async (_input: string, _entryName: string, output: string) => fs.writeFile(output, 'zip')),
  sanitizeFilename,
  getErrorMessage
};

let OIAnalyticsCommandService: typeof OIAnalyticsCommandServiceType;
let toOIBusCommandDTO: typeof toOIBusCommandDTOType;

before(() => {
  // third-party modules that get pulled transitively (must exist in cache before reload)
  mockModule(nodeRequire, 'undici', {
    __esModule: true,
    request: mock.fn(),
    ProxyAgent: function (options: unknown) {
      return { options, isMockProxyAgent: true };
    },
    Agent: function (options: unknown) {
      return { options, isMockAgent: true };
    }
  });

  mockModule(nodeRequire, 'node-opcua', {
    OPCUAClient: { createSession: mock.fn(async () => ({})) },
    ClientSubscription: { create: mock.fn() },
    ClientMonitoredItem: { create: mock.fn() },
    DataType: {},
    StatusCodes: {},
    SecurityPolicy: {},
    AttributeIds: {},
    UserTokenType: {},
    TimestampsToReturn: {},
    AggregateFunction: {},
    HistoryReadRequest: {},
    ReadRawModifiedDetails: {},
    ReadProcessedDetails: {},
    OPCUACertificateManager: function () {
      return {};
    },
    resolveNodeId: mock.fn((nodeId: unknown) => nodeId)
  });

  mockModule(nodeRequire, 'ssh2-sftp-client', {
    __esModule: true,
    default: function () {
      return {
        connect: mock.fn(),
        list: mock.fn(),
        put: mock.fn(),
        delete: mock.fn(),
        end: mock.fn(),
        exists: mock.fn(),
        fastGet: mock.fn()
      };
    }
  });

  mockModule(nodeRequire, '../utils', mockUtils);
  mockModule(nodeRequire, '../../web-server/controllers/validators/joi.validator', {
    default: class {
      validateSettings = mock.fn(async () => undefined);
      validate = mock.fn(async () => undefined);
    }
  });
  mockModule(nodeRequire, '../encryption.service', { encryptionService });

  const mod = reloadModule<{
    default: typeof OIAnalyticsCommandServiceType;
    toOIBusCommandDTO: typeof toOIBusCommandDTOType;
  }>(nodeRequire, './oianalytics-command.service');

  OIAnalyticsCommandService = mod.default;
  toOIBusCommandDTO = mod.toOIBusCommandDTO;
});

// Helper to reset ALL mock functions across all mock instances
function resetAllMocks() {
  // logger
  for (const fn of Object.values(logger)) {
    if (fn && typeof (fn as { mock?: unknown }).mock === 'object') {
      (fn as { mock: { resetCalls(): void } }).mock.resetCalls();
    }
  }
  for (const fn of Object.values(anotherLogger)) {
    if (fn && typeof (fn as { mock?: unknown }).mock === 'object') {
      (fn as { mock: { resetCalls(): void } }).mock.resetCalls();
    }
  }
  // repositories & services
  const mocks = [
    oIAnalyticsCommandRepository,
    oIAnalyticsRegistrationService,
    oIAnalyticsMessageService,
    oIBusService,
    scanModeService,
    ipFilterService,
    certificateService,
    southService,
    northService,
    historyQueryService,
    transformerService,
    configImportService,
    oIAnalyticsClient,
    encryptionService
  ];
  for (const m of mocks) {
    for (const val of Object.values(m as object)) {
      if (val && typeof val.mock === 'object') {
        val.mock.resetCalls();
      }
    }
  }
  // utils
  for (const val of Object.values(mockUtils)) {
    if (val && typeof (val as { mock?: unknown }).mock === 'object') {
      (val as { mock: { resetCalls(): void } }).mock.resetCalls();
    }
  }
}

const TEST_FOLDER = path.join(os.tmpdir(), `oibus-command-service-spec-${process.pid}`);
const LOGS_DATABASE_PATH = path.join(TEST_FOLDER, 'logs.db');
const TMP_FOLDER = path.join(TEST_FOLDER, 'tmp');

function makeService(ignoreRemoteUpdate = false, launcherVersion = testData.engine.settings.launcherVersion) {
  return new OIAnalyticsCommandService(
    oIAnalyticsCommandRepository,
    oIAnalyticsRegistrationService,
    oIAnalyticsMessageService,
    oIAnalyticsClient,
    oIBusService,
    scanModeService,
    ipFilterService,
    certificateService,
    southService,
    northService,
    historyQueryService,
    transformerService,
    configImportService,
    logger,
    'binaryFolder',
    LOGS_DATABASE_PATH,
    TMP_FOLDER,
    ignoreRemoteUpdate,
    launcherVersion
  );
}

describe('OIAnalytics Command Service', () => {
  let service: InstanceType<typeof OIAnalyticsCommandServiceType>;

  beforeEach(() => {
    resetAllMocks();
    mock.method(Date, 'now', () => new Date(testData.constants.dates.FAKE_NOW).getTime());

    oIBusService.getEngineSettings.mock.mockImplementation(() => testData.engine.settings);
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => testData.oIAnalytics.commands.oIBusList);
    // Second call of the constructor: no command interrupted by an unexpected stop
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => [], 1);
    oIAnalyticsCommandRepository.findById.mock.mockImplementation(() => testData.oIAnalytics.commands.oIBusList[0]);
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
    mockUtils.getOIBusInfo.mock.mockImplementation(() => testData.engine.oIBusInfo);

    service = makeService();
  });

  it('should fail the commands interrupted by an unexpected stop at startup', () => {
    resetAllMocks();
    oIBusService.getEngineSettings.mock.mockImplementation(() => testData.engine.settings);
    const interruptedCommand = testData.oIAnalytics.commands.oIBusList.find(command => command.type !== 'update-version')!;
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => []);
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => [interruptedCommand], 1);

    makeService();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.list.mock.calls[1].arguments, [
      { status: ['RUNNING'], types: [], ack: undefined, start: undefined, end: undefined }
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      interruptedCommand.id,
      'OIBus stopped unexpectedly while executing this command'
    ]);
    assert.ok(
      logger.warn.mock.calls.some(
        c =>
          c.arguments[0] ===
          `Command ${interruptedCommand.id} of type ${interruptedCommand.type} interrupted by an unexpected stop of OIBus: marked as errored`
      )
    );
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should get an OIAnalytics command', () => {
    const result = service.findById(testData.oIAnalytics.commands.oIBusList[0].id);

    assert.strictEqual(oIAnalyticsCommandRepository.findById.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.findById.mock.calls[0].arguments, [testData.oIAnalytics.commands.oIBusList[0].id]);
    assert.deepStrictEqual(result, testData.oIAnalytics.commands.oIBusList[0]);
  });

  it('should throw an error when OIAnalytics command does not exist', () => {
    oIAnalyticsCommandRepository.findById.mock.mockImplementation(() => null);

    assert.throws(
      () => service.findById(testData.oIAnalytics.commands.oIBusList[0].id),
      new NotFoundError(`OIAnalytics command "${testData.oIAnalytics.commands.oIBusList[0].id}" not found`)
    );
    assert.deepStrictEqual(oIAnalyticsCommandRepository.findById.mock.calls[0].arguments, [testData.oIAnalytics.commands.oIBusList[0].id]);
  });

  it('should properly start and stop service', async () => {
    assert.strictEqual(oIBusService.getEngineSettings.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.updateOIBusVersion.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand).commandContent.version.slice(1),
      testData.engine.settings.launcherVersion
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[0].arguments, [
      testData.oIAnalytics.commands.oIBusList[0].id,
      testData.constants.dates.FAKE_NOW,
      `OIBus updated to version ${(testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand).commandContent.version.slice(1)}, launcher updated to version ${testData.engine.settings.launcherVersion}`
    ]);

    // Prevent acknowledgeCommands/checkForCancelledCommands (called by refreshCommands in start())
    // from doing anything. findFirstToExecute already defaults to null so processNextCommand exits immediately.
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => []);
    mock.method(process, 'exit', () => undefined as never);
    mock.method(process, 'kill', () => undefined as unknown as void);

    await service.start();
    await service.stop();
    await flushPromises();

    // After start: one setTimeout scheduled; after stop: clearTimeout called
    // registrationEvent: REGISTERED -> schedules another timeout
    oIAnalyticsRegistrationService.registrationEvent.emit('updated');

    // registrationEvent with PENDING status -> no new setTimeout
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => testData.oIAnalytics.registration.pending);
    oIAnalyticsRegistrationService.registrationEvent.emit('updated');
  });

  it('should clear the pending refresh timeout and refresh again when registration is updated while running', async () => {
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => []);
    mock.method(process, 'exit', () => undefined as never);
    mock.method(process, 'kill', () => undefined as unknown as void);

    await service.start();
    // start() -> refreshCommands() scheduled a refreshCommandsTimeout since registration is REGISTERED
    const refreshCommandsSpy = mock.method(service, 'refreshCommands', async () => undefined);

    oIAnalyticsRegistrationService.registrationEvent.emit('updated');
    await flushPromises();

    assert.strictEqual(refreshCommandsSpy.mock.calls.length, 1);

    await service.stop();
  });

  it('should do nothing when processing the next command while stopped', async () => {
    await service.stop();
    oIAnalyticsCommandRepository.findFirstToExecute.mock.resetCalls();

    await service.processNextCommand();

    assert.strictEqual(oIAnalyticsCommandRepository.findFirstToExecute.mock.calls.length, 0);
  });

  it('should search commands', () => {
    const page = createPageFromArray(testData.oIAnalytics.commands.oIBusList, 1, 25);
    oIAnalyticsCommandRepository.search.mock.mockImplementation(() => page);

    const result = service.search({ types: [], status: [], page: 0, ack: undefined, start: undefined, end: undefined });
    assert.deepStrictEqual(result, page);
  });

  it('should delete command', () => {
    service.delete(testData.oIAnalytics.commands.oIBusList[0].id);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.delete.mock.calls[0].arguments, [testData.oIAnalytics.commands.oIBusList[0].id]);
  });

  it('should check commands', async () => {
    // Use fake timers so that setTimeout calls in refreshCommands are captured and never fire,
    // preventing async activity after the test ends.
    mock.timers.enable({ apis: ['setTimeout'] });

    service.acknowledgeCommands = mock.fn(async () => undefined);
    service.checkForCancelledCommands = mock.fn(async () => undefined);
    service.fetchNewCommands = mock.fn(async () => undefined);

    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(
      seq(
        () => testData.oIAnalytics.registration.completed,
        () => testData.oIAnalytics.registration.completed,
        () => testData.oIAnalytics.registration.pending
      )
    );

    service.refreshCommands();
    await service.refreshCommands();
    assert.ok(
      (logger.warn.mock.calls as Array<{ arguments: Array<string> }>).some(c =>
        c.arguments[0].startsWith('OIBus is already retrieving commands from OIAnalytics')
      )
    );
    await service.refreshCommands();
    assert.ok(
      (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(
        c => c.arguments[0] === "OIAnalytics not registered. OIBus won't retrieve commands"
      )
    );

    await flushPromises();
    // Reset fake timers — discards all pending setTimeout callbacks without firing them
    mock.timers.reset();
  });

  it('should not refresh commands when service is stopped', async () => {
    service.stop();
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.resetCalls();

    await service.refreshCommands();

    assert.strictEqual(oIAnalyticsRegistrationService.getRegistrationSettings.mock.calls.length, 0);
  });

  it('should fail to check commands and retry', async () => {
    service.fetchNewCommands = mock.fn(async () => {
      throw new Error('retrieve command error');
    });
    service.checkForCancelledCommands = mock.fn(async () => undefined);
    const acknowledgeCommandsMock = mock.fn(async () => undefined);
    service.acknowledgeCommands = acknowledgeCommandsMock;

    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => testData.oIAnalytics.registration.completed);

    await service.refreshCommands();
    assert.strictEqual(acknowledgeCommandsMock.mock.calls.length, 0);
    assert.ok((logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(c => c.arguments[0] === 'retrieve command error'));
    // Cancel the retry timer to prevent async activity after test ends
    await service.stop();
  });

  it('should display proper error message on AggregateError in refreshCommands', async () => {
    const networkError = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:4200')], '');
    service.fetchNewCommands = mock.fn(async () => {
      throw networkError;
    });
    service.checkForCancelledCommands = mock.fn(async () => undefined);
    service.acknowledgeCommands = mock.fn(async () => undefined);

    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => testData.oIAnalytics.registration.completed);

    await service.refreshCommands();

    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(c => c.arguments[0] === 'connect ECONNREFUSED 127.0.0.1:4200')
    );
    await service.stop();
  });

  it('should display proper error message for Error with cause in refreshCommands', async () => {
    const cause = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:4200')], '');
    const fetchError = Object.assign(new TypeError('fetch failed'), { cause });
    service.fetchNewCommands = mock.fn(async () => {
      throw fetchError;
    });
    service.checkForCancelledCommands = mock.fn(async () => undefined);
    service.acknowledgeCommands = mock.fn(async () => undefined);

    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => testData.oIAnalytics.registration.completed);

    await service.refreshCommands();

    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(
        c => c.arguments[0] === 'fetch failed: connect ECONNREFUSED 127.0.0.1:4200'
      )
    );
    await service.stop();
  });

  it('should send ack', async () => {
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList);
    await service.acknowledgeCommands(testData.oIAnalytics.registration.completed);

    assert.strictEqual(oIAnalyticsClient.updateCommandStatus.mock.calls.length, testData.oIAnalytics.commands.oIBusList.length);
    assert.strictEqual(oIAnalyticsCommandRepository.markAsAcknowledged.mock.calls.length, testData.oIAnalytics.commands.oIBusList.length);
    assert.ok(
      (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(
        c =>
          c.arguments[0] ===
          `Command ${testData.oIAnalytics.commands.oIBusList[0].id} of type ${testData.oIAnalytics.commands.oIBusList[0].type} acknowledged`
      )
    );
  });

  it('should not send ack if no command to ack', async () => {
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => []);
    await service.acknowledgeCommands(testData.oIAnalytics.registration.completed);

    assert.ok((logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(c => c.arguments[0] === 'No command to ack'));
  });

  it('should properly manage ack error', async () => {
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => [
      testData.oIAnalytics.commands.oIBusList[0],
      testData.oIAnalytics.commands.oIBusList[1]
    ]);
    oIAnalyticsClient.updateCommandStatus.mock.mockImplementation(
      seq(
        () => {
          throw new Error('error');
        },
        () => {
          throw new Error('404 - not found');
        }
      )
    );

    await service.acknowledgeCommands(testData.oIAnalytics.registration.completed);

    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(
        c =>
          c.arguments[0] ===
          `Error while acknowledging command ${testData.oIAnalytics.commands.oIBusList[0].id} of type ${testData.oIAnalytics.commands.oIBusList[0].type}: error`
      )
    );
    assert.strictEqual(logger.error.mock.calls.length, 2);
    assert.strictEqual(oIAnalyticsCommandRepository.markAsAcknowledged.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsAcknowledged.mock.calls[0].arguments, [
      testData.oIAnalytics.commands.oIBusList[1].id
    ]);
  });

  it('should display proper error message on AggregateError in acknowledgeCommands', async () => {
    const command = testData.oIAnalytics.commands.oIBusList[0];
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => [command]);
    const networkError = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:4200')], '');
    oIAnalyticsClient.updateCommandStatus.mock.mockImplementationOnce(async () => {
      throw networkError;
    });

    await service.acknowledgeCommands(testData.oIAnalytics.registration.completed);

    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(
        c =>
          c.arguments[0] === `Error while acknowledging command ${command.id} of type ${command.type}: connect ECONNREFUSED 127.0.0.1:4200`
      )
    );
    assert.strictEqual(oIAnalyticsCommandRepository.markAsAcknowledged.mock.calls.length, 0);
  });

  it('should check retrieved command', async () => {
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList);
    oIAnalyticsClient.retrieveCancelledCommands.mock.mockImplementationOnce(async () => testData.oIAnalytics.commands.oIAnalyticsList);

    await service.checkForCancelledCommands(testData.oIAnalytics.registration.completed);

    assert.strictEqual(oIAnalyticsClient.retrieveCancelledCommands.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsCommandRepository.cancel.mock.calls.length, testData.oIAnalytics.commands.oIAnalyticsList.length);
    assert.ok(
      (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(
        c =>
          c.arguments[0] ===
          `${testData.oIAnalytics.commands.oIAnalyticsList.length} commands cancelled among the ${testData.oIAnalytics.commands.oIBusList.length} pending commands`
      )
    );

    // error case
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList);
    oIAnalyticsClient.retrieveCancelledCommands.mock.mockImplementationOnce(async () => {
      throw new Error('error');
    });
    await assert.rejects(
      () => service.checkForCancelledCommands(testData.oIAnalytics.registration.completed),
      new Error('Error while checking PENDING commands status: error')
    );

    // empty case
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => []);
    await service.checkForCancelledCommands(testData.oIAnalytics.registration.completed);
    assert.ok(
      (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(c => c.arguments[0] === 'No command retrieved to check')
    );
  });

  it('should check retrieved command and cancel nothing', async () => {
    oIAnalyticsCommandRepository.list.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList);
    oIAnalyticsClient.retrieveCancelledCommands.mock.mockImplementationOnce(async () => []);

    await service.checkForCancelledCommands(testData.oIAnalytics.registration.completed);

    assert.strictEqual(oIAnalyticsClient.retrieveCancelledCommands.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsCommandRepository.cancel.mock.calls.length, 0);
    assert.strictEqual(logger.trace.mock.calls.length, 0);
  });

  it('should retrieve commands', async () => {
    oIAnalyticsClient.retrievePendingCommands.mock.mockImplementationOnce(async () => testData.oIAnalytics.commands.oIAnalyticsList);

    await service.fetchNewCommands(testData.oIAnalytics.registration.completed);

    assert.strictEqual(oIAnalyticsClient.retrievePendingCommands.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsCommandRepository.create.mock.calls.length, testData.oIAnalytics.commands.oIAnalyticsList.length);
    assert.ok(
      (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(
        c => c.arguments[0] === `${testData.oIAnalytics.commands.oIAnalyticsList.length} commands to add`
      )
    );

    oIAnalyticsClient.retrievePendingCommands.mock.mockImplementationOnce(async () => {
      throw new Error('error');
    });
    await assert.rejects(
      () => service.fetchNewCommands(testData.oIAnalytics.registration.completed),
      new Error('Error while retrieving commands: error')
    );
  });

  it('should retrieve commands and do nothing', async () => {
    oIAnalyticsClient.retrievePendingCommands.mock.mockImplementationOnce(async () => []);

    await service.fetchNewCommands(testData.oIAnalytics.registration.completed);

    assert.strictEqual(oIAnalyticsClient.retrievePendingCommands.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsCommandRepository.create.mock.calls.length, 0);
    assert.strictEqual(logger.trace.mock.calls.length, 0);
  });

  it('should execute update-version command without updating launcher', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[0]);
    const exitMock = mock.method(process, 'exit', () => undefined as never);
    mock.method(fs, 'unlink', async () => undefined);
    mock.method(fs, 'writeFile', async () => undefined);

    await service.processNextCommand();

    assert.strictEqual(oIAnalyticsRegistrationService.getRegistrationSettings.mock.calls.length, 2);
    assert.ok(oIAnalyticsCommandRepository.findFirstToExecute.mock.calls.length > 0);
    assert.strictEqual(oIAnalyticsCommandRepository.markAsRunning.mock.calls.length, 1);
    assert.ok(oIBusService.getEngineSettings.mock.calls.length > 0);
    assert.strictEqual(oIAnalyticsClient.downloadFile.mock.calls.length, 1);
    assert.strictEqual(mockUtils.unzip.mock.calls.length, 1);
    // the new binary is made executable, but not the launcher, which is not updated
    assert.deepStrictEqual(
      mockUtils.makeExecutable.mock.calls.map(call => call.arguments),
      [[path.resolve('binaryFolder', '..', 'update', 'binaries', 'oibus')]]
    );
    assert.strictEqual(mockUtils.delay.mock.calls.length, 1);
    assert.strictEqual(exitMock.mock.calls.length, 1);
  });

  it('should execute update-version command with launcher update', async () => {
    const launcherCommand: OIBusUpdateVersionCommand = {
      ...(testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand),
      commandContent: {
        version: 'v3.5.0-beta',
        assetId: 'assetId',
        backupFolders: 'cache/*',
        updateLauncher: true
      }
    };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementation(
      seq(
        () => launcherCommand, // first processNextCommand
        () => launcherCommand // second processNextCommand
      )
    );
    const killMock = mock.method(process, 'kill', () => true as unknown as void);
    const osTypeMock = mock.method(
      os,
      'type',
      seq(
        () => 'linux' as NodeJS.Platform,
        () => 'Windows_NT' as NodeJS.Platform
      )
    );
    const fsFsMock = mock.method(fs, 'rename', async () => undefined);
    mock.method(fs, 'unlink', async () => undefined);
    mock.method(fs, 'writeFile', async () => undefined);
    mock.method(process, 'exit', () => undefined as never);

    await service.processNextCommand();

    assert.strictEqual(oIAnalyticsClient.downloadFile.mock.calls.length, 1);
    assert.strictEqual(mockUtils.unzip.mock.calls.length, 1);
    assert.strictEqual(fsFsMock.mock.calls.length, 2);
    assert.ok(
      (fsFsMock.mock.calls as Array<{ arguments: [string, string] }>).some(
        c => c.arguments[0].includes('oibus-launcher') && c.arguments[1].includes('oibus-launcher_backup')
      )
    );
    // the new binary and launcher are made executable before replacing the current launcher
    assert.deepStrictEqual(
      mockUtils.makeExecutable.mock.calls.map(call => call.arguments),
      [
        [path.resolve('binaryFolder', '..', 'update', 'binaries', 'oibus')],
        [path.resolve('binaryFolder', '..', 'update', 'oibus-launcher')]
      ]
    );
    assert.strictEqual(osTypeMock.mock.calls.length, 1);
    assert.strictEqual(killMock.mock.calls.length, 1);

    await service.processNextCommand();
    assert.ok(
      (fsFsMock.mock.calls as Array<{ arguments: [string, string] }>).some(
        c => c.arguments[0].includes('oibus-launcher.exe') && c.arguments[1].includes('oibus-launcher_backup.exe')
      )
    );
  });

  it('should delete the zip file even when unzip fails', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[0]);
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);
    mockUtils.unzip.mock.mockImplementationOnce(() => {
      throw new Error('unzip error');
    });

    await service.processNextCommand();

    assert.strictEqual(unlinkMock.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls.length, 1);
    assert.ok((oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments[1] as string).includes('unzip error'));
  });

  it('should clean the update directory and propagate the error when writeFile fails after unzip', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[0]);
    mock.method(fs, 'unlink', async () => undefined);
    const rmMock = mock.method(fs, 'rm', async () => undefined);
    mock.method(fs, 'writeFile', async () => {
      throw new Error('disk full');
    });

    await service.processNextCommand();

    assert.strictEqual(rmMock.mock.calls.length, 1);
    assert.ok((rmMock.mock.calls[0].arguments[0] as string).endsWith('update'));
    assert.strictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls.length, 1);
    assert.ok((oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments[1] as string).includes('disk full'));
  });

  it('should restore the launcher backup and clean the update directory when the launcher swap fails', async () => {
    const launcherCommand: OIBusUpdateVersionCommand = {
      ...(testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand),
      commandContent: {
        version: 'v3.5.0-beta',
        assetId: 'assetId',
        backupFolders: 'cache/*',
        updateLauncher: true
      }
    };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => launcherCommand);
    mock.method(fs, 'unlink', async () => undefined);
    const rmMock = mock.method(fs, 'rm', async () => undefined);
    mock.method(os, 'type', () => 'Linux' as NodeJS.Platform);

    let renameCallCount = 0;
    const renameMock = mock.method(fs, 'rename', async () => {
      renameCallCount += 1;
      if (renameCallCount === 2) throw new Error('rename failed');
    });

    await service.processNextCommand();

    const renameArgs = renameMock.mock.calls as Array<{ arguments: [string, string] }>;
    // First rename: current launcher → backup
    assert.ok(renameArgs[0].arguments[1].includes('oibus-launcher_backup'));
    // Second rename: update/launcher → launcher (throws)
    assert.ok(renameArgs[1].arguments[0].includes('update'));
    // Third rename: restores backup → current launcher
    assert.ok(renameArgs[2].arguments[0].includes('oibus-launcher_backup'));
    assert.ok(renameArgs[2].arguments[1].endsWith('oibus-launcher'));
    // Update directory cleaned up
    assert.strictEqual(rmMock.mock.calls.length, 1);
    assert.ok((rmMock.mock.calls[0].arguments[0] as string).endsWith('update'));
    // Error propagated
    assert.strictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls.length, 1);
    assert.ok((oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments[1] as string).includes('rename failed'));
  });

  it('should not execute update-version command if a command is already being executed', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[0]);
    mock.method(process, 'exit', () => undefined as never);
    // Mock fs operations so they resolve as microtasks rather than real I/O,
    // allowing service1's async chain to reach delay() before we explicitly resolve it.
    mock.method(fs, 'unlink', async () => undefined);
    mock.method(fs, 'writeFile', async () => undefined);
    // Use a manually-resolvable deferred promise: service1 stays blocked at delay()
    // during the assertion, then we drain the microtask queue to confirm it reached
    // delay(), resolve it, and let the in-flight call clean up without leaving a
    // dangling async handle that would stall the test runner.
    let resolveDelay!: (value: PromiseLike<undefined> | undefined) => void;
    mockUtils.delay.mock.mockImplementationOnce(
      () =>
        new Promise<undefined>(resolve => {
          resolveDelay = resolve;
        })
    );

    service.processNextCommand();
    await service.processNextCommand();

    assert.ok(
      (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(c => c.arguments[0] === 'A command is already being executed')
    );

    // Drain all pending microtasks so service1's chain reaches delay() and resolveDelay is set.
    await flushPromises();
    // Let the in-flight processNextCommand finish cleanly.
    resolveDelay(undefined);
    await flushPromises();
  });

  it('should not execute a command if not registered', async () => {
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => ({
      ...JSON.parse(JSON.stringify(testData.oIAnalytics.registration.completed)),
      status: 'PENDING'
    }));

    await service.processNextCommand();

    assert.ok(
      (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(
        c => c.arguments[0] === "OIAnalytics not registered. OIBus won't retrieve commands"
      )
    );
  });

  it('should not execute a command if no command found', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => null);

    await service.processNextCommand();

    assert.ok((logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(c => c.arguments[0] === 'No command to execute'));
  });

  it('should execute update-engine-general command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[1]);

    await service.processNextCommand();

    assert.strictEqual(encryptionService.decryptTextWithPrivateKey.mock.calls.length, 0);
    assert.deepStrictEqual(oIBusService.updateEngineName.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[1] as OIBusUpdateEngineGeneralCommand).commandContent,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[1].id,
      testData.constants.dates.FAKE_NOW,
      'Engine name updated successfully'
    ]);
  });

  it('should execute update-engine-web-server command', async () => {
    const command: OIBusUpdateEngineWebServerCommand = {
      ...(testData.oIAnalytics.commands.oIBusList[1] as OIBusUpdateEngineGeneralCommand),
      type: 'update-engine-web-server',
      commandContent: testData.engine.webServerCommand
    };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(oIBusService.updateEngineWebServer.mock.calls[0].arguments, [testData.engine.webServerCommand, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Engine web server settings updated successfully'
    ]);
  });

  it('should execute update-engine-proxy command', async () => {
    const command: OIBusUpdateEngineProxyCommand = {
      ...(testData.oIAnalytics.commands.oIBusList[1] as OIBusUpdateEngineGeneralCommand),
      type: 'update-engine-proxy',
      commandContent: testData.engine.proxyCommand
    };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.strictEqual(encryptionService.decryptTextWithPrivateKey.mock.calls.length, 0);
    assert.deepStrictEqual(oIBusService.updateEngineProxy.mock.calls[0].arguments, [testData.engine.proxyCommand, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Engine proxy settings updated successfully'
    ]);
  });

  it('should execute update-engine-logger command', async () => {
    const command: OIBusUpdateEngineLoggerCommand = {
      ...(testData.oIAnalytics.commands.oIBusList[1] as OIBusUpdateEngineGeneralCommand),
      type: 'update-engine-logger',
      commandContent: testData.engine.loggerCommand
    };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.strictEqual(encryptionService.decryptTextWithPrivateKey.mock.calls.length, 0);
    assert.deepStrictEqual(oIBusService.updateEngineLogger.mock.calls[0].arguments, [testData.engine.loggerCommand, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Engine logger settings updated successfully'
    ]);
  });

  it('should execute update-engine-logger command with loki password', async () => {
    const command: OIBusUpdateEngineLoggerCommand = {
      ...(testData.oIAnalytics.commands.oIBusList[1] as OIBusUpdateEngineGeneralCommand),
      type: 'update-engine-logger',
      commandContent: JSON.parse(JSON.stringify(testData.engine.loggerCommand))
    };
    command.commandContent.loki.password = 'test';

    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(oIBusService.updateEngineLogger.mock.calls[0].arguments, [command.commandContent, 'oianalytics']);
    assert.strictEqual(encryptionService.decryptTextWithPrivateKey.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Engine logger settings updated successfully'
    ]);
  });

  it('should execute update-registration-settings command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[15]);

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsRegistrationService.editRegistrationSettings.mock.calls[0].arguments, [
      {
        host: testData.oIAnalytics.registration.completed.host,
        useProxy: testData.oIAnalytics.registration.completed.useProxy,
        proxyUrl: testData.oIAnalytics.registration.completed.proxyUrl,
        proxyUsername: testData.oIAnalytics.registration.completed.proxyUsername,
        proxyPassword: '',
        useApiGateway: testData.oIAnalytics.registration.completed.useApiGateway,
        apiGatewayHeaderKey: testData.oIAnalytics.registration.completed.apiGatewayHeaderKey,
        apiGatewayHeaderValue: '',
        apiGatewayBaseEndpoint: testData.oIAnalytics.registration.completed.apiGatewayBaseEndpoint,
        acceptUnauthorized: testData.oIAnalytics.registration.completed.acceptUnauthorized,
        commandRefreshInterval: (testData.oIAnalytics.commands.oIBusList[15] as OIBusUpdateRegistrationSettingsCommand).commandContent
          .commandRefreshInterval,
        commandRetryInterval: (testData.oIAnalytics.commands.oIBusList[15] as OIBusUpdateRegistrationSettingsCommand).commandContent
          .commandRetryInterval,
        messageRetryInterval: (testData.oIAnalytics.commands.oIBusList[15] as OIBusUpdateRegistrationSettingsCommand).commandContent
          .messageRetryInterval,
        commandPermissions: testData.oIAnalytics.registration.completed.commandPermissions
      },
      'oianalytics'
    ]);
    assert.strictEqual(oIAnalyticsRegistrationService.editRegistrationSettings.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[15].id,
      testData.constants.dates.FAKE_NOW,
      'Registration settings updated successfully'
    ]);
  });

  it('should execute update-registration-settings command and not enabling permissions if disabled', async () => {
    const registration: OIAnalyticsRegistration = {
      ...testData.oIAnalytics.registration.completed,
      commandPermissions: {
        updateVersion: false,
        restartEngine: false,
        regenerateCipherKeys: false,
        updateEngineSettings: false,
        importConfiguration: false,
        dumpMemory: false,
        retrieveLogsDatabase: false,
        updateRegistrationSettings: false,
        createScanMode: false,
        updateScanMode: false,
        deleteScanMode: false,
        createIpFilter: false,
        updateIpFilter: false,
        deleteIpFilter: false,
        createCertificate: false,
        updateCertificate: false,
        deleteCertificate: false,
        createHistoryQuery: false,
        updateHistoryQuery: false,
        deleteHistoryQuery: false,
        createOrUpdateHistoryItemsFromCsv: false,
        testHistoryNorthConnection: false,
        testHistorySouthConnection: false,
        testHistorySouthItem: false,
        createSouth: false,
        updateSouth: false,
        deleteSouth: false,
        createOrUpdateSouthItemsFromCsv: false,
        testSouthConnection: false,
        testSouthItem: false,
        createNorth: false,
        updateNorth: false,
        deleteNorth: false,
        testNorthConnection: false,
        setpoint: false,
        searchHistoryCacheContent: false,
        getHistoryCacheFileContent: false,
        updateHistoryCacheContent: false,
        searchNorthCacheContent: false,
        getNorthCacheFileContent: false,
        updateNorthCacheContent: false,
        createCustomTransformer: false,
        updateCustomTransformer: false,
        deleteCustomTransformer: false,
        testCustomTransformer: false
      }
    };

    // Call private method directly
    await (
      service as unknown as {
        executeUpdateRegistrationSettingsCommand(cmd: OIBusUpdateRegistrationSettingsCommand, reg: OIAnalyticsRegistration): Promise<void>;
      }
    ).executeUpdateRegistrationSettingsCommand(
      testData.oIAnalytics.commands.oIBusList[15] as OIBusUpdateRegistrationSettingsCommand,
      registration
    );

    assert.deepStrictEqual(oIAnalyticsRegistrationService.editRegistrationSettings.mock.calls[0].arguments, [
      {
        host: registration.host,
        useProxy: registration.useProxy,
        proxyUrl: registration.proxyUrl,
        proxyUsername: registration.proxyUsername,
        proxyPassword: '',
        useApiGateway: registration.useApiGateway,
        apiGatewayHeaderKey: registration.apiGatewayHeaderKey,
        apiGatewayHeaderValue: '',
        apiGatewayBaseEndpoint: registration.apiGatewayBaseEndpoint,
        acceptUnauthorized: registration.acceptUnauthorized,
        commandRefreshInterval: (testData.oIAnalytics.commands.oIBusList[15] as OIBusUpdateRegistrationSettingsCommand).commandContent
          .commandRefreshInterval,
        commandRetryInterval: (testData.oIAnalytics.commands.oIBusList[15] as OIBusUpdateRegistrationSettingsCommand).commandContent
          .commandRetryInterval,
        messageRetryInterval: (testData.oIAnalytics.commands.oIBusList[15] as OIBusUpdateRegistrationSettingsCommand).commandContent
          .messageRetryInterval,
        commandPermissions: registration.commandPermissions
      },
      'oianalytics'
    ]);
    assert.strictEqual(oIAnalyticsRegistrationService.editRegistrationSettings.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[15].id,
      testData.constants.dates.FAKE_NOW,
      'Registration settings updated successfully'
    ]);
  });

  it('should execute restart-engine command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[2]);
    const exitMock = mock.method(process, 'exit', () => undefined as never);

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[2].id,
      testData.constants.dates.FAKE_NOW,
      'OIBus restarted'
    ]);
    assert.strictEqual(mockUtils.delay.mock.calls.length, 1);
    assert.strictEqual(exitMock.mock.calls.length, 1);
  });

  describe('import-configuration command', () => {
    const command = {
      id: 'importConfigurationId',
      type: 'import-configuration',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: { fileId: 'fileId' }
    } as OIBusImportConfigurationCommand;
    const configuration = { oibusVersion: '3.10.0', exportedAt: testData.constants.dates.FAKE_NOW, config: {} };

    beforeEach(() => {
      oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
      oIAnalyticsClient.retrieveConfigurationFile.mock.mockImplementationOnce(async () => JSON.stringify(configuration));
    });

    it('should import the configuration downloaded from OIAnalytics and restart', async () => {
      const exitMock = mock.method(process, 'exit', () => undefined as never);
      const result = {
        fromVersion: '3.9.0',
        toVersion: '3.10.0',
        appliedUpgrades: [],
        warnings: ['warning'],
        newPort: null,
        newProtocol: null
      };
      configImportService.importConfigurationFromOIAnalytics.mock.mockImplementationOnce(async () => result);

      await service.processNextCommand();

      assert.deepStrictEqual(oIAnalyticsClient.retrieveConfigurationFile.mock.calls[0].arguments, [
        testData.oIAnalytics.registration.completed,
        'fileId'
      ]);
      assert.deepStrictEqual(configImportService.importConfigurationFromOIAnalytics.mock.calls[0].arguments, [configuration]);
      assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
        command.id,
        testData.constants.dates.FAKE_NOW,
        JSON.stringify(result)
      ]);
      assert.strictEqual(mockUtils.delay.mock.calls.length, 1);
      assert.strictEqual(exitMock.mock.calls.length, 1);
    });

    it('should fail when the configuration file is not valid JSON', async () => {
      oIAnalyticsClient.retrieveConfigurationFile.mock.mockImplementationOnce(async () => 'not json', 0);

      await service.processNextCommand();

      assert.strictEqual(configImportService.importConfigurationFromOIAnalytics.mock.calls.length, 0);
      assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
        command.id,
        'Configuration file fileId is not valid JSON'
      ]);
    });

    it('should report the validation errors of the configuration', async () => {
      configImportService.importConfigurationFromOIAnalytics.mock.mockImplementationOnce(async () => {
        throw new ConfigImportError('Configuration is invalid', [
          { scope: 'south', entityName: 'MySouth', message: 'host is required' },
          { scope: 'engine', message: 'port is required' }
        ]);
      });

      await service.processNextCommand();

      assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
        command.id,
        'Configuration is invalid\n- south "MySouth": host is required\n- engine: port is required'
      ]);
    });

    it('should report the error of an import without validation errors', async () => {
      configImportService.importConfigurationFromOIAnalytics.mock.mockImplementationOnce(async () => {
        throw new ConfigImportError('Export from a newer OIBus');
      });

      await service.processNextCommand();

      assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [command.id, 'Export from a newer OIBus']);
    });

    it('should not import the configuration without permission', async () => {
      oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => ({
        ...testData.oIAnalytics.registration.completed,
        commandPermissions: { ...testData.oIAnalytics.registration.completed.commandPermissions, importConfiguration: false }
      }));

      await service.processNextCommand();

      assert.strictEqual(oIAnalyticsClient.retrieveConfigurationFile.mock.calls.length, 0);
      assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
        command.id,
        `Command ${command.id} of type ${command.type} is not authorized`
      ]);
    });
  });

  describe('commands uploading a file', () => {
    const baseCommand = {
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null
    };
    const dumpMemoryCommand = { ...baseCommand, id: 'dumpMemoryId', type: 'dump-memory' } as OIBusDumpMemoryCommand;
    const retrieveLogsDatabaseCommand = {
      ...baseCommand,
      id: 'retrieveLogsDatabaseId',
      type: 'retrieve-logs-database'
    } as OIBusRetrieveLogsDatabaseCommand;
    const engineName = sanitizeFilename(testData.engine.settings.general.name);

    beforeEach(async () => {
      await fs.mkdir(TEST_FOLDER, { recursive: true });
    });

    afterEach(async () => {
      await fs.rm(TEST_FOLDER, { recursive: true, force: true });
    });

    it('should upload a zipped memory dump', async () => {
      oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => dumpMemoryCommand);
      const writeHeapSnapshot = mock.method(v8, 'writeHeapSnapshot', (filePath: string) => {
        writeFileSync(filePath, 'heap snapshot');
        return filePath;
      });

      await service.processNextCommand();

      const filename = `heapdump-${engineName}-2021_01_02_00_00_00.zip`;
      const [snapshotPath, entryName, zipPath] = mockUtils.zipFile.mock.calls[0].arguments;
      assert.deepStrictEqual(writeHeapSnapshot.mock.calls[0].arguments, [snapshotPath]);
      assert.strictEqual(entryName, `heapdump-${engineName}-2021_01_02_00_00_00.heapsnapshot`);
      assert.strictEqual(path.basename(zipPath), filename);
      assert.deepStrictEqual(oIAnalyticsClient.uploadCommandFile.mock.calls[0].arguments, [
        testData.oIAnalytics.registration.completed,
        dumpMemoryCommand.id,
        zipPath,
        filename
      ]);
      assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
        dumpMemoryCommand.id,
        testData.constants.dates.FAKE_NOW,
        JSON.stringify({ fileId: 'fileId', filename, compressedSize: 'zip'.length, uncompressedSize: 'heap snapshot'.length })
      ]);
      assert.deepStrictEqual(await fs.readdir(TMP_FOLDER), [], 'temporary files removed');
    });

    it('should upload a zipped copy of the logs database', async () => {
      const logsDatabase = new Database(LOGS_DATABASE_PATH);
      logsDatabase.exec(`CREATE TABLE logs (message TEXT); INSERT INTO logs VALUES ('log message');`);
      logsDatabase.close();
      oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => retrieveLogsDatabaseCommand);
      let copiedLogs: unknown;
      mockUtils.zipFile.mock.mockImplementationOnce(async (input: string, _entryName: string, output: string) => {
        const copy = new Database(input, { readonly: true });
        copiedLogs = copy.prepare('SELECT message FROM logs').all();
        copy.close();
        await fs.writeFile(output, 'zip');
      });

      await service.processNextCommand();

      const filename = `logs-${engineName}-2021_01_02_00_00_00.zip`;
      assert.deepStrictEqual(copiedLogs, [{ message: 'log message' }]);
      assert.strictEqual(mockUtils.zipFile.mock.calls[0].arguments[1], 'logs.db');
      assert.strictEqual(oIAnalyticsClient.uploadCommandFile.mock.calls[0].arguments[3], filename);
      const result = JSON.parse(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments[2] as string);
      assert.strictEqual(result.fileId, 'fileId');
      assert.strictEqual(result.filename, filename);
      assert.strictEqual(result.compressedSize, 'zip'.length);
      assert.ok(result.uncompressedSize > 0);
      assert.deepStrictEqual(await fs.readdir(TMP_FOLDER), [], 'temporary files removed');
    });

    it('should remove the temporary files when the upload fails', async () => {
      oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => dumpMemoryCommand);
      mock.method(v8, 'writeHeapSnapshot', (filePath: string) => {
        writeFileSync(filePath, 'heap snapshot');
        return filePath;
      });
      oIAnalyticsClient.uploadCommandFile.mock.mockImplementationOnce(async () => {
        throw new Error('413 - Payload Too Large');
      });

      await service.processNextCommand();

      assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
        dumpMemoryCommand.id,
        '413 - Payload Too Large'
      ]);
      assert.deepStrictEqual(await fs.readdir(TMP_FOLDER), []);
    });

    for (const [command, permission] of [
      [dumpMemoryCommand, 'dumpMemory'],
      [retrieveLogsDatabaseCommand, 'retrieveLogsDatabase']
    ] as const) {
      it(`should not execute ${command.type} command without permission`, async () => {
        oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
        oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => ({
          ...testData.oIAnalytics.registration.completed,
          commandPermissions: { ...testData.oIAnalytics.registration.completed.commandPermissions, [permission]: false }
        }));

        await service.processNextCommand();

        assert.strictEqual(oIAnalyticsClient.uploadCommandFile.mock.calls.length, 0);
        assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
          command.id,
          `Command ${command.id} of type ${command.type} is not authorized`
        ]);
      });
    }
  });

  it('should execute update-scan-mode command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[3]);

    await service.processNextCommand();

    assert.deepStrictEqual(scanModeService.update.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[3] as OIBusUpdateScanModeCommand).scanModeId,
      (testData.oIAnalytics.commands.oIBusList[3] as OIBusUpdateScanModeCommand).commandContent,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[3].id,
      testData.constants.dates.FAKE_NOW,
      'Scan mode updated successfully'
    ]);
  });

  it('should execute update-south command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[4]);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: (testData.oIAnalytics.commands.oIBusList[4] as OIBusUpdateSouthConnectorCommand).commandContent.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(southService.update.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[4] as OIBusUpdateSouthConnectorCommand).southConnectorId,
      (testData.oIAnalytics.commands.oIBusList[4] as OIBusUpdateSouthConnectorCommand).commandContent,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[4].id,
      testData.constants.dates.FAKE_NOW,
      'South connector updated successfully'
    ]);
  });

  it('should execute update-north command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[5]);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: (testData.oIAnalytics.commands.oIBusList[5] as OIBusUpdateNorthConnectorCommand).commandContent.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(northService.update.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[5] as OIBusUpdateNorthConnectorCommand).northConnectorId,
      (testData.oIAnalytics.commands.oIBusList[5] as OIBusUpdateNorthConnectorCommand).commandContent,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[5].id,
      testData.constants.dates.FAKE_NOW,
      'North connector updated successfully'
    ]);
  });

  it('should execute delete-scan-mode command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[6]);

    await service.processNextCommand();

    assert.deepStrictEqual(scanModeService.delete.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[6] as OIBusDeleteScanModeCommand).scanModeId,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[6].id,
      testData.constants.dates.FAKE_NOW,
      'Scan mode deleted successfully'
    ]);
  });

  it('should execute delete-south command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[7]);

    await service.processNextCommand();

    assert.deepStrictEqual(southService.delete.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[7] as OIBusDeleteSouthConnectorCommand).southConnectorId,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[7].id,
      testData.constants.dates.FAKE_NOW,
      'South connector deleted successfully'
    ]);
  });

  it('should execute delete-north command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[8]);

    await service.processNextCommand();

    assert.deepStrictEqual(northService.delete.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[8] as OIBusDeleteNorthConnectorCommand).northConnectorId,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[8].id,
      testData.constants.dates.FAKE_NOW,
      'North connector deleted successfully'
    ]);
  });

  it('should execute create-scan-mode command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[9]);

    await service.processNextCommand();

    assert.deepStrictEqual(scanModeService.create.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[9] as OIBusCreateScanModeCommand).commandContent,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[9].id,
      testData.constants.dates.FAKE_NOW,
      'Scan mode created successfully'
    ]);
  });

  it('should execute create-scan-mode command with old-style payload missing type, cron, interval and activationWindow', async () => {
    const oldStyleCommandContent = {
      name: 'my new scan mode',
      description: 'another scan mode'
    } as ScanModeCommandDTO;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => ({
      ...(testData.oIAnalytics.commands.oIBusList[9] as OIBusCreateScanModeCommand),
      commandContent: oldStyleCommandContent
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(scanModeService.create.mock.calls[0].arguments, [
      {
        name: 'my new scan mode',
        description: 'another scan mode',
        type: 'cron',
        cron: '',
        interval: null,
        activationWindow: null
      },
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[9].id,
      testData.constants.dates.FAKE_NOW,
      'Scan mode created successfully'
    ]);
  });

  it('should execute create-scan-mode command with new-style interval payload, defaulting only the missing cron', async () => {
    const newStyleCommandContent = {
      name: 'my new interval scan mode',
      description: 'an interval scan mode',
      type: 'interval',
      interval: { value: 30, unit: 's' },
      activationWindow: { dateRange: { start: '2026-08-01T00:00:00.000Z', end: null } }
    } as ScanModeCommandDTO;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => ({
      ...(testData.oIAnalytics.commands.oIBusList[9] as OIBusCreateScanModeCommand),
      commandContent: newStyleCommandContent
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(scanModeService.create.mock.calls[0].arguments, [
      {
        name: 'my new interval scan mode',
        description: 'an interval scan mode',
        type: 'interval',
        cron: '',
        interval: { value: 30, unit: 's' },
        activationWindow: { dateRange: { start: '2026-08-01T00:00:00.000Z', end: null } }
      },
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[9].id,
      testData.constants.dates.FAKE_NOW,
      'Scan mode created successfully'
    ]);
  });

  it('should execute update-scan-mode command with old-style payload missing type, cron, interval and activationWindow', async () => {
    const oldStyleCommandContent = {
      name: 'my scan mode',
      description: 'a scan mode'
    } as ScanModeCommandDTO;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => ({
      ...(testData.oIAnalytics.commands.oIBusList[3] as OIBusUpdateScanModeCommand),
      commandContent: oldStyleCommandContent
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(scanModeService.update.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[3] as OIBusUpdateScanModeCommand).scanModeId,
      {
        name: 'my scan mode',
        description: 'a scan mode',
        type: 'cron',
        cron: '',
        interval: null,
        activationWindow: null
      },
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[3].id,
      testData.constants.dates.FAKE_NOW,
      'Scan mode updated successfully'
    ]);
  });

  it('should execute update-scan-mode command keeping an explicit cron and not defaulting already-present fields', async () => {
    const explicitCronCommandContent = {
      name: 'my scan mode',
      description: 'a scan mode',
      type: 'cron',
      cron: '0 0 * * * *',
      interval: null,
      activationWindow: null
    } as ScanModeCommandDTO;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => ({
      ...(testData.oIAnalytics.commands.oIBusList[3] as OIBusUpdateScanModeCommand),
      commandContent: explicitCronCommandContent
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(scanModeService.update.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[3] as OIBusUpdateScanModeCommand).scanModeId,
      {
        name: 'my scan mode',
        description: 'a scan mode',
        type: 'cron',
        cron: '0 0 * * * *',
        interval: null,
        activationWindow: null
      },
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[3].id,
      testData.constants.dates.FAKE_NOW,
      'Scan mode updated successfully'
    ]);
  });

  it('should execute create-south command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[10]);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: (testData.oIAnalytics.commands.oIBusList[10] as OIBusCreateSouthConnectorCommand).commandContent.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(southService.create.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[10] as OIBusCreateSouthConnectorCommand).commandContent,
      null,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[10].id,
      testData.constants.dates.FAKE_NOW,
      'South connector created successfully'
    ]);
  });

  it('should execute create-north command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[11]);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: (testData.oIAnalytics.commands.oIBusList[11] as OIBusCreateNorthConnectorCommand).commandContent.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(northService.create.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[11] as OIBusCreateNorthConnectorCommand).commandContent,
      null,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[11].id,
      testData.constants.dates.FAKE_NOW,
      'North connector created successfully'
    ]);
  });

  it('should execute create-or-update-south-items-from-csv command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[14]);
    southService.findById.mock.mockImplementationOnce(() => testData.south.list[0]);
    southService.checkImportItems.mock.mockImplementationOnce(async () => ({
      items: testData.south.list[0].items.map(item =>
        toSouthConnectorItemDTO(item, testData.south.list[0].type, (id: string) => ({ id, friendlyName: id }))
      ) as Array<SouthConnectorItemDTO>,
      errors: [] as Array<{ item: Record<string, string>; error: string }>
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(southService.findById.mock.calls[0].arguments, [
      (testData.oIAnalytics.commands.oIBusList[14] as OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand).southConnectorId
    ]);
    assert.deepStrictEqual(southService.checkImportItems.mock.calls[0].arguments, [
      testData.south.list[0].type,
      (testData.oIAnalytics.commands.oIBusList[14] as OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand).commandContent.csvContent,
      (testData.oIAnalytics.commands.oIBusList[14] as OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand).commandContent.delimiter,
      testData.south.list[0].items.map(item =>
        toSouthConnectorItemDTO(item, testData.south.list[0].type, (id: string) => ({ id, friendlyName: id }))
      )
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[14].id,
      testData.constants.dates.FAKE_NOW,
      `2 items imported on South connector ${testData.south.list[0].name}`
    ]);
  });

  it('should execute create-or-update-south-items-from-csv command and keep the group and history settings of items', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[14]);
    southService.findById.mock.mockImplementationOnce(() => testData.south.list[0]);
    const [itemWithScanMode, itemInGroup] = testData.south.list[0].items.map(item =>
      toSouthConnectorItemDTO(item, testData.south.list[0].type, (id: string) => ({ id, friendlyName: id }))
    ) as Array<SouthConnectorItemDTO>;
    // checkImportItems only knows the group name of an item, and an item of a group may have no scan mode of its own
    southService.checkImportItems.mock.mockImplementationOnce(async () => ({
      items: [
        { ...itemWithScanMode, maxReadInterval: 3600, readDelay: 200, startTimeOffset: 10, endTimeOffset: 5, recoveryStrategy: 'oldest' },
        {
          ...itemInGroup,
          scanMode: null,
          group: { id: '', standardSettings: { name: 'group1' } } as SouthItemGroupDTO,
          syncWithGroup: true
        }
      ] as Array<SouthConnectorItemDTO>,
      errors: [] as Array<{ item: Record<string, string>; error: string }>
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(southService.importItems.mock.calls[0].arguments, [
      testData.south.list[0].id,
      [
        {
          id: itemWithScanMode.id,
          enabled: itemWithScanMode.enabled,
          name: itemWithScanMode.name,
          settings: itemWithScanMode.settings,
          scanModeId: itemWithScanMode.scanMode!.id,
          scanModeName: null,
          groupId: null,
          groupName: null,
          syncWithGroup: false,
          maxReadInterval: 3600,
          readDelay: 200,
          startTimeOffset: 10,
          endTimeOffset: 5,
          recoveryStrategy: 'oldest'
        },
        {
          id: itemInGroup.id,
          enabled: itemInGroup.enabled,
          name: itemInGroup.name,
          settings: itemInGroup.settings,
          scanModeId: null,
          scanModeName: null,
          groupId: null,
          groupName: 'group1',
          syncWithGroup: true,
          maxReadInterval: itemInGroup.maxReadInterval,
          readDelay: itemInGroup.readDelay,
          startTimeOffset: itemInGroup.startTimeOffset,
          endTimeOffset: itemInGroup.endTimeOffset,
          recoveryStrategy: itemInGroup.recoveryStrategy
        }
      ],
      'oianalytics',
      false
    ]);
  });

  it('should execute create-or-update-south-items-from-csv command and throw an error if south not found', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[14]);
    southService.findById.mock.mockImplementationOnce((southId: string) => {
      throw new Error(`South connector ${southId} not found`);
    });

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      testData.oIAnalytics.commands.oIBusList[14].id,
      `South connector ${(testData.oIAnalytics.commands.oIBusList[14] as OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand).southConnectorId} not found`
    ]);
  });

  it('should execute create-or-update-south-items-from-csv command and error when south connector resolves to a falsy value', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[14]);
    southService.findById.mock.mockImplementationOnce(() => null as never);

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      testData.oIAnalytics.commands.oIBusList[14].id,
      `South connector ${(testData.oIAnalytics.commands.oIBusList[14] as OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand).southConnectorId} not found`
    ]);
    assert.strictEqual(southService.checkImportItems.mock.calls.length, 0);
  });

  it('should execute create-or-update-south-items-from-csv command with an item that has no scan mode', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[14]);
    southService.findById.mock.mockImplementationOnce(() => testData.south.list[0]);
    const itemWithoutScanMode = {
      ...toSouthConnectorItemDTO(testData.south.list[0].items[0], testData.south.list[0].type, (id: string) => ({
        id,
        friendlyName: id
      })),
      scanMode: null
    } as unknown as SouthConnectorItemDTO;
    southService.checkImportItems.mock.mockImplementationOnce(async () => ({
      items: [itemWithoutScanMode],
      errors: [] as Array<{ item: Record<string, string>; error: string }>
    }));

    await service.processNextCommand();

    assert.deepStrictEqual((southService.importItems.mock.calls[0].arguments as Array<unknown>)[1], [
      {
        id: itemWithoutScanMode.id,
        enabled: itemWithoutScanMode.enabled,
        name: itemWithoutScanMode.name,
        settings: itemWithoutScanMode.settings,
        scanModeId: null,
        scanModeName: null
      }
    ]);
  });

  it('should execute create-or-update-south-items-from-csv command with item errors', async () => {
    const command: OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand = JSON.parse(
      JSON.stringify(testData.oIAnalytics.commands.oIBusList[14])
    );
    command.commandContent.deleteItemsNotPresent = true;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.findById.mock.mockImplementationOnce(() => testData.south.list[0]);
    southService.checkImportItems.mock.mockImplementationOnce(async () => ({
      items: testData.south.list[0].items.map(item =>
        toSouthConnectorItemDTO(item, testData.south.list[0].type, (id: string) => ({ id, friendlyName: id }))
      ) as Array<SouthConnectorItemDTO>,
      errors: [
        { item: { name: 'item1' } as Record<string, string>, error: 'error1' },
        { item: { name: 'item2' } as Record<string, string>, error: 'error2' }
      ]
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(southService.checkImportItems.mock.calls[0].arguments, [
      testData.south.list[0].type,
      (testData.oIAnalytics.commands.oIBusList[14] as OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand).commandContent.csvContent,
      (testData.oIAnalytics.commands.oIBusList[14] as OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand).commandContent.delimiter,
      []
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      testData.oIAnalytics.commands.oIBusList[14].id,
      `Error when checking csv items:\nitem1: error1\nitem2: error2`
    ]);
  });

  it('should catch error when execution fails', async () => {
    const command = testData.oIAnalytics.commands.oIBusList[11];
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: (testData.oIAnalytics.commands.oIBusList[11] as OIBusCreateNorthConnectorCommand).commandContent.type
      }
    ]);
    northService.create.mock.mockImplementationOnce(async () => {
      throw new Error('command execution error');
    });

    await service.processNextCommand();

    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(
        c =>
          c.arguments[0] ===
          `Error while executing command ${command.id} (retrieved ${command.retrievedDate}) of type ${command.type}. Error: command execution error`
      )
    );
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [command.id, 'command execution error']);
  });

  it('should display proper error message on AggregateError during command execution', async () => {
    const command = testData.oIAnalytics.commands.oIBusList[11];
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: (testData.oIAnalytics.commands.oIBusList[11] as OIBusCreateNorthConnectorCommand).commandContent.type
      }
    ]);
    const networkError = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:4200')], '');
    northService.create.mock.mockImplementationOnce(async () => {
      throw networkError;
    });

    await service.processNextCommand();

    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(
        c =>
          c.arguments[0] ===
          `Error while executing command ${command.id} (retrieved ${command.retrievedDate}) of type ${command.type}. Error: connect ECONNREFUSED 127.0.0.1:4200`
      )
    );
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      'connect ECONNREFUSED 127.0.0.1:4200'
    ]);
  });

  it('should display proper error message on AggregateError in sendPendingAcks', async () => {
    // Run a command successfully so it gets enqueued for ack, then fail the ack with AggregateError
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[1]);
    const networkError = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:4200')], '');
    oIAnalyticsClient.updateCommandStatus.mock.mockImplementationOnce(async () => {
      throw networkError;
    });

    await service.processNextCommand();

    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(c =>
        c.arguments[0].includes('connect ECONNREFUSED 127.0.0.1:4200')
      )
    );
    assert.strictEqual(oIAnalyticsCommandRepository.markAsAcknowledged.mock.calls.length, 0);
    // Cancel the scheduled retry to prevent async activity after the test ends
    await service.stop();
  });

  it('sendPendingAcks should do nothing when the service is stopped', async () => {
    const internal = service as unknown as {
      sendPendingAcks(): Promise<void>;
      ackQueue: Map<string, unknown>;
    };
    internal.ackQueue.set(testData.oIAnalytics.commands.oIBusList[0].id, testData.oIAnalytics.commands.oIBusList[0]);
    await service.stop();

    await internal.sendPendingAcks();

    assert.strictEqual(oIAnalyticsClient.updateCommandStatus.mock.calls.length, 0);
  });

  it('sendPendingAcks should do nothing when the ack queue is empty', async () => {
    const internal = service as unknown as { sendPendingAcks(): Promise<void> };

    await internal.sendPendingAcks();

    assert.strictEqual(oIAnalyticsRegistrationService.getRegistrationSettings.mock.calls.length, 0);
    assert.strictEqual(oIAnalyticsClient.updateCommandStatus.mock.calls.length, 0);
  });

  it('sendPendingAcks should clear a pending retry timeout before flushing', async () => {
    const internal = service as unknown as {
      sendPendingAcks(): Promise<void>;
      ackQueue: Map<string, unknown>;
      ackRetryTimeout: ReturnType<typeof setTimeout> | null;
    };
    internal.ackQueue.set(testData.oIAnalytics.commands.oIBusList[0].id, testData.oIAnalytics.commands.oIBusList[0]);
    internal.ackRetryTimeout = setTimeout(() => undefined, 100_000);

    await internal.sendPendingAcks();

    assert.strictEqual(internal.ackRetryTimeout, null);
    assert.strictEqual(oIAnalyticsClient.updateCommandStatus.mock.calls.length, 1);
  });

  it('sendPendingAcks should treat a 404 as already acknowledged and clear the queue', async () => {
    const internal = service as unknown as {
      sendPendingAcks(): Promise<void>;
      ackQueue: Map<string, unknown>;
    };
    internal.ackQueue.set(testData.oIAnalytics.commands.oIBusList[0].id, testData.oIAnalytics.commands.oIBusList[0]);
    oIAnalyticsClient.updateCommandStatus.mock.mockImplementationOnce(async () => {
      throw new Error('404 - not found');
    });

    await internal.sendPendingAcks();

    assert.strictEqual(oIAnalyticsCommandRepository.markAsAcknowledged.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsAcknowledged.mock.calls[0].arguments, [
      testData.oIAnalytics.commands.oIBusList[0].id
    ]);
    assert.strictEqual(internal.ackQueue.size, 0);
  });

  it('should not execute command if target version is not the same', async () => {
    const command = testData.oIAnalytics.commands.oIBusList[11];
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.getEngineSettings.mock.mockImplementationOnce(() => ({
      ...testData.engine.settings,
      version: 'bad version'
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `Wrong target version: ${command.targetVersion} for OIBus version bad version`
    ]);
  });

  it('should not execute command if permission is not right', async () => {
    const command = testData.oIAnalytics.commands.oIBusList[11];
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => ({
      ...testData.oIAnalytics.registration.completed,
      commandPermissions: {
        ...testData.oIAnalytics.registration.completed.commandPermissions,
        createNorth: false
      }
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `Command ${command.id} of type ${command.type} is not authorized`
    ]);
  });

  it('should execute regenerate-cipher-keys command', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[12]);
    mock.method(crypto, 'generateKeyPairSync', () => ({ publicKey: 'public key', privateKey: 'private key' }));

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsRegistrationService.updateKeys.mock.calls[0].arguments, ['private key', 'public key', 'oianalytics']);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      testData.oIAnalytics.commands.oIBusList[12].id,
      testData.constants.dates.FAKE_NOW,
      'OIAnalytics keys reloaded'
    ]);
  });

  it('should execute create-ip-filter command', async () => {
    const command: OIBusCreateIPFilterCommand = {
      id: 'createIpFilterId',
      type: 'create-ip-filter',
      targetVersion: testData.engine.settings.version,
      commandContent: {} as IPFilterCommandDTO
    } as OIBusCreateIPFilterCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(ipFilterService.create.mock.calls[0].arguments, [command.commandContent, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'IP Filter created successfully'
    ]);
  });

  it('should execute update-ip-filter command', async () => {
    const command: OIBusUpdateIPFilterCommand = {
      id: 'updateIpFilterId',
      type: 'update-ip-filter',
      targetVersion: testData.engine.settings.version,
      ipFilterId: 'ipFilterId',
      commandContent: {} as IPFilterCommandDTO
    } as OIBusUpdateIPFilterCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(ipFilterService.update.mock.calls[0].arguments, [command.ipFilterId, command.commandContent, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'IP Filter updated successfully'
    ]);
  });

  it('should execute delete-ip-filter command', async () => {
    const command: OIBusDeleteIPFilterCommand = {
      id: 'deleteIpFilterId',
      type: 'delete-ip-filter',
      targetVersion: testData.engine.settings.version,
      ipFilterId: 'ipFilterId'
    } as OIBusDeleteIPFilterCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(ipFilterService.delete.mock.calls[0].arguments, [command.ipFilterId, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'IP Filter deleted successfully'
    ]);
  });

  it('should execute create-certificate command', async () => {
    const command: OIBusCreateCertificateCommand = {
      id: 'createCertificateId',
      type: 'create-certificate',
      targetVersion: testData.engine.settings.version,
      commandContent: {} as CertificateCommandDTO
    } as OIBusCreateCertificateCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(certificateService.create.mock.calls[0].arguments, [command.commandContent, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Certificate created successfully'
    ]);
  });

  it('should execute update-certificate command', async () => {
    const command: OIBusUpdateCertificateCommand = {
      id: 'updateCertificateId',
      type: 'update-certificate',
      targetVersion: testData.engine.settings.version,
      certificateId: 'certificateId',
      commandContent: {} as CertificateCommandDTO
    } as OIBusUpdateCertificateCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(certificateService.update.mock.calls[0].arguments, [
      command.certificateId,
      command.commandContent,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Certificate updated successfully'
    ]);
  });

  it('should execute delete-certificate command', async () => {
    const command: OIBusDeleteCertificateCommand = {
      id: 'deleteCertificateId',
      type: 'delete-certificate',
      targetVersion: testData.engine.settings.version,
      certificateId: 'certificateId'
    } as OIBusDeleteCertificateCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(certificateService.delete.mock.calls[0].arguments, [command.certificateId, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Certificate deleted successfully'
    ]);
  });

  it('should execute south-connection-test command', async () => {
    const command: OIBusTestSouthConnectorCommand = {
      id: 'testSouthConnectorId',
      type: 'test-south-connection',
      targetVersion: testData.engine.settings.version,
      southConnectorId: 'southConnectorId',
      commandContent: testData.south.command
    } as OIBusTestSouthConnectorCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: command.commandContent.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(southService.testSouth.mock.calls[0].arguments, [
      command.southConnectorId,
      command.commandContent.type,
      command.commandContent.settings
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({ items: [] })
    ]);
  });

  it('should execute south-item-test command', async () => {
    const command: OIBusTestSouthConnectorItemCommand = {
      id: 'testSouthItemId',
      type: 'test-south-item',
      targetVersion: testData.engine.settings.version,
      itemId: 'itemId',
      southConnectorId: 'southConnectorId',
      commandContent: {
        southCommand: testData.south.command,
        itemCommand: testData.south.itemCommand,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestSouthConnectorItemCommand;

    const rawContent: OIBusContent = { type: 'any-content', content: 'raw content' };
    const transformedContent: OIBusContent = { type: 'any-content', content: 'transformed content' };
    const testItemResult = { raw: rawContent, transformed: transformedContent, connectionDuration: 56, queryDuration: 78 };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.testItem.mock.mockImplementationOnce(async () => testItemResult);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: command.commandContent.southCommand.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(southService.testItem.mock.calls[0].arguments, [
      command.southConnectorId,
      command.commandContent.southCommand.type,
      command.commandContent.itemCommand.name,
      command.commandContent.southCommand.settings,
      command.commandContent.itemCommand.settings,
      command.commandContent.testingSettings
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { ...rawContent, truncated: false, totalSize: 0 },
        transformed: { ...transformedContent, truncated: false, totalSize: 0 },
        connectionDuration: 56,
        queryDuration: 78
      })
    ]);
  });

  it('should execute south-item-test command and store transformed: null when there is no transformer', async () => {
    const command: OIBusTestSouthConnectorItemCommand = {
      id: 'testSouthItemNoTransformId',
      type: 'test-south-item',
      targetVersion: testData.engine.settings.version,
      itemId: 'itemId',
      southConnectorId: 'southConnectorId',
      commandContent: {
        southCommand: testData.south.command,
        itemCommand: testData.south.itemCommand,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestSouthConnectorItemCommand;

    const rawContent: OIBusContent = { type: 'any-content', content: 'raw content' };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.testItem.mock.mockImplementationOnce(async () => ({
      raw: rawContent,
      transformed: null,
      connectionDuration: 0,
      queryDuration: 0
    }));
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: command.commandContent.southCommand.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { ...rawContent, truncated: false, totalSize: 0 },
        transformed: null,
        connectionDuration: 0,
        queryDuration: 0
      })
    ]);
  });

  it('should execute create-custom-transformer command', async () => {
    const command: OIBusCreateCustomTransformerCommand = {
      id: 'createCustomTransformerId',
      type: 'create-custom-transformer',
      targetVersion: testData.engine.settings.version,
      commandContent: testData.transformers.command
    } as OIBusCreateCustomTransformerCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(transformerService.create.mock.calls[0].arguments, [testData.transformers.command, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Transformer created successfully'
    ]);
  });

  it('should execute update-custom-transformer command', async () => {
    const command: OIBusUpdateCustomTransformerCommand = {
      id: 'updateCustomTransformerId',
      type: 'update-custom-transformer',
      targetVersion: testData.engine.settings.version,
      transformerId: 'transformerId1',
      commandContent: testData.transformers.command
    } as OIBusUpdateCustomTransformerCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(transformerService.update.mock.calls[0].arguments, [
      'transformerId1',
      testData.transformers.command,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Transformer updated successfully'
    ]);
  });

  it('should execute delete-custom-transformer command', async () => {
    const command: OIBusDeleteCustomTransformerCommand = {
      id: 'deleteCustomTransformerId',
      type: 'delete-custom-transformer',
      targetVersion: testData.engine.settings.version,
      transformerId: 'transformerId1'
    } as OIBusDeleteCustomTransformerCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(transformerService.delete.mock.calls[0].arguments, ['transformerId1', 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Transformer deleted successfully'
    ]);
  });

  it('should execute test-custom-transformer command', async () => {
    const testRequest = { inputData: 'raw', options: {} };
    const command: OIBusTestCustomTransformerCommand = {
      id: 'testCustomTransformerId',
      type: 'test-custom-transformer',
      targetVersion: testData.engine.settings.version,
      commandContent: { command: testData.transformers.command, testRequest }
    } as OIBusTestCustomTransformerCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    const testResult = { output: 'result', metadata: {} };
    transformerService.test.mock.mockImplementationOnce(async () => testResult as never);

    await service.processNextCommand();

    assert.deepStrictEqual(transformerService.test.mock.calls[0].arguments, [testData.transformers.command, testRequest]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify(testResult)
    ]);
  });

  it('should execute test-transformer command with pasted input data using no explicit options', async () => {
    const command: OIBusTestTransformerCommand = {
      id: 'testTransformerNoOptionsId',
      type: 'test-transformer',
      targetVersion: testData.engine.settings.version,
      transformerId: 'transformerId',
      commandContent: { inputData: 'pasted content' }
    } as OIBusTestTransformerCommand;

    const raw: OIBusContent = { type: 'any-content', content: 'raw content' };
    const transformed: OIBusContent = { type: 'any-content', content: 'transformed content' };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    transformerService.testTransformer.mock.mockImplementationOnce(async () => ({
      raw,
      transformed,
      connectionDuration: 0,
      queryDuration: 0
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(transformerService.testTransformer.mock.calls[0].arguments, [command.transformerId, {}, 'pasted content']);
  });

  it('should execute test-transformer command with pasted input data, keeping both raw and transformed', async () => {
    const command: OIBusTestTransformerCommand = {
      id: 'testTransformerPasteId',
      type: 'test-transformer',
      targetVersion: testData.engine.settings.version,
      transformerId: 'transformerId',
      commandContent: { inputData: 'pasted content', options: {} }
    } as OIBusTestTransformerCommand;

    const raw: OIBusContent = { type: 'any-content', content: 'raw content' };
    const transformed: OIBusContent = { type: 'any-content', content: 'transformed content' };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    transformerService.testTransformer.mock.mockImplementationOnce(async () => ({
      raw,
      transformed,
      connectionDuration: 0,
      queryDuration: 0
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(transformerService.testTransformer.mock.calls[0].arguments, [command.transformerId, {}, 'pasted content']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { ...raw, truncated: false, totalSize: 0 },
        transformed: { ...transformed, truncated: false, totalSize: 0 },
        connectionDuration: 0,
        queryDuration: 0
      })
    ]);
  });

  it('should execute test-transformer command with a south item, keeping both raw and transformed', async () => {
    const command: OIBusTestTransformerCommand = {
      id: 'testTransformerItemId',
      type: 'test-transformer',
      targetVersion: testData.engine.settings.version,
      transformerId: 'transformerId',
      commandContent: {
        southId: 'southConnectorId',
        southType: testData.south.command.type,
        itemName: 'Current',
        southSettings: testData.south.command.settings,
        itemSettings: testData.south.itemCommand.settings,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestTransformerCommand;

    const raw: OIBusContent = { type: 'any-content', content: 'raw content' };
    const transformed: OIBusContent = { type: 'any-content', content: 'transformed content' };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: testData.south.command.type
      }
    ]);
    southService.testItem.mock.mockImplementationOnce(async () => ({ raw, transformed, connectionDuration: 0, queryDuration: 0 }));

    await service.processNextCommand();

    assert.deepStrictEqual(southService.testItem.mock.calls[0].arguments, [
      'southConnectorId',
      testData.south.command.type,
      'Current',
      testData.south.command.settings,
      testData.south.itemCommand.settings,
      {}
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { ...raw, truncated: false, totalSize: 0 },
        transformed: { ...transformed, truncated: false, totalSize: 0 },
        connectionDuration: 0,
        queryDuration: 0
      })
    ]);
  });

  it('should execute test-transformer command with a south item that has no transformer configured, storing transformed: null', async () => {
    const command: OIBusTestTransformerCommand = {
      id: 'testTransformerItemNoTransformId',
      type: 'test-transformer',
      targetVersion: testData.engine.settings.version,
      transformerId: 'transformerId',
      commandContent: {
        southId: 'southConnectorId',
        southType: testData.south.command.type,
        itemName: 'Current',
        southSettings: testData.south.command.settings,
        itemSettings: testData.south.itemCommand.settings,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestTransformerCommand;

    const raw: OIBusContent = { type: 'any-content', content: 'raw content' };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: testData.south.command.type
      }
    ]);
    southService.testItem.mock.mockImplementationOnce(async () => ({ raw, transformed: null, connectionDuration: 0, queryDuration: 0 }));

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { ...raw, truncated: false, totalSize: 0 },
        transformed: null,
        connectionDuration: 0,
        queryDuration: 0
      })
    ]);
  });

  describe('withTimeout for test commands', () => {
    const makeTestSouthItemCommand = (): OIBusTestSouthConnectorItemCommand =>
      ({
        id: 'testSouthItemId',
        type: 'test-south-item',
        targetVersion: testData.engine.settings.version,
        itemId: 'itemId',
        southConnectorId: 'southConnectorId',
        commandContent: {
          southCommand: testData.south.command,
          itemCommand: testData.south.itemCommand,
          testingSettings: {} as SouthConnectorItemTestingSettings
        }
      }) as OIBusTestSouthConnectorItemCommand;

    it('should mark command as errored and release the lock when the operation hangs past the timeout', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });

      const command = makeTestSouthItemCommand();
      oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
      southService.listManifest.mock.mockImplementationOnce(() => [
        { ...testData.south.manifest, id: command.commandContent.southCommand.type }
      ]);
      // Never-resolving promise simulates a hung MQTT / TCP connection
      southService.testItem.mock.mockImplementationOnce(
        () =>
          new Promise(() => {
            /* empty */
          })
      );

      const processPromise = service.processNextCommand();
      // Let the async preamble (decryptText, listManifest) run before ticking the clock
      await flushPromises();

      // Advance past the 5-minute deadline
      mock.timers.tick(5 * 60 * 1000 + 1);
      await flushPromises();
      await processPromise;

      assert.ok(
        oIAnalyticsCommandRepository.markAsErrored.mock.calls.some(
          c => c.arguments[0] === command.id && (c.arguments[1] as string).includes('timed out')
        ),
        'markAsErrored should be called with a timeout message'
      );

      // isExecutingCommand must be reset so subsequent commands are not blocked
      oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => null);
      await service.processNextCommand();
      assert.ok(
        (logger.trace.mock.calls as Array<{ arguments: Array<string> }>).some(c => c.arguments[0] === 'No command to execute'),
        'subsequent processNextCommand call should not be blocked'
      );

      mock.timers.reset();
    });

    it('should propagate the real error immediately when the operation rejects before the timeout', async () => {
      const command = makeTestSouthItemCommand();
      oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
      southService.listManifest.mock.mockImplementationOnce(() => [
        { ...testData.south.manifest, id: command.commandContent.southCommand.type }
      ]);
      const realError = new Error('connection refused');
      southService.testItem.mock.mockImplementationOnce(() => Promise.reject(realError));

      await service.processNextCommand();

      // The real error — not a timeout — should be reported
      const erroredCall = oIAnalyticsCommandRepository.markAsErrored.mock.calls.find(c => c.arguments[0] === command.id);
      assert.ok(erroredCall, 'markAsErrored should be called');
      assert.strictEqual(erroredCall!.arguments[1], realError.message);
      assert.ok(!(erroredCall!.arguments[1] as string).includes('timed out'), 'error message should not mention timeout');
    });
  });

  it('should execute north-connection-test command', async () => {
    const command: OIBusTestNorthConnectorCommand = {
      id: 'testNorthConnectorId',
      type: 'test-north-connection',
      targetVersion: testData.engine.settings.version,
      northConnectorId: 'northConnectorId',
      commandContent: testData.north.command
    } as OIBusTestNorthConnectorCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: command.commandContent.type
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(northService.testNorth.mock.calls[0].arguments, [
      command.northConnectorId,
      command.commandContent.type,
      command.commandContent.settings
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({ items: [] })
    ]);
  });

  it('should execute create-history-query command', async () => {
    const command: OIBusCreateHistoryQueryCommand = {
      id: 'createHistoryQueryId',
      type: 'create-history-query',
      targetVersion: testData.engine.settings.version,
      northConnectorId: undefined,
      southConnectorId: undefined,
      historyQueryId: undefined,
      commandContent: testData.historyQueries.command
    } as OIBusCreateHistoryQueryCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: testData.historyQueries.command.southType
      }
    ]);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: testData.historyQueries.command.northType
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.create.mock.calls[0].arguments, [
      command.commandContent,
      undefined,
      undefined,
      undefined,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'History query created successfully'
    ]);
  });

  it('should execute update-history-query command', async () => {
    const command: OIBusUpdateHistoryQueryCommand = {
      id: 'updateHistoryQueryId',
      type: 'update-history-query',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'h1',
      commandContent: { resetCache: false, historyQuery: testData.historyQueries.command }
    } as OIBusUpdateHistoryQueryCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: testData.historyQueries.command.southType
      }
    ]);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: testData.historyQueries.command.northType
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.update.mock.calls[0].arguments, [
      command.historyQueryId,
      command.commandContent.historyQuery,
      command.commandContent.resetCache,
      'oianalytics'
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'History query updated successfully'
    ]);
  });

  it('should execute delete-history-query command', async () => {
    const command: OIBusDeleteHistoryQueryCommand = {
      id: 'deleteHistoryQueryId',
      type: 'delete-history-query',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'h1'
    } as OIBusDeleteHistoryQueryCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.delete.mock.calls[0].arguments, [command.historyQueryId, 'oianalytics']);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'History query deleted successfully'
    ]);
  });

  it('should execute create-or-update-history-query-south-items-from-csv command', async () => {
    const command: OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand = {
      id: 'createOrUpdateHistoryQuerySouthItemsId',
      type: 'create-or-update-history-query-south-items-from-csv',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'h1',
      commandContent: {
        deleteItemsNotPresent: false,
        csvContent: '',
        delimiter: ','
      }
    } as OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand;
    historyQueryService.findById.mock.mockImplementationOnce(() => testData.historyQueries.list[0]);
    historyQueryService.checkImportItems.mock.mockImplementationOnce(async () => ({
      items: testData.historyQueries.list[0].items.map(item =>
        toHistoryQueryItemDTO(item, testData.historyQueries.list[0].southType, (id: string) => ({ id, friendlyName: id }))
      ) as Array<HistoryQueryItemDTO>,
      errors: [] as Array<{ item: Record<string, string>; error: string }>
    }));
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.findById.mock.calls[0].arguments, [command.historyQueryId]);
    assert.deepStrictEqual(historyQueryService.checkImportItems.mock.calls[0].arguments, [
      testData.historyQueries.list[0].southType,
      command.commandContent.csvContent,
      command.commandContent.delimiter,
      testData.historyQueries.list[0].items.map(item => ({
        ...item,
        updatedBy: { id: '', friendlyName: '' },
        createdBy: { id: '', friendlyName: '' }
      }))
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      `2 items imported on History query ${testData.historyQueries.list[0].name}`
    ]);
  });

  it('should execute create-or-update-history-query-south-items-from-csv command and throw an error if history not found', async () => {
    const command: OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand = {
      id: 'createOrUpdateHistoryQuerySouthItemsId',
      type: 'create-or-update-history-query-south-items-from-csv',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'h1',
      commandContent: {
        deleteItemsNotPresent: false,
        csvContent: '',
        delimiter: ','
      }
    } as OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand;
    historyQueryService.findById.mock.mockImplementationOnce((historyId: string) => {
      throw new Error(`History query ${historyId} not found`);
    });
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `History query ${command.historyQueryId} not found`
    ]);
  });

  it('should execute create-or-update-history-query-south-items-from-csv command and error when history query resolves to a falsy value', async () => {
    const command: OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand = {
      id: 'createOrUpdateHistoryQuerySouthItemsId',
      type: 'create-or-update-history-query-south-items-from-csv',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'h1',
      commandContent: {
        deleteItemsNotPresent: false,
        csvContent: '',
        delimiter: ','
      }
    } as OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand;
    historyQueryService.findById.mock.mockImplementationOnce(() => null as never);
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `History query ${command.historyQueryId} not found`
    ]);
    assert.strictEqual(historyQueryService.checkImportItems.mock.calls.length, 0);
  });

  it('should execute create-or-update-history-query-south-items-from-csv command with item error', async () => {
    const command: OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand = {
      id: 'createOrUpdateHistoryQuerySouthItemsId',
      type: 'create-or-update-history-query-south-items-from-csv',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'h1',
      commandContent: {
        deleteItemsNotPresent: true,
        csvContent: '',
        delimiter: ','
      }
    } as OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand;
    historyQueryService.findById.mock.mockImplementationOnce(() => testData.historyQueries.list[0]);
    historyQueryService.checkImportItems.mock.mockImplementationOnce(async () => ({
      items: testData.historyQueries.list[0].items.map(item =>
        toHistoryQueryItemDTO(item, testData.historyQueries.list[0].southType, (id: string) => ({ id, friendlyName: id }))
      ) as Array<HistoryQueryItemDTO>,
      errors: [
        { item: { name: 'item1' } as Record<string, string>, error: 'error1' },
        { item: { name: 'item2' } as Record<string, string>, error: 'error2' }
      ]
    }));
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.checkImportItems.mock.calls[0].arguments, [
      testData.historyQueries.list[0].southType,
      command.commandContent.csvContent,
      command.commandContent.delimiter,
      []
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `Error when checking csv items:\nitem1: error1\nitem2: error2`
    ]);
  });

  it('should execute test-history-query-north-connection command', async () => {
    const command: OIBusTestHistoryQueryNorthConnectionCommand = {
      id: 'testHistoryNorthConnectorId',
      type: 'test-history-query-north-connection',
      targetVersion: testData.engine.settings.version,
      northConnectorId: 'northConnectorId',
      historyQueryId: 'historyId',
      commandContent: testData.historyQueries.command
    } as OIBusTestHistoryQueryNorthConnectionCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: testData.historyQueries.command.southType
      }
    ]);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: testData.historyQueries.command.northType
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.testNorth.mock.calls[0].arguments, [
      command.historyQueryId,
      command.commandContent.northType,
      command.northConnectorId,
      command.commandContent.northSettings
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({ items: [] })
    ]);
  });

  it('should execute test-history-query-south-connection command', async () => {
    const command: OIBusTestHistoryQuerySouthConnectionCommand = {
      id: 'testHistorySouthConnectorId',
      type: 'test-history-query-south-connection',
      targetVersion: testData.engine.settings.version,
      southConnectorId: 'southConnectorId',
      historyQueryId: 'historyId',
      commandContent: testData.historyQueries.command
    } as OIBusTestHistoryQuerySouthConnectionCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: testData.historyQueries.command.southType
      }
    ]);
    northService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.north.manifest,
        id: testData.historyQueries.command.northType
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.testSouth.mock.calls[0].arguments, [
      command.historyQueryId,
      command.commandContent.southType,
      command.southConnectorId,
      command.commandContent.southSettings
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({ items: [] })
    ]);
  });

  it('should execute test-history-query-south-item command', async () => {
    const command: OIBusTestHistoryQuerySouthItemCommand = {
      id: 'testHistoryQuerySouthItemId',
      type: 'test-history-query-south-item',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'historyId',
      itemId: 'itemId',
      southConnectorId: 'southConnectorId',
      commandContent: {
        historyCommand: testData.historyQueries.command,
        itemCommand: testData.historyQueries.itemCommand,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestHistoryQuerySouthItemCommand;

    const rawContent: OIBusContent = { type: 'any-content', content: 'raw content' };
    const transformedContent: OIBusContent = { type: 'any-content', content: 'transformed content' };
    const testItemResult = { raw: rawContent, transformed: transformedContent, connectionDuration: 56, queryDuration: 78 };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    historyQueryService.testItem.mock.mockImplementationOnce(async () => testItemResult);
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: command.commandContent.historyCommand.southType
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.testItem.mock.calls[0].arguments, [
      command.historyQueryId,
      command.commandContent.historyCommand.southType,
      command.commandContent.itemCommand.name,
      command.southConnectorId,
      command.commandContent.historyCommand.southSettings,
      command.commandContent.itemCommand.settings,
      command.commandContent.testingSettings
    ]);
    // History query item tests now keep the full raw → transformer → output pipeline, same as
    // south-item tests, instead of collapsing to a single result.
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { ...rawContent, truncated: false, totalSize: 0 },
        transformed: { ...transformedContent, truncated: false, totalSize: 0 },
        connectionDuration: 56,
        queryDuration: 78
      })
    ]);
  });

  it('should execute test-history-query-south-item command and store transformed: null when there is no transformer', async () => {
    const command: OIBusTestHistoryQuerySouthItemCommand = {
      id: 'testHistoryQuerySouthItemNoTransformId',
      type: 'test-history-query-south-item',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'historyId',
      itemId: 'itemId',
      southConnectorId: 'southConnectorId',
      commandContent: {
        historyCommand: testData.historyQueries.command,
        itemCommand: testData.historyQueries.itemCommand,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestHistoryQuerySouthItemCommand;

    const rawContent: OIBusContent = { type: 'any-content', content: 'raw content' };
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    historyQueryService.testItem.mock.mockImplementationOnce(async () => ({
      raw: rawContent,
      transformed: null,
      connectionDuration: 0,
      queryDuration: 0
    }));
    southService.listManifest.mock.mockImplementationOnce(() => [
      {
        ...testData.south.manifest,
        id: command.commandContent.historyCommand.southType
      }
    ]);

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { ...rawContent, truncated: false, totalSize: 0 },
        transformed: null,
        connectionDuration: 0,
        queryDuration: 0
      })
    ]);
  });

  it('should execute update-history-query-status command', async () => {
    const command: OIBusUpdateHistoryQueryStatusCommand = {
      id: 'updateHistoryQueryStatusId',
      type: 'update-history-query-status',
      targetVersion: testData.engine.settings.version,
      historyQueryId: 'historyId',
      commandContent: {
        historyQueryStatus: 'RUNNING'
      }
    } as OIBusUpdateHistoryQueryStatusCommand;

    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.start.mock.calls[0].arguments, [command.historyQueryId]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'History query started'
    ]);

    command.commandContent.historyQueryStatus = 'PAUSED';
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();

    assert.deepStrictEqual(historyQueryService.pause.mock.calls[0].arguments, [command.historyQueryId]);
    assert.ok(
      (oIAnalyticsCommandRepository.markAsCompleted.mock.calls as Array<{ arguments: Array<unknown> }>).some(
        c => c.arguments[2] === 'History query paused'
      )
    );

    command.commandContent.historyQueryStatus = 'ERRORED';
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);

    await service.processNextCommand();
    assert.ok(
      (oIAnalyticsCommandRepository.markAsErrored.mock.calls as Array<{ arguments: Array<unknown> }>).some(
        c =>
          c.arguments[1] ===
          `History query status of ${command.historyQueryId} can not be updated to ${command.commandContent.historyQueryStatus}`
      )
    );
  });

  it('should execute setpoint command', async () => {
    const command: OIBusSetpointCommand = {
      id: 'setpointCommandId',
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: '',
      targetVersion: testData.engine.settings.version,
      type: 'setpoint',
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'n1',
      commandContent: [{ reference: 'reference', value: '123456' }]
    };

    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    northService.executeSetpoint.mock.mockImplementationOnce(
      async (_northId: string, _commandContent: Array<{ reference: string; value: string }>, callback: (s: string) => void) => {
        callback('ok');
      }
    );

    await service.processNextCommand();

    assert.strictEqual(northService.executeSetpoint.mock.calls[0].arguments[0], command.northConnectorId);
    assert.deepStrictEqual(northService.executeSetpoint.mock.calls[0].arguments[1], command.commandContent);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'ok'
    ]);
  });

  it('should execute search-north-cache-content command', async () => {
    const command: OIBusSearchNorthCacheContentCommand = {
      id: 'searchNorthCacheContentId',
      type: 'search-north-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: { start: undefined, end: undefined, nameContains: 'test', maxNumberOfFilesReturned: 1000 }
    } as OIBusSearchNorthCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    const searchResult: CacheSearchResult = {
      searchDate: testData.constants.dates.FAKE_NOW,
      metrics: testData.north.metrics,
      error: [],
      archive: [],
      cache: []
    };
    oIBusService.searchCacheContent.mock.mockImplementationOnce(async () => searchResult);

    await service.processNextCommand();

    assert.strictEqual(oIBusService.searchCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.searchCacheContent.mock.calls[0].arguments, [
      'north',
      command.northConnectorId,
      command.commandContent
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify(searchResult)
    ]);
  });

  it('should execute search-history-cache-content command', async () => {
    const command: OIBusSearchHistoryCacheContentCommand = {
      id: 'searchHistoryCacheContentId',
      type: 'search-history-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'historyId1',
      commandContent: { start: undefined, end: undefined, nameContains: 'test', maxNumberOfFilesReturned: 1000 }
    } as OIBusSearchHistoryCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    const searchResult: CacheSearchResult = {
      searchDate: testData.constants.dates.FAKE_NOW,
      metrics: testData.north.metrics,
      error: [],
      archive: [],
      cache: []
    };
    oIBusService.searchCacheContent.mock.mockImplementationOnce(async () => searchResult);

    await service.processNextCommand();

    assert.strictEqual(oIBusService.searchCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.searchCacheContent.mock.calls[0].arguments, [
      'history',
      command.historyQueryId,
      command.commandContent
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify(searchResult)
    ]);
  });

  it('should execute get-north-cache-file-content command', async () => {
    const command: OIBusGetNorthCacheFileContentCommand = {
      id: 'getNorthCacheFileContentId',
      type: 'get-north-cache-file-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: {
        folder: 'cache',
        filename: 'file.txt'
      }
    } as OIBusGetNorthCacheFileContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    const fileContent: FileCacheContent = {
      content: 'content',
      contentFilename: 'my_file.txt',
      contentType: 'raw',
      truncated: false,
      totalSize: 7
    };
    oIBusService.getFileFromCache.mock.mockImplementationOnce(async () => fileContent);

    await service.processNextCommand();

    assert.deepStrictEqual(oIBusService.getFileFromCache.mock.calls[0].arguments, [
      'north',
      command.northConnectorId,
      command.commandContent.folder,
      command.commandContent.filename
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify(fileContent)
    ]);
  });

  it('should execute get-history-cache-file-content command', async () => {
    const command: OIBusGetHistoryCacheFileContentCommand = {
      id: 'getHistoryCacheFileContentId',
      type: 'get-history-cache-file-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'historyId1',
      commandContent: {
        folder: 'error',
        filename: 'file.txt'
      }
    } as OIBusGetHistoryCacheFileContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    const fileContent: FileCacheContent = {
      content: 'content',
      contentFilename: 'my_file.txt',
      contentType: 'raw',
      truncated: false,
      totalSize: 7
    };
    oIBusService.getFileFromCache.mock.mockImplementationOnce(async () => fileContent);

    await service.processNextCommand();

    assert.deepStrictEqual(oIBusService.getFileFromCache.mock.calls[0].arguments, [
      'history',
      command.historyQueryId,
      command.commandContent.folder,
      command.commandContent.filename
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify(fileContent)
    ]);
  });

  it('should execute update-north-cache-content command', async () => {
    const command: OIBusUpdateNorthCacheContentCommand = {
      id: 'updateNorthCacheContentId',
      type: 'update-north-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: {
        cache: {
          remove: ['file1.txt', 'file2.txt'],
          move: [
            { filename: 'file3.txt', to: 'error' },
            { filename: 'file4.txt', to: 'archive' }
          ]
        },
        error: {
          remove: ['file5.txt', 'file6.txt'],
          move: [
            { filename: 'file7.txt', to: 'cache' },
            { filename: 'file8.txt', to: 'archive' }
          ]
        },
        archive: {
          remove: ['file9.txt', 'file10.txt'],
          move: [
            { filename: 'file11.txt', to: 'cache' },
            { filename: 'file12.txt', to: 'error' }
          ]
        }
      }
    } as OIBusUpdateNorthCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.updateCacheContent.mock.mockImplementationOnce(async () => undefined);

    await service.processNextCommand();

    assert.strictEqual(oIBusService.updateCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.updateCacheContent.mock.calls[0].arguments, [
      'north',
      command.northConnectorId,
      command.commandContent
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Cache updated successfully'
    ]);
  });

  it('should execute update-history-cache-content command', async () => {
    const command: OIBusUpdateHistoryCacheContentCommand = {
      id: 'updateHistoryCacheContentId',
      type: 'update-history-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'historyId1',
      commandContent: {
        cache: {
          remove: ['file1.txt', 'file2.txt'],
          move: [
            { filename: 'file3.txt', to: 'error' },
            { filename: 'file4.txt', to: 'archive' }
          ]
        },
        error: {
          remove: ['file5.txt', 'file6.txt'],
          move: [
            { filename: 'file7.txt', to: 'cache' },
            { filename: 'file8.txt', to: 'archive' }
          ]
        },
        archive: {
          remove: ['file9.txt', 'file10.txt'],
          move: [
            { filename: 'file11.txt', to: 'cache' },
            { filename: 'file12.txt', to: 'error' }
          ]
        }
      }
    } as OIBusUpdateHistoryCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.updateCacheContent.mock.mockImplementationOnce(async () => undefined);

    await service.processNextCommand();

    assert.strictEqual(oIBusService.updateCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.updateCacheContent.mock.calls[0].arguments, [
      'history',
      command.historyQueryId,
      command.commandContent
    ]);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      'Cache updated successfully'
    ]);
  });

  it('should not execute cache command if permission is not right', async () => {
    const command: OIBusSearchNorthCacheContentCommand = {
      id: 'searchNorthCacheContentId',
      type: 'search-north-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: { start: undefined, end: undefined, nameContains: 'test', maxNumberOfFilesReturned: 1000 }
    } as OIBusSearchNorthCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => ({
      ...testData.oIAnalytics.registration.completed,
      commandPermissions: {
        ...testData.oIAnalytics.registration.completed.commandPermissions,
        searchNorthCacheContent: false
      }
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `Command ${command.id} of type ${command.type} is not authorized`
    ]);
  });

  it('should not execute get-cache-file-content command if permission is not right', async () => {
    const command: OIBusGetNorthCacheFileContentCommand = {
      id: 'getNorthCacheFileContentId',
      type: 'get-north-cache-file-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: {
        folder: 'cache',
        filename: 'file.txt'
      }
    } as OIBusGetNorthCacheFileContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => ({
      ...testData.oIAnalytics.registration.completed,
      commandPermissions: {
        ...testData.oIAnalytics.registration.completed.commandPermissions,
        getNorthCacheFileContent: false
      }
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `Command ${command.id} of type ${command.type} is not authorized`
    ]);
  });

  it('should not execute update-cache-content command if permission is not right', async () => {
    const command: OIBusUpdateNorthCacheContentCommand = {
      id: 'updateNorthCacheContentId',
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: '',
      type: 'update-north-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: {
        cache: { remove: [], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      }
    } as OIBusUpdateNorthCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementationOnce(() => ({
      ...testData.oIAnalytics.registration.completed,
      commandPermissions: {
        ...testData.oIAnalytics.registration.completed.commandPermissions,
        updateNorthCacheContent: false
      }
    }));

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      `Command ${command.id} of type ${command.type} is not authorized`
    ]);
  });

  it('should fail to execute search-north-cache-content if north not found', async () => {
    const command: OIBusSearchNorthCacheContentCommand = {
      id: 'searchNorthCacheContentId',
      type: 'search-north-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: { start: undefined, end: undefined, nameContains: 'test', maxNumberOfFilesReturned: 1000 }
    } as OIBusSearchNorthCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.searchCacheContent.mock.mockImplementationOnce(async () => {
      throw new Error('North northId1 not found');
    });

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [command.id, 'North northId1 not found']);
  });

  it('should handle error in executeGetNorthCacheFileContentCommand', async () => {
    const command: OIBusGetNorthCacheFileContentCommand = {
      id: 'getNorthCacheFileContentId',
      type: 'get-north-cache-file-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: {
        folder: 'error',
        filename: 'file.txt'
      }
    } as OIBusGetNorthCacheFileContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.getFileFromCache.mock.mockImplementationOnce(async () => {
      throw new Error('File not found');
    });

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [command.id, 'File not found']);
  });

  it('should fail to execute update-north-cache-content command when action returns an error', async () => {
    const command: OIBusUpdateNorthCacheContentCommand = {
      id: 'updateNorthCacheContentId',
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: '',
      type: 'update-north-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId1',
      commandContent: {
        cache: { remove: [], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      }
    } as OIBusUpdateNorthCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.updateCacheContent.mock.mockImplementationOnce(async () => {
      throw new Error('error while removing file');
    });

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [command.id, 'error while removing file']);
  });

  it('should handle error in executeSearchHistoryCacheContentCommand if history not found', async () => {
    const command: OIBusSearchHistoryCacheContentCommand = {
      id: 'searchHistoryCacheContentId',
      type: 'search-history-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'historyId1',
      commandContent: { start: undefined, end: undefined, nameContains: 'test', maxNumberOfFilesReturned: 1000 }
    } as OIBusSearchHistoryCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.searchCacheContent.mock.mockImplementationOnce(async () => {
      throw new Error('History historyId1 not found');
    });

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      command.id,
      'History historyId1 not found'
    ]);
  });

  it('should handle error in executeGetHistoryCacheFileContentCommand', async () => {
    const command: OIBusGetHistoryCacheFileContentCommand = {
      id: 'getHistoryCacheFileContentId',
      type: 'get-history-cache-file-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'historyId1',
      commandContent: {
        folder: 'error',
        filename: 'file.txt'
      }
    } as OIBusGetHistoryCacheFileContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.getFileFromCache.mock.mockImplementationOnce(async () => {
      throw new Error('File not found');
    });

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [command.id, 'File not found']);
  });

  it('should handle error in executeUpdateHistoryCacheContentCommand', async () => {
    const command: OIBusUpdateHistoryCacheContentCommand = {
      id: 'updateHistoryCacheContentId',
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: '',
      type: 'update-history-cache-content',
      targetVersion: testData.engine.settings.version,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'historyId1',
      commandContent: {
        cache: { remove: [], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      }
    } as OIBusUpdateHistoryCacheContentCommand;
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => command);
    oIBusService.updateCacheContent.mock.mockImplementationOnce(async () => {
      throw new Error('Update failed');
    });

    await service.processNextCommand();

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [command.id, 'Update failed']);
  });
});

describe('OIAnalytics Command service with update error', () => {
  beforeEach(() => {
    resetAllMocks();
    mock.method(Date, 'now', () => new Date(testData.constants.dates.FAKE_NOW).getTime());

    oIBusService.getEngineSettings.mock.mockImplementation(() => ({
      ...JSON.parse(JSON.stringify(testData.engine.settings)),
      version: (testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand).commandContent.version.slice(1)
    }));
    const rollbackCommand: OIBusUpdateVersionCommand = {
      ...(testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand),
      commandContent: {
        ...(testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand).commandContent,
        version: (testData.oIAnalytics.commands.oIBusList[0] as OIBusUpdateVersionCommand).commandContent.version.slice(1)
      }
    };
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => [rollbackCommand]);

    makeService();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should properly start and stop service', () => {
    assert.strictEqual(oIBusService.getEngineSettings.mock.calls.length, 1);
    assert.strictEqual(oIBusService.updateOIBusVersion.mock.calls.length, 0);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsErrored.mock.calls[0].arguments, [
      testData.oIAnalytics.commands.oIBusList[0].id,
      `OIBus has not been updated. Rollback to version ${version}`
    ]);
  });
});

describe('OIAnalytics Command service with ignoreRemoteUpdate', () => {
  let service: InstanceType<typeof OIAnalyticsCommandServiceType>;

  beforeEach(() => {
    resetAllMocks();
    mock.method(Date, 'now', () => new Date(testData.constants.dates.FAKE_NOW).getTime());

    oIBusService.getEngineSettings.mock.mockImplementation(() => testData.engine.settings);
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => testData.oIAnalytics.commands.oIBusList);
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    service = makeService(true, '3.4.0');
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should change logger', async () => {
    // Prevent background processNextCommand from running real logic
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => []);
    mock.method(process, 'exit', () => undefined as never);
    mock.method(process, 'kill', () => undefined as unknown as void);

    await service.start();
    oIBusService.loggerEvent.emit('updated', anotherLogger);
    await service.stop();
    await flushPromises();

    assert.strictEqual(logger.debug.mock.calls.length, 0);
    assert.strictEqual(anotherLogger.debug.mock.calls.length, 2);
  });

  it('should not run an update', async () => {
    oIAnalyticsCommandRepository.findFirstToExecute.mock.mockImplementationOnce(() => testData.oIAnalytics.commands.oIBusList[0]);
    await service.processNextCommand();
    assert.ok(
      (logger.error.mock.calls as Array<{ arguments: Array<string> }>).some(
        c =>
          c.arguments[0] ===
          `Error while executing command ${testData.oIAnalytics.commands.oIBusList[0].id} (retrieved ${testData.oIAnalytics.commands.oIBusList[0].retrievedDate}) of type ${testData.oIAnalytics.commands.oIBusList[0].type}. Error: OIBus is not set up to execute remote update`
      )
    );
  });
});

describe('OIAnalytics Command service with no commands', () => {
  beforeEach(() => {
    resetAllMocks();
    mock.method(Date, 'now', () => new Date(testData.constants.dates.FAKE_NOW).getTime());

    oIBusService.getEngineSettings.mock.mockImplementation(() => testData.engine.settings);
    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => []);

    makeService(true, '3.4.0');
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should properly start when not registered', () => {
    assert.ok(oIBusService.getEngineSettings.mock.calls.length > 0);
    assert.ok(oIAnalyticsCommandRepository.list.mock.calls.length > 0);
    assert.deepStrictEqual(oIBusService.updateOIBusVersion.mock.calls[0].arguments, [version, '3.4.0']);
    assert.strictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls.length, 0);
  });
});

describe('OIAnalytics Command service with no commands and without update', () => {
  let service: InstanceType<typeof OIAnalyticsCommandServiceType>;

  beforeEach(() => {
    resetAllMocks();
    mock.method(Date, 'now', () => new Date(testData.constants.dates.FAKE_NOW).getTime());

    oIAnalyticsCommandRepository.list.mock.mockImplementation(() => []);
    const engineSettings: EngineSettings = JSON.parse(JSON.stringify(testData.engine.settings));
    engineSettings.version = version;
    oIBusService.getEngineSettings.mock.mockImplementation(() => engineSettings);

    service = makeService(true, engineSettings.launcherVersion);
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should properly start when not registered', () => {
    assert.strictEqual(oIBusService.updateOIBusVersion.mock.calls.length, 0);
    assert.strictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls.length, 0);
  });

  it('should complete time values test item command', () => {
    const command: OIBusTestSouthConnectorItemCommand = {
      id: 'testSouthItemId',
      type: 'test-south-item',
      targetVersion: testData.engine.settings.version,
      itemId: 'itemId',
      southConnectorId: 'southConnectorId',
      commandContent: {
        southCommand: testData.south.command,
        itemCommand: testData.south.itemCommand,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestSouthConnectorItemCommand;

    const content = new Array(2000).fill(0);
    const result: SouthConnectorItemTestResult = {
      raw: { type: 'time-values', content },
      transformed: null,
      connectionDuration: 5,
      queryDuration: 10
    };
    (
      service as unknown as {
        completeDualResultTestCommand(cmd: OIBusTestSouthConnectorItemCommand, r: SouthConnectorItemTestResult): void;
      }
    ).completeDualResultTestCommand(command, result);

    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[0].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { type: 'time-values', content: content.slice(0, 1000), truncated: true, totalSize: 2000 },
        transformed: null,
        connectionDuration: 5,
        queryDuration: 10
      })
    ]);

    const content2 = new Array(10).fill(0);
    const result2: SouthConnectorItemTestResult = {
      raw: { type: 'time-values', content: content2 },
      transformed: null,
      connectionDuration: 5,
      queryDuration: 10
    };
    (
      service as unknown as {
        completeDualResultTestCommand(cmd: OIBusTestSouthConnectorItemCommand, r: SouthConnectorItemTestResult): void;
      }
    ).completeDualResultTestCommand(command, result2);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { type: 'time-values', content: content2, truncated: false, totalSize: 10 },
        transformed: null,
        connectionDuration: 5,
        queryDuration: 10
      })
    ]);
  });

  it('should complete file test item command', () => {
    const command: OIBusTestSouthConnectorItemCommand = {
      id: 'testSouthItemId',
      type: 'test-south-item',
      targetVersion: testData.engine.settings.version,
      itemId: 'itemId',
      southConnectorId: 'southConnectorId',
      commandContent: {
        southCommand: testData.south.command,
        itemCommand: testData.south.itemCommand,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    } as OIBusTestSouthConnectorItemCommand;

    const content: OIBusContent = { type: 'any', filePath: 'file.csv', content: 'content' };
    const result: SouthConnectorItemTestResult = { raw: content, transformed: null, connectionDuration: 5, queryDuration: 10 };
    (
      service as unknown as {
        completeDualResultTestCommand(cmd: OIBusTestSouthConnectorItemCommand, r: SouthConnectorItemTestResult): void;
      }
    ).completeDualResultTestCommand(command, result);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[0].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { type: 'any', filePath: 'file.csv', content: content.content, truncated: false, totalSize: content.content!.length },
        transformed: null,
        connectionDuration: 5,
        queryDuration: 10
      })
    ]);

    const content2 = 'A'.repeat(500 * 1025);
    const fileContent2: OIBusContent = { type: 'any', filePath: 'file.csv', content: content2 };
    const result2: SouthConnectorItemTestResult = { raw: fileContent2, transformed: null, connectionDuration: 5, queryDuration: 10 };
    (
      service as unknown as {
        completeDualResultTestCommand(cmd: OIBusTestSouthConnectorItemCommand, r: SouthConnectorItemTestResult): void;
      }
    ).completeDualResultTestCommand(command, result2);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[1].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { type: 'any', filePath: 'file.csv', content: content2.slice(0, 1024 * 500), truncated: true, totalSize: 1025 * 500 },
        transformed: null,
        connectionDuration: 5,
        queryDuration: 10
      })
    ]);

    const fileContent3: OIBusContent = { type: 'any', filePath: 'file.csv' };
    const result3: SouthConnectorItemTestResult = { raw: fileContent3, transformed: null, connectionDuration: 5, queryDuration: 10 };
    (
      service as unknown as {
        completeDualResultTestCommand(cmd: OIBusTestSouthConnectorItemCommand, r: SouthConnectorItemTestResult): void;
      }
    ).completeDualResultTestCommand(command, result3);
    assert.deepStrictEqual(oIAnalyticsCommandRepository.markAsCompleted.mock.calls[2].arguments, [
      command.id,
      testData.constants.dates.FAKE_NOW,
      JSON.stringify({
        raw: { type: 'any', filePath: 'file.csv', truncated: false, totalSize: 0 },
        transformed: null,
        connectionDuration: 5,
        queryDuration: 10
      })
    ]);
  });

  it('should properly convert to DTO without audit fields', () => {
    for (const command of testData.oIAnalytics.commands.oIBusList) {
      const { createdBy: _createdBy, updatedBy: _updatedBy, createdAt: _createdAt, updatedAt: _updatedAt, ...expected } = command;
      assert.deepStrictEqual(toOIBusCommandDTO(command), expected);
    }
  });

  it('should properly convert custom transformer commands to DTO', () => {
    const baseCommand = {
      status: 'COMPLETED' as const,
      ack: true,
      retrievedDate: testData.constants.dates.DATE_1,
      completedDate: testData.constants.dates.DATE_2,
      result: 'ok',
      targetVersion: testData.engine.settings.version
    };
    const auditFields = {
      createdBy: '',
      updatedBy: '',
      createdAt: testData.constants.dates.DATE_1,
      updatedAt: testData.constants.dates.DATE_2
    };
    const createCommand: OIBusCreateCustomTransformerCommand = {
      ...auditFields,
      ...baseCommand,
      id: 'createCustomTransformerId',
      type: 'create-custom-transformer',
      commandContent: testData.transformers.command
    };
    const updateCommand: OIBusUpdateCustomTransformerCommand = {
      ...auditFields,
      ...baseCommand,
      id: 'updateCustomTransformerId',
      type: 'update-custom-transformer',
      transformerId: 'transformerId1',
      commandContent: testData.transformers.command
    };
    const deleteCommand: OIBusDeleteCustomTransformerCommand = {
      ...auditFields,
      ...baseCommand,
      id: 'deleteCustomTransformerId',
      type: 'delete-custom-transformer',
      transformerId: 'transformerId1'
    };
    const testCommand: OIBusTestCustomTransformerCommand = {
      ...auditFields,
      ...baseCommand,
      id: 'testCustomTransformerId',
      type: 'test-custom-transformer',
      commandContent: { command: testData.transformers.command, testRequest: { inputData: 'raw', options: {} } }
    };

    assert.deepStrictEqual(toOIBusCommandDTO(createCommand), {
      ...baseCommand,
      id: 'createCustomTransformerId',
      type: 'create-custom-transformer',
      commandContent: testData.transformers.command
    });
    assert.deepStrictEqual(toOIBusCommandDTO(updateCommand), {
      ...baseCommand,
      id: 'updateCustomTransformerId',
      type: 'update-custom-transformer',
      transformerId: 'transformerId1',
      commandContent: testData.transformers.command
    });
    assert.deepStrictEqual(toOIBusCommandDTO(deleteCommand), {
      ...baseCommand,
      id: 'deleteCustomTransformerId',
      type: 'delete-custom-transformer',
      transformerId: 'transformerId1'
    });
    assert.deepStrictEqual(toOIBusCommandDTO(testCommand), {
      ...baseCommand,
      id: 'testCustomTransformerId',
      type: 'test-custom-transformer',
      commandContent: { command: testData.transformers.command, testRequest: { inputData: 'raw', options: {} } }
    });
  });

  it('should never expose audit fields, whatever the command type', () => {
    for (const type of OIBUS_COMMAND_TYPES) {
      const command = {
        ...testData.oIAnalytics.commands.oIBusList[0],
        type,
        createdBy: 'createdBy',
        updatedBy: 'updatedBy'
      } as unknown as OIBusCommand;
      const dto = toOIBusCommandDTO(command);
      assert.strictEqual(dto.type, type);
      assert.strictEqual(dto.id, command.id);
      assert.strictEqual(dto.targetVersion, command.targetVersion);
      for (const field of ['createdBy', 'updatedBy', 'createdAt', 'updatedAt']) {
        assert.ok(!(field in dto), `${type} must not expose ${field}`);
      }
    }
  });
});

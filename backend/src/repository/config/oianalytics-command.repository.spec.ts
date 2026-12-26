import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { Database } from 'better-sqlite3';

import type { HistoryQueryCommandDTO, HistoryQueryItemCommandDTO } from '../../../shared/model/api/history-query.model';
import type { NorthConnectorCommandDTO } from '../../../shared/model/api/north-connector.model';
import type { SouthConnectorCommandDTO, SouthConnectorItemCommandDTO } from '../../../shared/model/api/south-connector.model';
import type { CustomTransformerCommandDTO, TransformerTestRequest } from '../../../shared/model/api/transformer.model';
import { createPageFromArray } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthSettings } from '../../../shared/model/connector/south-settings.model';
import type { CacheSearchParam } from '../../../shared/model/domain/engine.model';
import type { SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { OIBusUpdateVersionCommand } from '../../model/oianalytics-command.model';
import type {
  OIAnalyticsFetchCreateCertificateCommandDTO,
  OIAnalyticsFetchCreateCustomTransformerCommandDTO,
  OIAnalyticsFetchCreateHistoryQueryCommandDTO,
  OIAnalyticsFetchCreateNorthConnectorCommandDTO,
  OIAnalyticsFetchCreateOrUpdateHistoryQuerySouthItemsFromCSVCommandDTO,
  OIAnalyticsFetchCreateOrUpdateSouthConnectorItemsFromCSVCommandDTO,
  OIAnalyticsFetchCreateSouthConnectorCommandDTO,
  OIAnalyticsFetchDeleteCertificateCommandDTO,
  OIAnalyticsFetchDeleteCustomTransformerCommandDTO,
  OIAnalyticsFetchDeleteHistoryQueryCommandDTO,
  OIAnalyticsFetchDeleteNorthConnectorCommandDTO,
  OIAnalyticsFetchDeleteScanModeCommandDTO,
  OIAnalyticsFetchDeleteSouthConnectorCommandDTO,
  OIAnalyticsFetchDumpMemoryCommandDTO,
  OIAnalyticsFetchGetHistoryCacheFileContentCommandDTO,
  OIAnalyticsFetchGetNorthCacheFileContentCommandDTO,
  OIAnalyticsFetchImportCertificateCommandDTO,
  OIAnalyticsFetchImportConfigurationCommandDTO,
  OIAnalyticsFetchReinstateCertificateCommandDTO,
  OIAnalyticsFetchRestartEngineCommandDTO,
  OIAnalyticsFetchRetrieveLogsDatabaseCommandDTO,
  OIAnalyticsFetchRevokeCertificateAuthorityCommandDTO,
  OIAnalyticsFetchRevokeCertificateCommandDTO,
  OIAnalyticsFetchSearchHistoryCacheContentCommandDTO,
  OIAnalyticsFetchSearchNorthCacheContentCommandDTO,
  OIAnalyticsFetchSetpointCommandDTO,
  OIAnalyticsFetchTestCustomTransformerCommandDTO,
  OIAnalyticsFetchTestHistoryQueryNorthConnectionCommandDTO,
  OIAnalyticsFetchTestHistoryQuerySouthConnectionCommandDTO,
  OIAnalyticsFetchTestHistoryQuerySouthItemConnectionCommandDTO,
  OIAnalyticsFetchTestNorthConnectionCommandDTO,
  OIAnalyticsFetchTestSouthConnectionCommandDTO,
  OIAnalyticsFetchTestSouthItemCommandDTO,
  OIAnalyticsFetchTestTransformerCommandDTO,
  OIAnalyticsFetchUpdateCertificateCommandDTO,
  OIAnalyticsFetchUpdateCustomTransformerCommandDTO,
  OIAnalyticsFetchUpdateEngineGeneralCommandDTO,
  OIAnalyticsFetchUpdateEngineLoggerCommandDTO,
  OIAnalyticsFetchUpdateEngineProxyCommandDTO,
  OIAnalyticsFetchUpdateEngineTransformationCommandDTO,
  OIAnalyticsFetchUpdateEngineWebServerCommandDTO,
  OIAnalyticsFetchUpdateHistoryCacheContentCommandDTO,
  OIAnalyticsFetchUpdateHistoryQueryCommandDTO,
  OIAnalyticsFetchUpdateHistoryQueryStatusCommandDTO,
  OIAnalyticsFetchUpdateNorthCacheContentCommandDTO,
  OIAnalyticsFetchUpdateNorthConnectorCommandDTO,
  OIAnalyticsFetchUpdateNorthConnectorStatusCommandDTO,
  OIAnalyticsFetchUpdateRegistrationSettingsCommandDTO,
  OIAnalyticsFetchUpdateScanModeCommandDTO,
  OIAnalyticsFetchUpdateSouthConnectorCommandDTO,
  OIAnalyticsFetchUpdateSouthConnectorStatusCommandDTO,
  OIAnalyticsFetchUpdateVersionCommandDTO
} from '../../service/oia/oianalytics.model';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import { stripAuditFields } from '../../tests/utils/test-utils';
import OIAnalyticsCommandRepository from './oianalytics-command.repository';

const TEST_DB_PATH = 'src/tests/test-config-command.db';

let database: Database;
describe('OIAnalyticsCommandRepository', () => {
  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  let repository: OIAnalyticsCommandRepository;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
    repository = new OIAnalyticsCommandRepository(database);
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('should properly list commands', () => {
    assert.deepStrictEqual(repository.findAll().map(stripAuditFields), testData.oIAnalytics.commands.oIBusList.map(stripAuditFields));
  });

  it('should properly search commands and page them', () => {
    const filteredResult = repository.search({
      types: ['update-version'],
      status: ['RUNNING'],
      ack: false,
      start: testData.constants.dates.JANUARY_1ST_2020_UTC,
      end: testData.constants.dates.FAKE_NOW_IN_FUTURE,
      page: 0
    });
    assert.deepStrictEqual(
      { ...filteredResult, content: filteredResult.content.map(stripAuditFields) },
      createPageFromArray(
        testData.oIAnalytics.commands.oIBusList
          .filter(element => ['update-version'].includes(element.type) && ['RUNNING'].includes(element.status))
          .map(stripAuditFields),
        50,
        0
      )
    );

    const searchResult = repository.search({
      types: [],
      status: [],
      ack: undefined,
      start: undefined,
      end: undefined,
      page: 0
    });
    assert.deepStrictEqual(
      { ...searchResult, content: searchResult.content.sort((a, b) => a.id.localeCompare(b.id)).map(stripAuditFields) },
      createPageFromArray(testData.oIAnalytics.commands.oIBusList.sort((a, b) => a.id.localeCompare(b.id)).map(stripAuditFields), 50, 0)
    );
  });

  it('should properly search commands and list them', () => {
    assert.deepStrictEqual(
      repository
        .list({
          types: ['update-version'],
          status: ['RUNNING'],
          ack: false,
          start: testData.constants.dates.JANUARY_1ST_2020_UTC,
          end: testData.constants.dates.FAKE_NOW_IN_FUTURE
        })
        .map(stripAuditFields),
      testData.oIAnalytics.commands.oIBusList
        .filter(element => ['update-version'].includes(element.type) && ['RUNNING'].includes(element.status))
        .map(stripAuditFields)
    );
    const listResult = repository.list({
      types: [],
      status: [],
      ack: undefined,
      start: undefined,
      end: undefined
    });
    assert.deepStrictEqual(
      listResult.sort((a, b) => a.id.localeCompare(b.id)).map(stripAuditFields),
      testData.oIAnalytics.commands.oIBusList.sort((a, b) => a.id.localeCompare(b.id)).map(stripAuditFields)
    );
  });

  it('should properly find by id', () => {
    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.commands.oIBusList[2].id)),
      stripAuditFields(testData.oIAnalytics.commands.oIBusList[2])
    );
    assert.strictEqual(repository.findById('badId'), null);
  });

  it('should properly find the first command to execute', () => {
    const firstToExecute = repository.findFirstToExecute();
    assert.ok(firstToExecute !== null);
    assert.ok(['RETRIEVED', 'RUNNING'].includes(firstToExecute!.status));
  });

  it('should count the commands not executed yet', () => {
    const pending = repository.findAll().filter(command => ['RETRIEVED', 'RUNNING'].includes(command.status));
    assert.ok(pending.length > 0);
    assert.strictEqual(repository.countPending(), pending.length);
  });

  it('should create an update version command', () => {
    const command: OIAnalyticsFetchUpdateVersionCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[0] as OIAnalyticsFetchUpdateVersionCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: {
        version: 'v3.5.0-beta',
        assetId: 'assetId',
        assetSha256: command.assetSha256,
        backupFolders: 'cache/*',
        updateLauncher: false
      }
    });
  });

  it('should read an update version command received without the digest of its archive', () => {
    const { assetSha256: _assetSha256, ...command } = testData.oIAnalytics.commands
      .oIAnalyticsList[0] as OIAnalyticsFetchUpdateVersionCommandDTO;
    repository.create({ ...command, id: 'commandWithoutDigest' });

    const created = repository.findById('commandWithoutDigest') as OIBusUpdateVersionCommand;
    assert.strictEqual(created.commandContent.assetSha256, null);
  });

  it('should read an update version command stored before OIAnalytics sent the digest of its archive', () => {
    const command = testData.oIAnalytics.commands.oIAnalyticsList[0] as OIAnalyticsFetchUpdateVersionCommandDTO;
    repository.create({ ...command, id: 'legacyCommand' });
    database
      .prepare('UPDATE commands SET command_content = ? WHERE id = ?;')
      .run(
        JSON.stringify({ version: 'v3.5.0-beta', assetId: 'assetId', backupFolders: 'cache/*', updateLauncher: false }),
        'legacyCommand'
      );

    const legacy = repository.findById('legacyCommand') as OIBusUpdateVersionCommand;
    assert.deepStrictEqual(legacy.commandContent, {
      version: 'v3.5.0-beta',
      assetId: 'assetId',
      assetSha256: null,
      backupFolders: 'cache/*',
      updateLauncher: false
    });
  });

  it('should create an update engine general command', () => {
    const command: OIAnalyticsFetchUpdateEngineGeneralCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[1] as OIAnalyticsFetchUpdateEngineGeneralCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: command.commandContent
    });
  });

  it('should create an update engine web server command', () => {
    const command: OIAnalyticsFetchUpdateEngineWebServerCommandDTO = {
      id: 'web-server-command-id',
      type: 'update-engine-web-server',
      targetVersion: testData.oIAnalytics.commands.oIAnalyticsList[1].targetVersion,
      commandContent: { port: 8080, authTokenDuration: '7d' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: command.commandContent
    });
  });

  it('should create an update engine proxy command', () => {
    const command: OIAnalyticsFetchUpdateEngineProxyCommandDTO = {
      id: 'proxy-command-id',
      type: 'update-engine-proxy',
      targetVersion: testData.oIAnalytics.commands.oIAnalyticsList[1].targetVersion,
      commandContent: { enabled: false }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: command.commandContent
    });
  });

  it('should create an update engine logger command', () => {
    const command: OIAnalyticsFetchUpdateEngineLoggerCommandDTO = {
      id: 'logger-command-id',
      type: 'update-engine-logger',
      targetVersion: testData.oIAnalytics.commands.oIAnalyticsList[1].targetVersion,
      commandContent: {
        console: { level: 'info' },
        file: { level: 'info', maxFileSize: 50, numberOfFiles: 5 },
        database: { level: 'info', retention: { error: 90, info: 30, debug: 7, trace: 1 } },
        loki: { level: 'info', interval: 60, address: '', username: '', password: '' },
        oia: { level: 'info', interval: 60 }
      } as never
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: command.commandContent
    });
  });

  it('should create an update engine transformation command', () => {
    const command: OIAnalyticsFetchUpdateEngineTransformationCommandDTO = {
      id: 'transformation-command-id',
      type: 'update-engine-transformation',
      targetVersion: testData.oIAnalytics.commands.oIAnalyticsList[1].targetVersion,
      commandContent: testData.engine.transformationCommand
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: command.commandContent
    });
  });

  it('should return null when there is no first command to execute', () => {
    const allCommands = repository.findAll();
    for (const command of allCommands) {
      database.prepare(`UPDATE commands SET status = 'COMPLETED' WHERE id = ?;`).run(command.id);
    }
    assert.strictEqual(repository.findFirstToExecute(), null);

    // restore statuses for other tests
    for (const command of allCommands) {
      database.prepare(`UPDATE commands SET status = ? WHERE id = ?;`).run(command.status, command.id);
    }
  });

  it('should create a restart command', () => {
    const command: OIAnalyticsFetchRestartEngineCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[2] as OIAnalyticsFetchRestartEngineCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null
    });
  });

  it('should create a create-or-update-south-items-from-csv command', () => {
    const command: OIAnalyticsFetchCreateOrUpdateSouthConnectorItemsFromCSVCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[10] as OIAnalyticsFetchCreateOrUpdateSouthConnectorItemsFromCSVCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      southConnectorId: command.southConnectorId,
      commandContent: {
        contentSha256: command.contentFile!.sha256,
        deleteItemsNotPresent: command.deleteItemsNotPresent,
        delimiter: command.delimiter
      }
    });
  });

  it('should create an update scan mode command', () => {
    const command: OIAnalyticsFetchUpdateScanModeCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[3] as OIAnalyticsFetchUpdateScanModeCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: command.commandContent,
      scanModeId: command.scanModeId
    });
  });

  it('should create a create south command', () => {
    const command: OIAnalyticsFetchCreateSouthConnectorCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[11] as OIAnalyticsFetchCreateSouthConnectorCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: { contentSha256: command.contentFile!.sha256 },
      southConnectorId: command.retrieveSecretsFromSouth
    });
  });

  it('should create a create south command without retrieve secrets from South', () => {
    const command: OIAnalyticsFetchCreateSouthConnectorCommandDTO = JSON.parse(
      JSON.stringify(testData.oIAnalytics.commands.oIAnalyticsList[11])
    ) as OIAnalyticsFetchCreateSouthConnectorCommandDTO;
    command.id = 'create-south-without-secrets';
    command.retrieveSecretsFromSouth = null;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: { contentSha256: command.contentFile!.sha256 },
      southConnectorId: ''
    });
  });

  it('should create an update south command', () => {
    const command: OIAnalyticsFetchUpdateSouthConnectorCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[4] as OIAnalyticsFetchUpdateSouthConnectorCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: { contentSha256: command.contentFile!.sha256 },
      southConnectorId: command.southConnectorId
    });
  });

  it('should create a create north command', () => {
    const command: OIAnalyticsFetchCreateNorthConnectorCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[12] as OIAnalyticsFetchCreateNorthConnectorCommandDTO;
    repository.create(command);

    const result = repository.findById(command.id)!;
    assert.strictEqual(result.id, command.id);
    assert.strictEqual(result.type, command.type);
    assert.strictEqual(result.status, 'RETRIEVED');
    assert.strictEqual(result.ack, false);
    assert.strictEqual(result.retrievedDate, testData.constants.dates.FAKE_NOW);
    assert.strictEqual(result.completedDate, null);
    assert.strictEqual(result.result, null);
    assert.strictEqual(result.targetVersion, command.targetVersion);
    assert.strictEqual(result.northConnectorId, command.retrieveSecretsFromNorth);
  });

  it('should create a create north command without retrieved secrets from North', () => {
    const command: OIAnalyticsFetchCreateNorthConnectorCommandDTO = JSON.parse(
      JSON.stringify(testData.oIAnalytics.commands.oIAnalyticsList[12])
    ) as OIAnalyticsFetchCreateNorthConnectorCommandDTO;
    command.id = 'create-north-without-secrets';
    command.retrieveSecretsFromNorth = null;
    repository.create(command);

    const result = repository.findById(command.id)!;
    assert.strictEqual(result.id, command.id);
    assert.strictEqual(result.type, command.type);
    assert.strictEqual(result.status, 'RETRIEVED');
    assert.strictEqual(result.ack, false);
    assert.strictEqual(result.retrievedDate, testData.constants.dates.FAKE_NOW);
    assert.strictEqual(result.completedDate, null);
    assert.strictEqual(result.result, null);
    assert.strictEqual(result.targetVersion, command.targetVersion);
    assert.strictEqual(result.northConnectorId, '');
  });

  it('should create an update north command', () => {
    const command: OIAnalyticsFetchUpdateNorthConnectorCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[5] as OIAnalyticsFetchUpdateNorthConnectorCommandDTO;
    repository.create(command);

    const result = repository.findById(command.id)!;
    assert.strictEqual(result.id, command.id);
    assert.strictEqual(result.type, command.type);
    assert.strictEqual(result.status, 'RETRIEVED');
    assert.strictEqual(result.ack, false);
    assert.strictEqual(result.retrievedDate, testData.constants.dates.FAKE_NOW);
    assert.strictEqual(result.completedDate, null);
    assert.strictEqual(result.result, null);
    assert.strictEqual(result.targetVersion, command.targetVersion);
    assert.strictEqual(result.northConnectorId, command.northConnectorId);
  });

  it('should create a delete scan mode command', () => {
    const command: OIAnalyticsFetchDeleteScanModeCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[6] as OIAnalyticsFetchDeleteScanModeCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      scanModeId: command.scanModeId
    });
  });

  it('should create a delete south command', () => {
    const command: OIAnalyticsFetchDeleteSouthConnectorCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[7] as OIAnalyticsFetchDeleteSouthConnectorCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      southConnectorId: command.southConnectorId
    });
  });

  it('should create a test south connection command', () => {
    const command: OIAnalyticsFetchTestSouthConnectionCommandDTO = {
      id: 'testSouthConnectionCommandId',
      targetVersion: 'v3.5.0',
      type: 'test-south-connection',
      southConnectorId: 'southId',
      commandContent: {} as SouthConnectorCommandDTO
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      southConnectorId: 'southId',
      commandContent: {}
    });
  });

  it('should create a test south item command', () => {
    const command: OIAnalyticsFetchTestSouthItemCommandDTO = {
      id: 'testSouthItemCommandId',
      targetVersion: 'v3.5.0',
      type: 'test-south-item',
      southConnectorId: 'southId',
      itemId: 'itemId',
      commandContent: {
        southCommand: {} as SouthConnectorCommandDTO,
        itemCommand: {} as SouthConnectorItemCommandDTO,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      itemId: 'itemId',
      southConnectorId: 'southId',
      commandContent: {
        southCommand: {},
        itemCommand: {},
        testingSettings: {}
      }
    });
  });

  it('should create a delete north command', () => {
    const command: OIAnalyticsFetchDeleteNorthConnectorCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[8] as OIAnalyticsFetchDeleteNorthConnectorCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      northConnectorId: command.northConnectorId
    });
  });

  it('should create a test north connection command', () => {
    const command: OIAnalyticsFetchTestNorthConnectionCommandDTO = {
      id: 'testNorthConnectionCommandId',
      targetVersion: 'v3.5.0',
      type: 'test-north-connection',
      northConnectorId: 'northId',
      commandContent: {} as NorthConnectorCommandDTO
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: 'northId',
      commandContent: {}
    });
  });

  it('should create an update registration settings command', () => {
    const command: OIAnalyticsFetchUpdateRegistrationSettingsCommandDTO = testData.oIAnalytics.commands
      .oIAnalyticsList[13] as OIAnalyticsFetchUpdateRegistrationSettingsCommandDTO;
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: command.commandContent
    });
  });

  it('should mark a command as COMPLETED', () => {
    repository.markAsCompleted(testData.oIAnalytics.commands.oIBusList[0].id, testData.constants.dates.FAKE_NOW, 'ok');

    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.commands.oIBusList[0].id)),
      stripAuditFields({
        ...JSON.parse(JSON.stringify(testData.oIAnalytics.commands.oIBusList[0])),
        completedDate: testData.constants.dates.FAKE_NOW,
        result: 'ok',
        status: 'COMPLETED',
        ack: false
      })
    );
  });

  it('should replace the content of a command', () => {
    const command = repository.findAll().find(element => element.type === 'create-north')!;

    repository.updateContent(command.id, { name: 'new content' });

    assert.deepStrictEqual(repository.findById(command.id), { ...command, commandContent: { name: 'new content' } });
    repository.updateContent(command.id, (command as unknown as { commandContent: Record<string, unknown> }).commandContent);
  });

  it('should mark a command as ERRORED', () => {
    repository.markAsErrored(testData.oIAnalytics.commands.oIBusList[1].id, 'not ok');

    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.commands.oIBusList[1].id)),
      stripAuditFields({
        ...JSON.parse(JSON.stringify(testData.oIAnalytics.commands.oIBusList[1])),
        result: 'not ok',
        status: 'ERRORED'
      })
    );
  });

  it('should mark a command as RUNNING', () => {
    repository.markAsRunning(testData.oIAnalytics.commands.oIBusList[2].id);

    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.commands.oIBusList[2].id)),
      stripAuditFields({
        ...JSON.parse(JSON.stringify(testData.oIAnalytics.commands.oIBusList[2])),
        status: 'RUNNING'
      })
    );
  });

  it('should mark a command as Acknowledged', () => {
    repository.markAsAcknowledged(testData.oIAnalytics.commands.oIBusList[3].id);

    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.commands.oIBusList[3].id)),
      stripAuditFields({
        ...JSON.parse(JSON.stringify(testData.oIAnalytics.commands.oIBusList[3])),
        ack: true
      })
    );
  });

  it('should mark a command as DELETED, except while it is running', () => {
    const id = testData.oIAnalytics.commands.oIBusList[3].id;
    const before = repository.findById(id)!;

    repository.markAsRunning(id);
    repository.markAsDeleted(id);
    assert.deepStrictEqual(stripAuditFields(repository.findById(id)), stripAuditFields({ ...before, status: 'RUNNING', ack: true }));

    repository.markAsCompleted(id, testData.constants.dates.FAKE_NOW, 'ok');
    repository.markAsDeleted(id);
    assert.deepStrictEqual(
      stripAuditFields(repository.findById(id)),
      stripAuditFields({ ...before, status: 'DELETED', ack: true, completedDate: testData.constants.dates.FAKE_NOW, result: 'ok' })
    );
    assert.ok(repository.list({ types: [], status: ['DELETED'], ack: true, start: undefined, end: undefined }).some(c => c.id === id));
    assert.notStrictEqual(repository.findFirstToExecute()?.id, id);
  });

  it('should mark a command as CANCELLED', () => {
    repository.cancel(testData.oIAnalytics.commands.oIBusList[4].id);

    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.commands.oIBusList[4].id)),
      stripAuditFields({
        ...JSON.parse(JSON.stringify(testData.oIAnalytics.commands.oIBusList[4])),
        status: 'CANCELLED'
      })
    );
  });

  it('should delete a command', () => {
    repository.delete(testData.oIAnalytics.commands.oIBusList[5].id);
    assert.strictEqual(repository.findById(testData.oIAnalytics.commands.oIBusList[5].id), null);
  });

  it('should create a create certificate command', () => {
    const command: OIAnalyticsFetchCreateCertificateCommandDTO = {
      id: 'createCertificateCommandId',
      targetVersion: 'v3.5.0',
      type: 'create-certificate',
      commandContent: { name: 'name', description: 'desc', regenerateCertificate: false, options: null }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: { name: 'name', description: 'desc', regenerateCertificate: false, options: null }
    });
  });

  it('should create an import certificate command', () => {
    const commandContent = {
      kind: 'key-pair' as const,
      name: 'name',
      description: 'desc',
      certificate: '-----BEGIN CERTIFICATE-----',
      privateKey: { encryptedKey: 'key', iv: 'iv', ciphertext: 'ciphertext' },
      privateKeyPassphrase: 'passphrase',
      certificateChain: null
    };
    const command: OIAnalyticsFetchImportCertificateCommandDTO = {
      id: 'importCertificateCommandId',
      targetVersion: 'v4.0.0',
      type: 'import-certificate',
      commandContent
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent
    });
  });

  it('should create an update certificate command', () => {
    const command: OIAnalyticsFetchUpdateCertificateCommandDTO = {
      id: 'updateCertificateCommandId',
      targetVersion: 'v3.5.0',
      type: 'update-certificate',
      certificateId: 'certificateId',
      commandContent: { name: 'name', description: 'desc', regenerateCertificate: false, options: null }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      certificateId: 'certificateId',
      commandContent: { name: 'name', description: 'desc', regenerateCertificate: false, options: null }
    });
  });

  it('should create a delete certificate command', () => {
    const command: OIAnalyticsFetchDeleteCertificateCommandDTO = {
      id: 'deleteCertificateCommandId',
      targetVersion: 'v3.5.0',
      type: 'delete-certificate',
      certificateId: 'certificateId'
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      certificateId: 'certificateId'
    });
  });

  it('should create a reinstate certificate command', () => {
    const command: OIAnalyticsFetchReinstateCertificateCommandDTO = {
      id: 'reinstateCertificateCommandId',
      targetVersion: 'v4.0.0',
      type: 'reinstate-certificate',
      certificateId: 'certificateId'
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      certificateId: 'certificateId'
    });
  });

  it('should create a revoke certificate command', () => {
    const command: OIAnalyticsFetchRevokeCertificateCommandDTO = {
      id: 'revokeCertificateCommandId',
      targetVersion: 'v4.0.0',
      type: 'revoke-certificate',
      certificateId: 'certificateId',
      commandContent: { reason: 'leaked' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      certificateId: 'certificateId',
      commandContent: { reason: 'leaked' }
    });
  });

  it('should create a revoke certificate authority command', () => {
    const command: OIAnalyticsFetchRevokeCertificateAuthorityCommandDTO = {
      id: 'revokeCertificateAuthorityCommandId',
      targetVersion: 'v4.0.0',
      type: 'revoke-certificate-authority',
      commandContent: { fingerprint: 'SHA256:authority', reason: null }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: { fingerprint: 'SHA256:authority', reason: null }
    });
  });

  it('should create a create history query command', () => {
    const command: OIAnalyticsFetchCreateHistoryQueryCommandDTO = {
      id: 'createHistoryQueryCommandId',
      targetVersion: 'v3.5.0',
      type: 'create-history-query',
      retrieveSecretsFromSouth: 'id1',
      retrieveSecretsFromNorth: 'id2',
      retrieveSecretsFromHistoryQuery: 'id3',
      contentFile: { sha256: 'digest' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: { contentSha256: command.contentFile!.sha256 },
      southConnectorId: command.retrieveSecretsFromSouth,
      northConnectorId: command.retrieveSecretsFromNorth,
      historyQueryId: command.retrieveSecretsFromHistoryQuery
    });
  });

  it('should create a create history query command without retrieve secrets', () => {
    const command: OIAnalyticsFetchCreateHistoryQueryCommandDTO = {
      id: 'createHistoryQueryWithoutSecretsCommandId',
      targetVersion: 'v3.5.0',
      type: 'create-history-query',
      retrieveSecretsFromSouth: null,
      retrieveSecretsFromNorth: null,
      retrieveSecretsFromHistoryQuery: null,
      contentFile: { sha256: 'digest' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: { contentSha256: command.contentFile!.sha256 },
      southConnectorId: '',
      northConnectorId: '',
      historyQueryId: ''
    });
  });

  it('should create an update history query command', () => {
    const command: OIAnalyticsFetchUpdateHistoryQueryCommandDTO = {
      id: 'updateHistoryQueryCommandId',
      targetVersion: 'v3.5.0',
      type: 'update-history-query',
      historyId: 'id1',
      contentFile: { sha256: 'digest' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      commandContent: { contentSha256: command.contentFile!.sha256 },
      historyQueryId: command.historyId
    });
  });

  it('should create a delete history query command', () => {
    const command: OIAnalyticsFetchDeleteHistoryQueryCommandDTO = {
      id: 'deleteHistoryQueryCommandId',
      targetVersion: 'v3.5.0',
      type: 'delete-history-query',
      historyId: 'id1'
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      targetVersion: command.targetVersion,
      historyQueryId: command.historyId
    });
  });

  it('should create a test history query north connection command', () => {
    const command: OIAnalyticsFetchTestHistoryQueryNorthConnectionCommandDTO = {
      id: 'testHistoryQueryNorthCommandId',
      targetVersion: 'v3.5.0',
      type: 'test-history-query-north-connection',
      historyId: 'h1',
      northConnectorId: 'n1',
      commandContent: {} as HistoryQueryCommandDTO
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'h1',
      northConnectorId: 'n1',
      commandContent: {}
    });
  });

  it('should create a test south connection command', () => {
    const command: OIAnalyticsFetchTestHistoryQuerySouthConnectionCommandDTO = {
      id: 'testHistoryQuerySouthCommandId',
      targetVersion: 'v3.5.0',
      type: 'test-history-query-south-connection',
      historyId: 'h1',
      southConnectorId: 's1',
      commandContent: {} as HistoryQueryCommandDTO
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'h1',
      southConnectorId: 's1',
      commandContent: {}
    });
  });

  it('should create a test south item command', () => {
    const command: OIAnalyticsFetchTestHistoryQuerySouthItemConnectionCommandDTO = {
      id: 'testHistoryQuerySouthItemCommandId',
      targetVersion: 'v3.5.0',
      type: 'test-history-query-south-item',
      historyId: 'h1',
      southConnectorId: 'southId',
      itemId: 'itemId',
      commandContent: {
        historyCommand: {} as HistoryQueryCommandDTO,
        itemCommand: {} as HistoryQueryItemCommandDTO,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: 'h1',
      itemId: 'itemId',
      southConnectorId: 'southId',
      commandContent: {
        historyCommand: {},
        itemCommand: {},
        testingSettings: {}
      }
    });
  });

  it('should create a create-or-update-history-query-south-items-from-csv command, without file when it targets an older OIBus', () => {
    const command: OIAnalyticsFetchCreateOrUpdateHistoryQuerySouthItemsFromCSVCommandDTO = {
      id: 'createOrUpdateHistoryQuerySouthItemsCommandId',
      targetVersion: 'v3.5.0',
      type: 'create-or-update-history-query-south-items-from-csv',
      historyId: 'h1',
      deleteItemsNotPresent: true,
      delimiter: ',',
      contentFile: null
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: command.historyId,
      commandContent: {
        contentSha256: null,
        deleteItemsNotPresent: command.deleteItemsNotPresent,
        delimiter: command.delimiter
      }
    });
  });

  it('should create a update-south-status command', () => {
    const command: OIAnalyticsFetchUpdateSouthConnectorStatusCommandDTO = {
      id: 'updateSouthStatusCommandId',
      targetVersion: 'v4.0.0',
      type: 'update-south-status',
      southConnectorId: 's1',
      enabled: false
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      southConnectorId: command.southConnectorId,
      commandContent: { enabled: false }
    });
  });

  it('should create a update-north-status command', () => {
    const command: OIAnalyticsFetchUpdateNorthConnectorStatusCommandDTO = {
      id: 'updateNorthStatusCommandId',
      targetVersion: 'v4.0.0',
      type: 'update-north-status',
      northConnectorId: 'n1',
      enabled: false
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: command.northConnectorId,
      commandContent: { enabled: false }
    });
  });

  it('should create a update-history-query-status command', () => {
    const command: OIAnalyticsFetchUpdateHistoryQueryStatusCommandDTO = {
      id: 'updateHistoryQueryStatusCommandId',
      targetVersion: 'v3.5.0',
      type: 'update-history-query-status',
      historyId: 'h1',
      historyQueryStatus: 'RUNNING'
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: command.historyId,
      commandContent: { historyQueryStatus: command.historyQueryStatus }
    });
  });

  it('should create a setpoint command', () => {
    const command: OIAnalyticsFetchSetpointCommandDTO = {
      id: 'setpointCommandId',
      targetVersion: 'v3.7.0',
      type: 'setpoint',
      northConnectorId: 'n1',
      commandContent: { pointId: 'reference', value: '123456' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: command.northConnectorId,
      commandContent: command.commandContent
    });
  });

  it('should properly read search-north-cache-content command from database', () => {
    const command: OIAnalyticsFetchSearchNorthCacheContentCommandDTO = {
      id: 'searchNorthCacheContentId',
      targetVersion: '3.8.0',
      type: 'search-north-cache-content',
      northConnectorId: 'northId1',
      commandContent: { searchParams: {} as CacheSearchParam, maxNumberOfFilesReturned: 1000 }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: command.northConnectorId,
      commandContent: command.commandContent
    });
  });

  it('should properly read search-history-cache-content command from database', () => {
    const command: OIAnalyticsFetchSearchHistoryCacheContentCommandDTO = {
      id: 'searchHistoryCacheContentId',
      targetVersion: '3.8.0',
      type: 'search-history-cache-content',
      historyQueryId: 'historyId1',
      commandContent: { searchParams: {} as CacheSearchParam, maxNumberOfFilesReturned: 1000 }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: command.historyQueryId,
      commandContent: command.commandContent
    });
  });

  it('should properly read get-north-cache-file-content command from database', () => {
    const command: OIAnalyticsFetchGetNorthCacheFileContentCommandDTO = {
      id: 'getNorthCacheFileContentId',
      targetVersion: '3.8.0',
      type: 'get-north-cache-file-content',
      northConnectorId: 'northId1',
      commandContent: { folder: 'error' as const, filename: 'file.txt' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: command.northConnectorId,
      commandContent: command.commandContent
    });
  });

  it('should properly read get-history-cache-file-content command from database', () => {
    const command: OIAnalyticsFetchGetHistoryCacheFileContentCommandDTO = {
      id: 'getHistoryCacheFileContentId',
      targetVersion: '3.8.0',
      type: 'get-history-cache-file-content',
      historyQueryId: 'historyId1',
      commandContent: { folder: 'error' as const, filename: 'file.txt' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: command.historyQueryId,
      commandContent: command.commandContent
    });
  });

  it('should properly read update-north-cache-content command from database', () => {
    const command: OIAnalyticsFetchUpdateNorthCacheContentCommandDTO = {
      id: 'updateNorthCacheContentId',
      targetVersion: '3.8.0',
      type: 'update-north-cache-content',
      northConnectorId: 'northId1',
      commandContent: {
        cache: { remove: [], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      northConnectorId: command.northConnectorId,
      commandContent: command.commandContent
    });
  });

  it('should properly read update-history-cache-content command from database', () => {
    const command: OIAnalyticsFetchUpdateHistoryCacheContentCommandDTO = {
      id: 'updateHistoryCacheContentId',
      targetVersion: '3.8.0',
      type: 'update-history-cache-content',
      historyQueryId: 'historyId1',
      commandContent: {
        cache: { remove: [], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      historyQueryId: command.historyQueryId,
      commandContent: command.commandContent
    });
  });

  it('should create a create-custom-transformer command', () => {
    const command: OIAnalyticsFetchCreateCustomTransformerCommandDTO = {
      id: 'createCustomTransformerId',
      targetVersion: 'v3.8.0',
      type: 'create-custom-transformer',
      commandContent: {} as CustomTransformerCommandDTO
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: {}
    });
  });

  it('should create an update-custom-transformer command', () => {
    const command: OIAnalyticsFetchUpdateCustomTransformerCommandDTO = {
      id: 'updateCustomTransformerId',
      targetVersion: 'v3.8.0',
      type: 'update-custom-transformer',
      transformerId: 'tr1',
      commandContent: {} as CustomTransformerCommandDTO
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      transformerId: 'tr1',
      commandContent: {}
    });
  });

  it('should create a delete-custom-transformer command', () => {
    const command: OIAnalyticsFetchDeleteCustomTransformerCommandDTO = {
      id: 'deleteCustomTransformerId',
      targetVersion: 'v3.8.0',
      type: 'delete-custom-transformer',
      transformerId: 'tr1'
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      transformerId: 'tr1'
    });
  });

  for (const type of ['dump-memory', 'retrieve-logs-database'] as const) {
    it(`should create a ${type} command`, () => {
      const command: OIAnalyticsFetchDumpMemoryCommandDTO | OIAnalyticsFetchRetrieveLogsDatabaseCommandDTO = {
        id: `${type}Id`,
        targetVersion: 'v3.10.0',
        type
      };
      repository.create(command);

      assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
        id: command.id,
        type,
        status: 'RETRIEVED',
        ack: false,
        targetVersion: command.targetVersion,
        retrievedDate: testData.constants.dates.FAKE_NOW,
        completedDate: null,
        result: null
      });
    });
  }

  it('should create an import-configuration command', () => {
    const command: OIAnalyticsFetchImportConfigurationCommandDTO = {
      id: 'importConfigurationId',
      targetVersion: 'v3.10.0',
      type: 'import-configuration',
      commandContent: { fileId: 'fileId' }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: { fileId: 'fileId' }
    });
  });

  it('should create a test-custom-transformer command', () => {
    const command: OIAnalyticsFetchTestCustomTransformerCommandDTO = {
      id: 'testCustomTransformerId',
      targetVersion: 'v3.8.0',
      type: 'test-custom-transformer',
      commandContent: { inputData: 'test-input' } as TransformerTestRequest
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      commandContent: { inputData: 'test-input' }
    });
  });

  it('should create a test-transformer command with pasted input data', () => {
    const command: OIAnalyticsFetchTestTransformerCommandDTO = {
      id: 'testTransformerPasteId',
      targetVersion: 'v3.9.0',
      type: 'test-transformer',
      transformerId: 'tr1',
      commandContent: { inputData: 'test-input' } as TransformerTestRequest
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      transformerId: 'tr1',
      commandContent: { inputData: 'test-input' }
    });
  });

  it('should create a test-transformer command with a south item', () => {
    const command: OIAnalyticsFetchTestTransformerCommandDTO = {
      id: 'testTransformerItemId',
      targetVersion: 'v3.9.0',
      type: 'test-transformer',
      transformerId: 'tr1',
      commandContent: {
        southId: 'southId',
        southType: 'opcua',
        itemName: 'Current',
        southSettings: {} as SouthSettings,
        itemSettings: {} as SouthItemSettings,
        testingSettings: {} as SouthConnectorItemTestingSettings
      }
    };
    repository.create(command);

    assert.deepStrictEqual(stripAuditFields(repository.findById(command.id)), {
      id: command.id,
      type: command.type,
      status: 'RETRIEVED',
      ack: false,
      targetVersion: command.targetVersion,
      retrievedDate: testData.constants.dates.FAKE_NOW,
      completedDate: null,
      result: null,
      transformerId: 'tr1',
      commandContent: {
        southId: 'southId',
        southType: 'opcua',
        itemName: 'Current',
        southSettings: {},
        itemSettings: {},
        testingSettings: {}
      }
    });
  });
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { ConfigurationWorkflowCommandDTO } from '../../../shared/model/api/configuration-workflow.model';
import type { SouthMQTTSettings } from '../../../shared/model/connector/south-settings.model';
import type { ConfigExportDTO, OIBusConfigurationDTO } from '../../../shared/model/oia/config-transfer.model';
import type { OIAnalyticsSouthCommandDTO } from '../../../shared/model/oia/oianalytics-configuration.model';

import type CertificateRepository from '../../repository/config/certificate.repository';
import type ConfigurationWorkflowRepository from '../../repository/config/configuration-workflow.repository';
import type EngineRepository from '../../repository/config/engine.repository';
import type HistoryQueryRepository from '../../repository/config/history-query.repository';
import type NorthConnectorRepository from '../../repository/config/north-connector.repository';
import type ScanModeRepository from '../../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../../repository/config/south-connector.repository';
import type TransformerRepository from '../../repository/config/transformer.repository';
import type UserRepository from '../../repository/config/user.repository';
import testData from '../../tests/utils/test-data';
import { createMock } from '../../tests/utils/test-utils';
import JoiValidator from '../../web-server/controllers/validators/joi.validator';
import type OIAnalyticsRegistrationService from '../oia/oianalytics-registration.service';
import ConfigImportService, { ConfigImportError } from './config-import.service';
import ConfigTransferService from './config-transfer.service';
import ConfigTransferBuilderService from './config-transfer-builder.service';
import type { ConfigUpgrade, JsonObject } from './config-upgrades/config-upgrade';
import { forEachSouth } from './config-upgrades/config-upgrade';
import { CONFIG_UPGRADES } from './config-upgrades/registry';

/** Version of the importing OIBus the tests pin, independently of `package.json`. */
const CURRENT_VERSION = '4.1.0';

describe('Config Import Service', () => {
  let service: ConfigImportService;
  let exportedFile: ConfigExportDTO;

  beforeEach(() => {
    const engineRepository = createMock<EngineRepository>();
    const scanModeRepository = createMock<ScanModeRepository>();
    const certificateRepository = createMock<CertificateRepository>();
    const userRepository = createMock<UserRepository>();
    const southRepository = createMock<SouthConnectorRepository>();
    const northRepository = createMock<NorthConnectorRepository>();
    const historyQueryRepository = createMock<HistoryQueryRepository>();
    const transformerRepository = createMock<TransformerRepository>();
    const oIAnalyticsRegistrationService = createMock<OIAnalyticsRegistrationService>();

    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);
    scanModeRepository.findAll.mock.mockImplementation(() => testData.scanMode.list);
    certificateRepository.list.mock.mockImplementation(() => testData.certificates.list);
    userRepository.list.mock.mockImplementation(() => testData.users.list);
    southRepository.findAllSouth.mock.mockImplementation(() => testData.south.listed);
    southRepository.findSouthById.mock.mockImplementation((id: string) => testData.south.list.find(element => element.id === id) ?? null);
    southRepository.findAllSouthFull.mock.mockImplementation(() => testData.south.list);
    northRepository.findAllNorth.mock.mockImplementation(() => testData.north.list);
    northRepository.findAllNorthFull.mock.mockImplementation(() => testData.north.list);
    northRepository.findNorthById.mock.mockImplementation((id: string) => testData.north.list.find(element => element.id === id) ?? null);
    historyQueryRepository.findAllHistoriesFull.mock.mockImplementation(() => testData.historyQueries.list);
    transformerRepository.list.mock.mockImplementation(() => testData.transformers.list);
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    // The real encryption service (its filterSecrets needs no init) and JoiValidator, so that the secrets are stripped
    // and the settings validated for real, as the export and import endpoints do
    const builderService = new ConfigTransferBuilderService(
      engineRepository,
      scanModeRepository,
      certificateRepository,
      userRepository,
      southRepository,
      northRepository,
      historyQueryRepository,
      transformerRepository,
      createMock<ConfigurationWorkflowRepository>({ findAll: () => [] }),
      false,
      false
    );
    const transferService = new ConfigTransferService(builderService, engineRepository, oIAnalyticsRegistrationService as never);

    exportedFile = { ...transferService.exportConfiguration(), oibusVersion: CURRENT_VERSION };
    service = new ConfigImportService(new JoiValidator());
  });

  const cloneFile = (): ConfigExportDTO => structuredClone(exportedFile);

  const findSouth = (config: OIBusConfigurationDTO, type: string): OIAnalyticsSouthCommandDTO => {
    const south = config.southConnectors.find(candidate => candidate.type === type);
    assert.ok(south, `expected fixture to contain a ${type} south connector`);
    return south;
  };

  /**
   * Trims a cloned file down to just one south connector (with its items dropped, since the fixture's
   * item settings are test-only placeholders that don't satisfy real item manifests) and no north
   * connectors/history queries, so a test can assert on upgrade/validation behavior for that one
   * connector without also having to make the rest of the (unrelated) fixture manifest-valid.
   */
  const isolateToSingleSouth = (file: ConfigExportDTO, south: OIAnalyticsSouthCommandDTO): void => {
    south.settings.items = [];
    file.config.southConnectors = [south];
    file.config.northConnectors = [];
    file.config.historyQueries = [];
  };

  /** Same idea as `isolateToSingleSouth`, keeping only one north connector. */
  const isolateToSingleNorth = (file: ConfigExportDTO, north: OIBusConfigurationDTO['northConnectors'][number]): void => {
    file.config.southConnectors = [];
    file.config.northConnectors = [north];
    file.config.historyQueries = [];
  };

  /** Same idea as `isolateToSingleSouth`, keeping only one history query (without its items). */
  const isolateToSingleHistoryQuery = (file: ConfigExportDTO, historyQuery: OIBusConfigurationDTO['historyQueries'][number]): void => {
    historyQuery.settings.items = [];
    file.config.southConnectors = [];
    file.config.northConnectors = [];
    file.config.historyQueries = [historyQuery];
  };

  /** An opcua-only file that passes every validation. */
  const validFile = (): ConfigExportDTO => {
    const file = cloneFile();
    isolateToSingleSouth(file, findSouth(file.config, 'opcua'));
    return file;
  };

  const localWorkflow = (): ConfigurationWorkflowCommandDTO => ({
    id: 'workflow1',
    name: 'workflow',
    description: null,
    discoveryScope: { rootNodeId: 'ns=1;s=Root' },
    identityKeyFields: ['nodeId'],
    fieldProcesses: [],
    addedFields: [],
    eligibilityFilter: [],
    itemFieldMapping: { name: '{{name}}' },
    pushToOIAnalytics: false,
    pushedFields: [],
    scanModeId: null,
    enabled: true
  });

  const rejection = async (file: unknown, currentVersion = CURRENT_VERSION): Promise<ConfigImportError> => {
    try {
      await service.validateAndUpgrade(file, currentVersion);
    } catch (error: unknown) {
      assert.ok(error instanceof ConfigImportError, `expected a ConfigImportError, got ${error}`);
      return error;
    }
    assert.fail('expected the import to be rejected');
  };

  describe('versions', () => {
    it('accepts a well-formed export of the current version, without upgrades nor mutating the file', async () => {
      const file = validFile();
      const original = structuredClone(file);

      const result = await service.validateAndUpgrade(file, CURRENT_VERSION);

      assert.strictEqual(result.fromVersion, CURRENT_VERSION);
      assert.strictEqual(result.toVersion, CURRENT_VERSION);
      assert.deepStrictEqual(result.appliedUpgrades, []);
      assert.deepStrictEqual(result.config, file.config);
      assert.deepStrictEqual(file, original);
    });

    it('accepts an export from a pre-release of the current version', async () => {
      const file = { ...validFile(), oibusVersion: '4.1.0-beta-6' };

      const result = await service.validateAndUpgrade(file, CURRENT_VERSION);

      assert.strictEqual(result.fromVersion, '4.1.0-beta-6');
    });

    it('rejects an export produced by a newer OIBus', async () => {
      const error = await rejection({ ...validFile(), oibusVersion: '4.1.1' });

      assert.match(error.message, /newer than this OIBus instance/);
      assert.deepStrictEqual(error.validationErrors, []);
    });

    it('rejects an export from a release when running one of its pre-releases', async () => {
      const error = await rejection({ ...validFile(), oibusVersion: '4.1.0' }, '4.1.0-beta-6');

      assert.match(error.message, /newer than this OIBus instance/);
    });

    it('rejects a configuration older than 3.9.0, including a 3.9.0 pre-release', async () => {
      for (const oibusVersion of ['3.8.8', '3.9.0-beta-6']) {
        const error = await rejection({ ...validFile(), oibusVersion });
        assert.match(error.message, /only supported from OIBus 3\.9\.0/);
      }
    });

    it('accepts a configuration from 3.9.0, applying the upgrades of every version since', async () => {
      const result = await service.validateAndUpgrade({ ...validFile(), oibusVersion: '3.9.0' }, CURRENT_VERSION);

      assert.strictEqual(result.fromVersion, '3.9.0');
      assert.deepStrictEqual(
        result.appliedUpgrades.map(upgrade => upgrade.version),
        ['3.9.2', '4.0.0']
      );
    });

    it('rejects a malformed file before anything else', async () => {
      assert.match((await rejection({ oibusVersion: CURRENT_VERSION })).message, /Malformed configuration export file/);
      assert.match((await rejection({ config: {} })).message, /Malformed configuration export file/);
      assert.match((await rejection('not an object')).message, /Malformed configuration export file/);
    });
  });

  describe('upgrade chain', () => {
    const upgrades: Array<ConfigUpgrade> = [];
    const register = (upgrade: ConfigUpgrade): void => {
      upgrades.push(upgrade);
      CONFIG_UPGRADES.push(upgrade);
    };

    afterEach(() => {
      for (const upgrade of upgrades.splice(0)) {
        CONFIG_UPGRADES.splice(CONFIG_UPGRADES.indexOf(upgrade), 1);
      }
    });

    it('applies, oldest first, every step newer than the export and not newer than this OIBus, and reports them', async () => {
      const calls: Array<string> = [];
      const step =
        (version: string) =>
        (config: JsonObject): JsonObject => {
          calls.push(version);
          forEachSouth(config, 'opcua', south => {
            (south.settings as JsonObject).description = `upgraded to ${version}`;
          });
          return config;
        };
      register({ version: '4.1.0', description: 'second', apply: step('4.1.0') });
      register({ version: '4.0.1', description: 'first', apply: step('4.0.1') });
      register({ version: '4.0.0', description: 'already in the export', apply: step('4.0.0') });
      register({ version: '4.1.1', description: 'newer than this OIBus', apply: step('4.1.1') });

      const result = await service.validateAndUpgrade({ ...validFile(), oibusVersion: '4.0.0' }, CURRENT_VERSION);

      assert.deepStrictEqual(calls, ['4.0.1', '4.1.0']);
      assert.deepStrictEqual(
        result.appliedUpgrades.map(upgrade => [upgrade.version, upgrade.description]),
        [
          ['4.0.1', 'first'],
          ['4.1.0', 'second']
        ]
      );
      assert.strictEqual(findSouth(result.config, 'opcua').settings.description, 'upgraded to 4.1.0');
    });

    it('validates the upgraded configuration, not the exported one', async () => {
      // The export lacks a field the current shape requires, and the step adds it back.
      const file = { ...validFile(), oibusVersion: '4.0.0' };
      delete (findSouth(file.config, 'opcua').settings as Partial<OIAnalyticsSouthCommandDTO['settings']>).configurationWorkflows;
      register({
        version: '4.1.0',
        description: 'add configuration workflows',
        apply: config => {
          forEachSouth(config, null, south => ((south.settings as JsonObject).configurationWorkflows ??= []));
          return config;
        }
      });

      const result = await service.validateAndUpgrade(file, CURRENT_VERSION);

      assert.deepStrictEqual(findSouth(result.config, 'opcua').settings.configurationWorkflows, []);
    });

    it('rejects the import when a step throws, naming the step', async () => {
      register({
        version: '4.1.0',
        description: 'broken step',
        apply: () => {
          throw new Error('boom');
        }
      });

      const error = await rejection({ ...validFile(), oibusVersion: '4.0.0' });

      assert.match(error.message, /Could not upgrade the configuration to OIBus 4\.1\.0 \(broken step\): boom/);
    });
  });

  describe('structural validation', () => {
    it('rejects an entity missing a required field, attributing every error to its entity', async () => {
      const file = validFile();
      const opcua = findSouth(file.config, 'opcua');
      delete (opcua.settings as Partial<OIAnalyticsSouthCommandDTO['settings']>).groups;
      delete (opcua.settings as Partial<OIAnalyticsSouthCommandDTO['settings']>).configurationWorkflows;
      delete (file.config.scanModes[1].settings as { name?: string }).name;

      const error = await rejection(file);

      assert.match(error.message, /failed validation/);
      const southErrors = error.validationErrors.filter(entry => entry.scope === 'south:opcua');
      assert.deepStrictEqual(
        southErrors.map(entry => [entry.entityId, entry.entityName]),
        [
          [opcua.oIBusInternalId, opcua.settings.name],
          [opcua.oIBusInternalId, opcua.settings.name]
        ]
      );
      assert.ok(southErrors.some(entry => /groups/.test(entry.message)));
      assert.ok(southErrors.some(entry => /configurationWorkflows/.test(entry.message)));
      assert.ok(
        error.validationErrors.some(entry => entry.scope === 'scanMode' && entry.entityId === file.config.scanModes[1].oIBusInternalId)
      );
    });

    it('reports a missing section at configuration level', async () => {
      const file = validFile();
      delete (file.config as Partial<OIBusConfigurationDTO>).historyQueries;

      const error = await rejection(file);

      assert.deepStrictEqual(
        error.validationErrors.map(entry => entry.scope),
        ['config']
      );
      assert.match(error.validationErrors[0].message, /historyQueries/);
    });

    it('rejects the entities whose id is not one OIBus could have generated', async () => {
      const file = cloneFile();
      file.config.southConnectors[0].oIBusInternalId = 'south/../../id';
      file.config.northConnectors[0].oIBusInternalId = '../id';
      file.config.historyQueries[0].oIBusInternalId = 'a'.repeat(65);

      const error = await rejection(file);

      assert.deepStrictEqual(
        error.validationErrors.map(({ scope, message }) => [scope.split(':')[0], message.replace(/^"[^"]+" /, '')]),
        [
          ['south', 'with value "south/../../id" fails to match the identifier pattern'],
          ['north', 'with value "../id" fails to match the identifier pattern'],
          ['historyQuery', 'length must be less than or equal to 64 characters long']
        ]
      );
    });

    it('accepts any id set through the API for the elements of an entity', async () => {
      const file = cloneFile();
      file.config.southConnectors[1].settings.items[0].id = 'item id: 1';
      file.config.northConnectors[0].settings.transformers[0].id = 'transformer/1';

      // only the settings of the items, checked after the ids, are refused
      const { validationErrors } = await rejection(file);
      assert.deepStrictEqual(
        validationErrors.filter(({ scope, message }) => !scope.endsWith(':item') || message.includes('"id"')),
        []
      );
    });

    it('accepts keys it does not know, such as metadata added by OIAnalytics', async () => {
      const file = validFile() as ConfigExportDTO & { source: string };
      file.source = 'oianalytics';
      (findSouth(file.config, 'opcua') as unknown as JsonObject).oIAnalyticsId = 'abc';

      await service.validateAndUpgrade(file, CURRENT_VERSION);
    });

    it('accepts local and remote configuration workflows', async () => {
      const file = validFile();
      findSouth(file.config, 'opcua').settings.configurationWorkflows = [
        localWorkflow(),
        { ...localWorkflow(), id: 'workflow2', name: 'remote', itemFieldMapping: null, pushToOIAnalytics: true, identityKeyFields: [] }
      ];

      await service.validateAndUpgrade(file, CURRENT_VERSION);
    });

    it('rejects a configuration workflow that is neither local nor remote, or local without identity key fields', async () => {
      const file = validFile();
      findSouth(file.config, 'opcua').settings.configurationWorkflows = [
        { ...localWorkflow(), pushToOIAnalytics: true },
        { ...localWorkflow(), itemFieldMapping: null },
        { ...localWorkflow(), identityKeyFields: [] }
      ];

      const error = await rejection(file);

      assert.deepStrictEqual(
        error.validationErrors.map(entry => entry.message),
        [
          'A configuration workflow cannot both create/update items and push to OIAnalytics',
          'A configuration workflow must either create/update items or push to OIAnalytics',
          'A configuration workflow creating/updating items requires at least one identity key field'
        ]
      );
    });
  });

  describe('certificate validation', () => {
    it('rejects certificate purposes contradicting the kind of the certificate', async () => {
      const file = validFile();
      const certificate = file.config.certificates[0];
      Object.assign(certificate.settings, { kind: 'trusted', purposes: ['client-authentication'] });

      const purposeError = await rejection(file);

      assert.ok(
        purposeError.validationErrors.some(entry => entry.scope.startsWith('certificate') && /purposes/.test(entry.message)),
        JSON.stringify(purposeError.validationErrors)
      );
    });
  });

  describe('settings validation', () => {
    it('accepts the MQTT and OPC UA connectors selecting no client certificate, as the upgrade of an older export leaves them', async () => {
      const file = { ...validFile(), oibusVersion: '4.0.0-beta-0' };
      const opcua = findSouth(file.config, 'opcua');
      Object.assign(opcua.settings.settings, { securityMode: 'sign', securityPolicy: 'basic256-sha256' });
      delete (opcua.settings.settings as { certificateId?: string }).certificateId;
      const mqtt: OIAnalyticsSouthCommandDTO = structuredClone(opcua);
      mqtt.oIBusInternalId = 'mqttSouth';
      mqtt.type = 'mqtt';
      mqtt.settings.name = 'mqtt';
      mqtt.settings.settings = {
        url: 'mqtts://localhost:8883',
        qos: '1',
        persistent: true,
        authentication: { type: 'cert', certFilePath: 'client.pem', keyFilePath: 'client.key' },
        connectTimeout: 1000,
        reconnectPeriod: 1000,
        certificateValidation: 'standard',
        trustedCertificateId: null,
        maxNumberOfMessages: 1,
        flushMessageTimeout: 1000
      } as unknown as OIAnalyticsSouthCommandDTO['settings']['settings'];
      file.config.southConnectors.push(mqtt);

      const result = await service.validateAndUpgrade(file, CURRENT_VERSION);

      assert.deepStrictEqual((findSouth(result.config, 'mqtt').settings.settings as SouthMQTTSettings).authentication, {
        type: 'cert',
        certificateId: null
      });
      assert.strictEqual((findSouth(result.config, 'opcua').settings.settings as { certificateId?: string | null }).certificateId, null);
    });

    it('rejects settings that do not match their manifest', async () => {
      const file = validFile();
      const opcua = findSouth(file.config, 'opcua');
      delete (opcua.settings.settings as { url?: string }).url;

      const error = await rejection(file);

      assert.ok(
        error.validationErrors.some(entry => entry.scope === 'south:opcua' && entry.entityId === opcua.oIBusInternalId),
        `expected a validation error for south:opcua, got ${JSON.stringify(error.validationErrors)}`
      );
    });

    it('collects every failure rather than stopping at the first', async () => {
      const file = cloneFile();
      const opcua = findSouth(file.config, 'opcua');
      const folderScanner = findSouth(file.config, 'folder-scanner');
      opcua.settings.items = [];
      folderScanner.settings.items = [];
      file.config.southConnectors = [opcua, folderScanner];
      file.config.northConnectors = [];
      file.config.historyQueries = [];
      delete (opcua.settings.settings as { url?: string }).url;
      delete (folderScanner.settings.settings as { inputFolder?: string }).inputFolder;

      const error = await rejection(file);

      assert.deepStrictEqual(error.validationErrors.map(entry => entry.scope).sort(), ['south:folder-scanner', 'south:opcua']);
    });

    it('rejects a custom transformer accepting contents larger than half the imported custom transformer memory', async () => {
      const file = validFile();
      file.config.engine.settings.transformation!.customTransformerMemory = 128;
      const custom = file.config.transformers.find(transformer => transformer.type === 'custom')!;
      (custom.settings as { maxInputSize?: number }).maxInputSize = 65;

      const error = await rejection(file);

      assert.deepStrictEqual(error.validationErrors, [
        {
          scope: 'transformer:custom',
          entityId: custom.oIBusInternalId,
          entityName: (custom.settings as { name?: string }).name,
          message: 'The maximum input size (65 MiB) can not exceed half the custom transformer memory: 64 MiB for 128 MiB'
        }
      ]);
    });

    it('rejects a configuration without transformation settings, maximum input size or limits of the queue of a north', async () => {
      const file = cloneFile();
      const { transformation: _transformation, ...engineSettings } = file.config.engine.settings;
      file.config.engine.settings = engineSettings as typeof file.config.engine.settings;
      const custom = file.config.transformers.find(transformer => transformer.type === 'custom')!;
      delete (custom.settings as { maxInputSize?: number }).maxInputSize;
      const north = file.config.northConnectors[0];
      const { maxQueuedContents: _maxQueuedContents, ...throttling } = north.settings.caching.throttling;
      north.settings.caching.throttling = throttling as typeof north.settings.caching.throttling;

      const messages = (await rejection(file)).validationErrors.map(entry => entry.message).join('\n');

      assert.match(messages, /"engine.settings.transformation" is required/);
      assert.match(messages, /maxInputSize" is required/);
      assert.match(messages, /maxQueuedContents" is required/);
    });

    it('reports an unknown south connector type', async () => {
      const file = validFile();
      file.config.southConnectors[0].type = 'not-a-real-south-type';

      const error = await rejection(file);

      assert.ok(
        error.validationErrors.some(
          entry => entry.scope === 'south:not-a-real-south-type' && /Unknown south connector type/.test(entry.message)
        ),
        JSON.stringify(error.validationErrors)
      );
    });

    it('rejects limits of the queue of a north connector out of their bounds', async () => {
      const file = cloneFile();
      const north = file.config.northConnectors[0];
      north.settings.caching.throttling = {
        ...north.settings.caching.throttling,
        maxQueuedContents: 100_001,
        maxQueuedContentSize: 16_385
      };

      const error = await rejection(file);

      const northErrors = error.validationErrors.filter(entry => entry.entityId === north.oIBusInternalId);
      assert.ok(
        northErrors.some(entry => /maxQueuedContents/.test(entry.message)),
        JSON.stringify(error.validationErrors)
      );
      assert.ok(northErrors.some(entry => /maxQueuedContentSize/.test(entry.message)));
    });

    it('reports an unknown north connector type', async () => {
      const file = cloneFile();
      const north = file.config.northConnectors[0];
      north.type = 'not-a-real-north-type';
      isolateToSingleNorth(file, north);

      const error = await rejection(file);

      assert.ok(
        error.validationErrors.some(
          entry => entry.scope === 'north:not-a-real-north-type' && /Unknown north connector type/.test(entry.message)
        ),
        JSON.stringify(error.validationErrors)
      );
    });

    it('reports unknown south and north connector types on a history query', async () => {
      const file = cloneFile();
      const historyQuery = file.config.historyQueries[0];
      historyQuery.settings.southType = 'not-a-real-south-type' as unknown as typeof historyQuery.settings.southType;
      historyQuery.settings.northType = 'not-a-real-north-type' as unknown as typeof historyQuery.settings.northType;
      isolateToSingleHistoryQuery(file, historyQuery);

      const error = await rejection(file);

      assert.deepStrictEqual(
        error.validationErrors.map(entry => entry.scope),
        ['historyQuerySouth:not-a-real-south-type', 'historyQueryNorth:not-a-real-north-type']
      );
    });
  });

  describe('preview', () => {
    it('returns the upgraded configuration and its applied upgrades without writing anything', async () => {
      const validateAndUpgrade = service.validateAndUpgrade.bind(service);
      mock.method(service, 'validateAndUpgrade', (rawInput: unknown) => validateAndUpgrade(rawInput, CURRENT_VERSION));
      const file = { ...validFile(), oibusVersion: '3.9.0' };

      const result = await service.previewConfiguration(file);

      assert.strictEqual(result.fromVersion, '3.9.0');
      assert.strictEqual(result.toVersion, CURRENT_VERSION);
      assert.deepStrictEqual(
        result.appliedUpgrades.map(upgrade => upgrade.version),
        ['3.9.2', '4.0.0']
      );
      assert.ok(result.appliedUpgrades.every(upgrade => Object.keys(upgrade).sort().join() === 'description,version'));
      assert.strictEqual(result.config.southConnectors.length, 1);
    });

    it('rejects a file the import would reject', async () => {
      await assert.rejects(() => service.previewConfiguration({ config: {} }), ConfigImportError);
    });
    it('rejects a configuration whose web server would no longer allow the address it is imported from', async () => {
      const validateAndUpgrade = service.validateAndUpgrade.bind(service);
      mock.method(service, 'validateAndUpgrade', (rawInput: unknown) => validateAndUpgrade(rawInput, CURRENT_VERSION));
      const file = { ...validFile(), oibusVersion: CURRENT_VERSION };
      file.config.engine.settings.webServer.allowedAddresses = [{ address: '192.168.1.0/24', description: 'Plant' }];

      const error = (await service.previewConfiguration(file, '10.0.0.5').catch(caught => caught)) as ConfigImportError;
      assert.ok(error instanceof ConfigImportError);
      assert.deepStrictEqual(error.validationErrors, [
        {
          scope: 'engine',
          message:
            'The address 10.0.0.5 you are connected from would no longer be allowed to reach the web server: add it to the ' +
            'allowed addresses of the web server of the configuration'
        }
      ]);
      await assert.rejects(service.importConfiguration(file, 'some-user-id', '10.0.0.5'), ConfigImportError);

      // an allowed or local address, or none (OIBus ignoring the allowed addresses), can import it
      await assert.doesNotReject(service.previewConfiguration(file, '::ffff:192.168.1.5'));
      await assert.doesNotReject(service.previewConfiguration(file, '127.0.0.1'));
      await assert.doesNotReject(service.previewConfiguration(file));
    });
  });

  it('throws when importConfiguration is invoked on a service constructed without the write-path repositories', async () => {
    // importConfiguration upgrades to this build's own version: pin it instead of depending on package.json
    const validateAndUpgrade = service.validateAndUpgrade.bind(service);
    mock.method(service, 'validateAndUpgrade', (rawInput: unknown) => validateAndUpgrade(rawInput, CURRENT_VERSION));
    await assert.rejects(
      () => service.importConfiguration({ ...validFile(), oibusVersion: '4.0.0' }, 'some-user-id'),
      /constructed without the repositories required to write an import/
    );
  });
});

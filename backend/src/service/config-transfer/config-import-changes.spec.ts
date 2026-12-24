import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { OIBusConfigurationDTO } from '../../../shared/model/oia/config-transfer.model';
import type { OIBusConfigurationSection } from '../../../shared/model/oia/interactive-session.model';

import type { EngineSettings } from '../../model/engine.model';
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
import { compareConfigurations, compareEngineSettings, getImportConsequences } from './config-import-changes';
import { toImportedEngineSettings } from './config-import-engine-settings';
import ConfigTransferBuilderService from './config-transfer-builder.service';

describe('Config import changes', () => {
  let current: OIBusConfigurationDTO;
  let engine: EngineSettings;
  let imported: OIBusConfigurationDTO;

  beforeEach(() => {
    engine = structuredClone(testData.engine.settings);
    engine.webServer.https.enabled = false;
    engine.proxyServer = { ...engine.proxyServer, enabled: true, username: 'user', https: { enabled: false, certificateId: null } };
    engine.proxyServer.allowedDestinations = [{ host: 'oianalytics', port: 443, description: '' }];
    const builder = new ConfigTransferBuilderService(
      createMock<EngineRepository>({ get: () => engine }),
      createMock<ScanModeRepository>({ findAll: () => testData.scanMode.list }),
      createMock<CertificateRepository>({ list: () => testData.certificates.list }),
      createMock<UserRepository>({ list: () => testData.users.list }),
      createMock<SouthConnectorRepository>({ findAllSouthFull: () => testData.south.list }),
      createMock<NorthConnectorRepository>({ findAllNorthFull: () => testData.north.list }),
      createMock<HistoryQueryRepository>({ findAllHistoriesFull: () => testData.historyQueries.list }),
      createMock<TransformerRepository>({ list: () => testData.transformers.list }),
      createMock<ConfigurationWorkflowRepository>({ findAll: () => [] }),
      false,
      false
    );
    current = structuredClone({
      ...builder.buildFullConfiguration(testData.oIAnalytics.registration.completed),
      ...builder.buildHistoryQueriesConfiguration()
    });
    // As a file is read
    imported = JSON.parse(JSON.stringify(current));
  });

  const changesOf = (section: OIBusConfigurationSection) =>
    compareConfigurations(current, imported).find(changes => changes.section === section)!;

  const importedEngine = () => toImportedEngineSettings(imported.engine.settings, engine);
  const engineChanges = () => compareEngineSettings(engine, importedEngine().command);
  const consequences = () => getImportConsequences(engine, imported, importedEngine());

  it('should find no change in the current configuration', () => {
    for (const changes of compareConfigurations(current, imported)) {
      assert.deepStrictEqual(changes, { section: changes.section, added: [], changed: [], removed: [] });
    }
    assert.deepStrictEqual(engineChanges(), []);
  });

  it('should ignore the audit fields, and the settings which are not set either way', () => {
    const [scanMode] = imported.scanModes;
    scanMode.oIBusUpdatedAt = '2030-01-01T00:00:00.000Z';
    scanMode.oIBusUpdatedBy = 'someone else';
    scanMode.settings.description = '';
    current.scanModes[0].settings.description = null as never;
    (imported.southConnectors[0].settings.items[0] as unknown as Record<string, string>).oIBusUpdatedAt = '2030-01-01T00:00:00.000Z';

    assert.deepStrictEqual(changesOf('scanModes').changed, []);
    assert.deepStrictEqual(changesOf('southConnectors').changed, []);
  });

  it('should list the entities added, changed and removed, by their id', () => {
    const removed = current.northConnectors[0];
    imported.northConnectors.shift();
    imported.northConnectors.push({
      ...structuredClone(removed),
      oIBusInternalId: 'newNorth',
      settings: { ...removed.settings, name: 'New north' }
    });
    imported.northConnectors[0].settings.name = 'Renamed';

    assert.deepStrictEqual(changesOf('northConnectors'), {
      section: 'northConnectors',
      added: [{ id: 'newNorth', name: 'New north', type: removed.type, items: null }],
      changed: [{ id: imported.northConnectors[0].oIBusInternalId, name: 'Renamed', type: imported.northConnectors[0].type, items: null }],
      removed: [{ id: removed.oIBusInternalId, name: removed.settings.name, type: removed.type, items: null }]
    });
  });

  it('should count the items added, changed and removed of a changed connector or history query', () => {
    const south = imported.southConnectors.find(({ settings }) => settings.items.length > 1)!;
    const [first, second] = south.settings.items;
    south.settings.items = [
      { ...second, name: 'changed item' },
      { ...first, id: 'new1' },
      { ...first, id: 'new2' }
    ] as typeof south.settings.items;
    const itemsBefore = current.southConnectors.find(({ oIBusInternalId }) => oIBusInternalId === south.oIBusInternalId)!.settings.items;
    const historyQuery = imported.historyQueries[0];
    historyQuery.settings.items = [];
    const historyItems = current.historyQueries[0].settings.items.length;

    assert.deepStrictEqual(changesOf('southConnectors').changed, [
      {
        id: south.oIBusInternalId,
        name: south.settings.name,
        type: south.type,
        items: { added: 2, changed: 1, removed: itemsBefore.length - 1 }
      }
    ]);
    assert.deepStrictEqual(changesOf('historyQueries').changed, [
      {
        id: historyQuery.oIBusInternalId,
        name: historyQuery.settings.name,
        type: null,
        items: { added: 0, changed: 0, removed: historyItems }
      }
    ]);
  });

  it('should compare the custom transformers only', () => {
    imported.transformers = imported.transformers.filter(({ type }) => type === 'custom');
    assert.deepStrictEqual(changesOf('transformers').removed, []);

    imported.transformers = [];
    const customTransformers = current.transformers.filter(({ type }) => type === 'custom');
    assert.ok(customTransformers.length > 0);
    assert.deepStrictEqual(
      changesOf('transformers').removed.map(({ id }) => id),
      customTransformers.map(({ oIBusInternalId }) => oIBusInternalId)
    );
  });

  it('should compare the certificates without what is read from them', () => {
    (imported.certificates[0].settings as unknown as Record<string, unknown>).fingerprint = 'read otherwise by another version';
    assert.deepStrictEqual(changesOf('certificates').changed, []);

    imported.certificates[0].settings.status = 'revoked';
    assert.deepStrictEqual(
      changesOf('certificates').changed.map(({ id }) => id),
      [imported.certificates[0].oIBusInternalId]
    );
  });

  it('should list the groups of engine settings changed', () => {
    imported.engine.settings.webServer.port = 1234;
    imported.engine.settings.logger.console.level = 'trace';

    assert.deepStrictEqual(engineChanges(), ['webServer', 'logger']);
  });

  it('should not list the engine settings a file of a previous version does not have, as the import keeps them', () => {
    engine.webServer.strictTransportSecurity = true;
    engine.proxyServer.enabled = false;
    engine.proxyServer.allowedDestinations = [];
    const { webServer, proxyServer } = imported.engine.settings;
    delete webServer.https;
    delete webServer.strictTransportSecurity;
    delete webServer.allowedAddresses;
    delete webServer.contentEndpoint;
    proxyServer.enabled = false;
    delete proxyServer.https;
    delete proxyServer.allowedAddresses;
    delete proxyServer.allowedDestinations;

    assert.deepStrictEqual(engineChanges(), []);
  });

  it('should not list what the import sets whatever the file says', () => {
    const [south] = imported.southConnectors;
    const [north] = imported.northConnectors;
    const [historyQuery] = imported.historyQueries;
    south.settings.enabled = !south.settings.enabled;
    north.settings.enabled = !north.settings.enabled;
    (historyQuery.settings as unknown as { status: string }).status = 'FINISHED';
    const workflow = { id: 'workflow1', name: 'workflow', enabled: true };
    current.southConnectors[0].settings.configurationWorkflows = [workflow as never];
    south.settings.configurationWorkflows = [{ ...workflow, enabled: false } as never];

    for (const section of ['southConnectors', 'northConnectors', 'historyQueries'] as const) {
      assert.deepStrictEqual(changesOf(section).changed, []);
    }
  });

  it('should not list the reserved scan mode as removed, as the import keeps it', () => {
    const [scanMode] = current.scanModes;
    current.scanModes = [{ ...scanMode, oIBusInternalId: 'subscription' }, scanMode];
    imported.scanModes = [];

    assert.deepStrictEqual(
      changesOf('scanModes').removed.map(({ id }) => id),
      [scanMode.oIBusInternalId]
    );
  });

  it('should tell what the import does besides writing the file', () => {
    const [certificate] = imported.certificates;
    imported.certificates = [
      { ...certificate, settings: { ...certificate.settings, kind: 'key-pair', status: 'active' } },
      { ...certificate, settings: { ...certificate.settings, kind: 'key-pair', status: 'revoked' } },
      { ...certificate, settings: { ...certificate.settings, kind: 'trusted', status: 'active' } },
      { ...certificate, settings: { ...certificate.settings, kind: undefined as never, status: 'active' } }
    ];
    imported.southConnectors[0].settings.configurationWorkflows = [{} as never, {} as never];
    engine.webServer.https.enabled = true;

    assert.deepStrictEqual(consequences(), {
      disabledConnectors: imported.southConnectors.length + imported.northConnectors.length,
      disabledWorkflows: 2,
      resetHistoryQueries: imported.historyQueries.length,
      certificatesWithoutPrivateKey: 2,
      ignoredUsers: imported.users.length,
      webServerHttpsDisabled: true,
      proxyServerDisabled: false,
      proxyServerHttpsDisabled: false,
      passwordsToEnter: []
    });
  });

  it('should tell that the proxy server is imported disabled', () => {
    const { proxyServer } = imported.engine.settings;
    proxyServer.username = null;
    assert.strictEqual(consequences().proxyServerDisabled, true);
    assert.deepStrictEqual(engineChanges(), ['proxyServer']);

    proxyServer.username = 'user';
    proxyServer.allowedDestinations = [];
    assert.strictEqual(consequences().proxyServerDisabled, true);

    // disabled by the file itself
    proxyServer.enabled = false;
    assert.strictEqual(consequences().proxyServerDisabled, false);
  });

  it('should tell that the proxy server is imported without HTTPS', () => {
    const { proxyServer } = imported.engine.settings;
    proxyServer.https = { enabled: true, certificateId: 'certificate' };
    assert.strictEqual(consequences().proxyServerHttpsDisabled, true);

    proxyServer.https = { enabled: false, certificateId: null };
    engine.proxyServer.https.enabled = true;
    assert.strictEqual(consequences().proxyServerHttpsDisabled, true);

    engine.proxyServer.enabled = false;
    assert.strictEqual(consequences().proxyServerHttpsDisabled, false);

    engine.proxyServer.enabled = true;
    proxyServer.enabled = false;
    assert.strictEqual(consequences().proxyServerHttpsDisabled, false);
  });

  it('should list the passwords the import clears', () => {
    const { logger, proxyServer } = imported.engine.settings;
    logger.loki = { ...logger.loki, level: 'info', address: 'https://other-loki', username: 'loki' };
    proxyServer.username = 'other user';
    proxyServer.forward = { enabled: true, url: 'http://other-proxy', username: 'forward', password: null };
    assert.deepStrictEqual(consequences().passwordsToEnter, ['loki', 'proxy-server', 'forward-proxy']);

    // not needed
    logger.loki.level = 'silent';
    proxyServer.username = null;
    proxyServer.forward.username = null;
    assert.deepStrictEqual(consequences().passwordsToEnter, []);
  });
});

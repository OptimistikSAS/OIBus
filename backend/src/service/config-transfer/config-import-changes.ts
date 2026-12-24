import { isDeepStrictEqual } from 'node:util';

import type { CustomTransformerCommandDTO } from '../../../shared/model/api/transformer.model';
import type { OIBusConfigurationDTO } from '../../../shared/model/oia/config-transfer.model';
import type {
  OIBusConfigurationEntityChange,
  OIBusConfigurationImportConsequences,
  OIBusConfigurationSectionChanges,
  OIBusEngineSettingsSection
} from '../../../shared/model/oia/interactive-session.model';
import { OIBUS_ENGINE_SETTINGS_SECTIONS } from '../../../shared/model/oia/interactive-session.model';

import type { EngineSettings, EngineSettingsCommand } from '../../model/engine.model';
import type { ImportedEngineSettings } from './config-import-engine-settings';
import { RESERVED_SCAN_MODE_ID } from './config-schema';

type JsonRecord = Record<string, unknown>;

/** What is compared of an entity, `items` being compared one by one */
interface ComparedEntity {
  id: string;
  name: string;
  type: string | null;
  settings: unknown;
  items: Array<{ id?: string | null }> | null;
}

/** Who created and last updated an entity or an item, and when: an import writes its own */
const AUDIT_FIELDS: ReadonlyArray<string> = ['oIBusCreatedBy', 'oIBusUpdatedBy', 'oIBusCreatedAt', 'oIBusUpdatedAt'];

/** The value without its audit fields nor its unset ones: a setting which is missing, null or empty is not set either way */
const comparable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(comparable);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as JsonRecord)
      .filter(([key, element]) => !AUDIT_FIELDS.includes(key) && element !== null && element !== undefined && element !== '')
      .map(([key, element]) => [key, comparable(element)])
  );
};

const isSame = (a: unknown, b: unknown): boolean => isDeepStrictEqual(comparable(a), comparable(b));

const byId = <T extends { id?: string | null }>(elements: Array<T>): Map<string | null | undefined, T> =>
  new Map(elements.map(element => [element.id, element]));

const compareItems = (current: Array<{ id?: string | null }>, imported: Array<{ id?: string | null }>) => {
  const currentItems = byId(current);
  const importedItems = byId(imported);
  return {
    added: imported.filter(item => !currentItems.has(item.id)).length,
    changed: imported.filter(item => currentItems.has(item.id) && !isSame(currentItems.get(item.id), item)).length,
    removed: current.filter(item => !importedItems.has(item.id)).length
  };
};

const toEntityChange = ({ id, name, type }: ComparedEntity): OIBusConfigurationEntityChange => ({ id, name, type, items: null });

/** The entities compared by id: an import keeps the ids of the file, and deletes every entity the file does not have */
const compareSection = (
  section: OIBusConfigurationSectionChanges['section'],
  current: Array<ComparedEntity>,
  imported: Array<ComparedEntity>
): OIBusConfigurationSectionChanges => {
  const currentEntities = byId(current);
  const importedEntities = byId(imported);
  const changed: Array<OIBusConfigurationEntityChange> = [];
  for (const entity of imported) {
    const local = currentEntities.get(entity.id);
    if (!local) continue;
    const items = local.items && entity.items ? compareItems(local.items, entity.items) : null;
    const itemsChanged = !!items && items.added + items.changed + items.removed > 0;
    if (itemsChanged || entity.name !== local.name || entity.type !== local.type || !isSame(local.settings, entity.settings)) {
      changed.push({ ...toEntityChange(entity), items: itemsChanged ? items : null });
    }
  }
  return {
    section,
    added: imported.filter(entity => !currentEntities.has(entity.id)).map(toEntityChange),
    changed,
    // the reserved scan mode is never deleted
    removed: current
      .filter(({ id }) => !importedEntities.has(id) && !(section === 'scanModes' && id === RESERVED_SCAN_MODE_ID))
      .map(toEntityChange)
  };
};

/**
 * The entities to compare. Whether a connector or a workflow is enabled and the status of a history query are left out:
 * whatever the file says, they are imported disabled and not started (see `getImportConsequences`).
 */
const toComparedSections = (
  config: OIBusConfigurationDTO
): Array<{ section: OIBusConfigurationSectionChanges['section']; entities: Array<ComparedEntity> }> => [
  {
    section: 'southConnectors',
    entities: config.southConnectors.map(
      ({ oIBusInternalId, type, settings: { items, enabled: _enabled, configurationWorkflows, ...settings } }) => ({
        id: oIBusInternalId,
        name: settings.name,
        type,
        settings: {
          ...settings,
          configurationWorkflows: configurationWorkflows.map(({ enabled: _workflowEnabled, ...workflow }) => workflow)
        },
        items
      })
    )
  },
  {
    section: 'northConnectors',
    entities: config.northConnectors.map(({ oIBusInternalId, type, settings: { enabled: _enabled, ...settings } }) => ({
      id: oIBusInternalId,
      name: settings.name,
      type,
      settings,
      items: null
    }))
  },
  {
    section: 'historyQueries',
    entities: config.historyQueries.map(({ oIBusInternalId, settings: { items, ...settings } }) => ({
      id: oIBusInternalId,
      name: settings.name,
      type: null,
      // exported, although its type does not declare it
      settings: { ...settings, status: null },
      items
    }))
  },
  {
    // the standard transformers are the ones of OIBus: they are not imported
    section: 'transformers',
    entities: config.transformers
      .filter(({ type }) => type === 'custom')
      .map(({ oIBusInternalId, settings, manifest }) => ({
        id: oIBusInternalId,
        name: (settings as CustomTransformerCommandDTO).name,
        type: null,
        settings: { settings, manifest },
        items: null
      }))
  },
  {
    section: 'scanModes',
    entities: config.scanModes.map(({ oIBusInternalId, settings }) => ({
      id: oIBusInternalId,
      name: settings.name,
      type: null,
      settings,
      items: null
    }))
  },
  {
    // the other fields are read from the certificate, and depend on the version which exported it
    section: 'certificates',
    entities: config.certificates.map(({ oIBusInternalId, settings }) => ({
      id: oIBusInternalId,
      name: settings.name,
      type: null,
      settings: {
        description: settings.description,
        publicKey: settings.publicKey,
        certificate: settings.certificate,
        certificateChain: settings.certificateChain,
        purposes: settings.purposes,
        revoked: settings.status === 'revoked',
        revocationReason: settings.revocationReason
      },
      items: null
    }))
  }
];

/**
 * What importing a configuration would add, change and remove, both configurations being in the current shape and without
 * their secrets
 */
export const compareConfigurations = (
  current: OIBusConfigurationDTO,
  imported: OIBusConfigurationDTO
): Array<OIBusConfigurationSectionChanges> => {
  const importedSections = toComparedSections(imported);
  return toComparedSections(current).map(({ section, entities }, index) =>
    compareSection(section, entities, importedSections[index].entities)
  );
};

/** The engine settings by group, without their passwords: the ones an import clears are among its consequences */
const toComparedEngineSettings = ({
  general,
  webServer,
  transformation,
  proxyServer,
  logger,
  auditRetentionDuration,
  metricsRetentionDuration
}: EngineSettings | EngineSettingsCommand): Record<OIBusEngineSettingsSection, unknown> => ({
  general,
  webServer,
  transformation,
  proxyServer: { ...proxyServer, password: null, forward: { ...proxyServer.forward, password: null } },
  logger: { ...logger, loki: { ...logger.loki, password: null }, auditRetentionDuration, metricsRetentionDuration }
});

/** The groups of engine settings an import would change, from the settings it would write (see `toImportedEngineSettings`) */
export const compareEngineSettings = (current: EngineSettings, imported: EngineSettingsCommand): Array<OIBusEngineSettingsSection> => {
  const currentSections = toComparedEngineSettings(current);
  const importedSections = toComparedEngineSettings(imported);
  return OIBUS_ENGINE_SETTINGS_SECTIONS.filter(section => !isSame(currentSections[section], importedSections[section]));
};

/**
 * What an import requested by OIAnalytics does besides writing the configuration of the file (see
 * `ConfigImportService.importConfigurationFromOIAnalytics`), as its secrets and private keys are never exported
 */
export const getImportConsequences = (
  currentEngine: EngineSettings,
  imported: OIBusConfigurationDTO,
  importedEngine: ImportedEngineSettings
): OIBusConfigurationImportConsequences => ({
  disabledConnectors: imported.southConnectors.length + imported.northConnectors.length,
  disabledWorkflows: imported.southConnectors.reduce((count, south) => count + south.settings.configurationWorkflows.length, 0),
  resetHistoryQueries: imported.historyQueries.length,
  certificatesWithoutPrivateKey: imported.certificates.filter(
    ({ settings }) => (settings.kind ?? 'key-pair') === 'key-pair' && settings.status !== 'revoked'
  ).length,
  ignoredUsers: imported.users.length,
  webServerHttpsDisabled: currentEngine.webServer.https.enabled,
  proxyServerDisabled: importedEngine.proxyServerDisabled,
  proxyServerHttpsDisabled: importedEngine.proxyServerHttpsDisabled,
  passwordsToEnter: importedEngine.passwordsToEnter
});

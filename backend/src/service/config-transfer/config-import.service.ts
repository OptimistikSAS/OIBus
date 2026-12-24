import crypto from 'node:crypto';

import argon2 from 'argon2';
import type { Database } from 'better-sqlite3';
import type Joi from 'joi';

import type { TransformerSourceCommandDTO } from '../../../shared/model/api/transformer.model';
import type { OIBusObjectAttribute } from '../../../shared/model/connector/form.model';
import type { NorthSettings } from '../../../shared/model/connector/north-settings.model';
import type { SouthItemSettings, SouthSettings } from '../../../shared/model/connector/south-settings.model';
import { EVERY_DESTINATION, maxCustomTransformerInputSize, usesTls } from '../../../shared/model/domain/engine.model';
import type {
  ConfigExportDTO,
  ConfigImportEntityValidationError,
  ConfigImportPreviewDTO,
  ConfigImportResponseDTO,
  OIBusConfigurationDTO
} from '../../../shared/model/oia/config-transfer.model';
import type { OIAnalyticsNorthCommandDTO, OIAnalyticsSouthCommandDTO } from '../../../shared/model/oia/oianalytics-configuration.model';

import { version as currentOIBusVersion } from '../../../package.json';
import type { EngineLoggerCommand } from '../../model/engine.model';
import type { HistoryQueryEntity, HistoryQueryItemEntity } from '../../model/histor-query.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type { ScanMode } from '../../model/scan-mode.model';
import type { SouthConnectorEntity, SouthConnectorItemEntity, SouthItemGroupEntityLight } from '../../model/south-connector.model';
import type {
  CustomTransformer,
  HistoryTransformerWithOptions,
  NorthTransformerWithOptions,
  SourceOriginSouth,
  TransformerSource
} from '../../model/transformer.model';
import type { User, UserCommand } from '../../model/user.model';
import type CertificateRepository from '../../repository/config/certificate.repository';
import type ConfigurationWorkflowRepository from '../../repository/config/configuration-workflow.repository';
import type EngineRepository from '../../repository/config/engine.repository';
import type HistoryQueryRepository from '../../repository/config/history-query.repository';
import type NorthConnectorRepository from '../../repository/config/north-connector.repository';
import type ScanModeRepository from '../../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../../repository/config/south-connector.repository';
import type TransformerRepository from '../../repository/config/transformer.repository';
import type UserRepository from '../../repository/config/user.repository';
import type JoiValidator from '../../web-server/controllers/validators/joi.validator';
import { toEngineSettingsCommand } from '../engine-command.utils';
import { northManifestList } from '../north-manifests';
import { southManifestList } from '../south-manifests';
import { encryptTransformerOptions } from '../transformer-options.utils';
import { AddressAllowList } from '../utils';
import { CONFIG_SCHEMA, EXPORT_FILE_SCHEMA, RESERVED_SCAN_MODE_ID } from './config-schema';
import type { ConfigUpgrade, JsonObject } from './config-upgrades/config-upgrade';
import { getUpgradesBetween } from './config-upgrades/registry';
import { compareVersions } from './config-upgrades/version-compare';

/**
 * Raised at any rejection point of the import pipeline (malformed file, export from a newer OIBus,
 * failing upgrade step, validation failures). `validationErrors` is only populated for the
 * validation-failure case — every other rejection is a single top-level `message`. Nothing has been
 * written when it is raised.
 */
export class ConfigImportError extends Error {
  readonly validationErrors: Array<ConfigImportEntityValidationError>;

  constructor(message: string, validationErrors: Array<ConfigImportEntityValidationError> = []) {
    super(message);
    this.validationErrors = validationErrors;
    this.name = 'ConfigImportError';
  }
}

/** The error of an import with every validation error, for a caller showing a single message (OIAnalytics) */
export const describeConfigImportError = (error: ConfigImportError): string =>
  [
    error.message,
    ...error.validationErrors.map(({ scope, entityName, message }) => `- ${scope}${entityName ? ` "${entityName}"` : ''}: ${message}`)
  ].join('\n');

/**
 * The oldest configuration an import accepts. Config export shipped in 4.0.0, but OIAnalytics can
 * produce a file from the configuration messages any OIBus sent it, down to 3.9.0 (pre-releases of
 * 3.9.0 excluded).
 */
export const MINIMUM_SUPPORTED_VERSION = '3.9.0';

export interface UpgradedConfiguration {
  fromVersion: string;
  toVersion: string;
  appliedUpgrades: Array<ConfigUpgrade>;
  config: OIBusConfigurationDTO;
}

type ImportedUser = OIBusConfigurationDTO['users'][number];

/** The local account running an import, kept as it is, and the imported users that do not describe it. */
interface UsersToImport {
  keptUserId: string;
  usersToImport: Array<ImportedUser>;
}

/**
 * The users an import writes: the local users an imported user matches, updated in place, and the imported users
 * matching no local user, created. `localUserIds` gives the local id of each imported user kept under another id.
 */
interface MatchedUsers {
  usersToUpdate: Array<{ local: User; user: ImportedUser }>;
  usersToCreate: Array<ImportedUser>;
  localUserIds: Map<string, string>;
}

const toUserCommand = (user: ImportedUser): UserCommand => ({
  login: user.settings.login,
  firstName: user.settings.firstName,
  lastName: user.settings.lastName,
  email: user.settings.email,
  language: user.settings.language,
  timezone: user.settings.timezone,
  theme: user.settings.theme
});

const settingsField = (entry: JsonObject, field: string): unknown => (entry.settings as JsonObject | undefined)?.[field];

/** How to attribute a structural validation error to an entry of each configuration section. */
const SECTION_SCOPES: Record<string, (entry: JsonObject) => { scope: string; entityName: unknown }> = {
  scanModes: entry => ({ scope: 'scanMode', entityName: settingsField(entry, 'name') }),
  certificates: entry => ({ scope: 'certificate', entityName: settingsField(entry, 'name') }),
  users: entry => ({ scope: 'user', entityName: settingsField(entry, 'login') }),
  transformers: entry => ({ scope: `transformer:${entry.type}`, entityName: settingsField(entry, 'name') }),
  southConnectors: entry => ({ scope: `south:${entry.type}`, entityName: settingsField(entry, 'name') }),
  northConnectors: entry => ({ scope: `north:${entry.type}`, entityName: settingsField(entry, 'name') }),
  historyQueries: entry => ({ scope: 'historyQuery', entityName: settingsField(entry, 'name') })
};

/**
 * Imports a configuration export file (produced by OIBus or by OIAnalytics, see `ConfigExportDTO`),
 * whatever OIBus version it comes from, as long as it is not newer than this one:
 *
 *  1. The file's top-level shape is checked, and it is rejected when its `oibusVersion` is newer than
 *     this instance.
 *  2. The config upgrade chain brings its configuration from `oibusVersion` to the current shape.
 *  3. The result is validated: structurally against `CONFIG_SCHEMA`, then every connector/item settings
 *     blob against its manifest.
 *  4. The local configuration is transactionally wiped and recreated from it.
 *
 * Nothing is written unless every step succeeds.
 */
export default class ConfigImportService {
  private validator: JoiValidator;
  private database?: Database;
  private scanModeRepository?: ScanModeRepository;
  private certificateRepository?: CertificateRepository;
  private transformerRepository?: TransformerRepository;
  private southConnectorRepository?: SouthConnectorRepository;
  private northConnectorRepository?: NorthConnectorRepository;
  private historyQueryRepository?: HistoryQueryRepository;
  private userRepository?: UserRepository;
  private configurationWorkflowRepository?: ConfigurationWorkflowRepository;
  private engineRepository?: EngineRepository;

  constructor(
    validator: JoiValidator,
    // The remaining constructor params are only used by `importConfiguration` (the transactional
    // wipe+recreate write path) — `validateAndUpgrade` alone needs none of them.
    database?: Database,
    scanModeRepository?: ScanModeRepository,
    certificateRepository?: CertificateRepository,
    transformerRepository?: TransformerRepository,
    southConnectorRepository?: SouthConnectorRepository,
    northConnectorRepository?: NorthConnectorRepository,
    historyQueryRepository?: HistoryQueryRepository,
    userRepository?: UserRepository,
    configurationWorkflowRepository?: ConfigurationWorkflowRepository,
    engineRepository?: EngineRepository
  ) {
    this.validator = validator;
    this.database = database;
    this.scanModeRepository = scanModeRepository;
    this.certificateRepository = certificateRepository;
    this.transformerRepository = transformerRepository;
    this.southConnectorRepository = southConnectorRepository;
    this.northConnectorRepository = northConnectorRepository;
    this.historyQueryRepository = historyQueryRepository;
    this.userRepository = userRepository;
    this.configurationWorkflowRepository = configurationWorkflowRepository;
    this.engineRepository = engineRepository;
  }

  /**
   * Runs steps 1–3 of the pipeline (see the class doc) and returns the upgraded, validated
   * configuration, without writing anything or mutating `rawInput`. `currentVersion` defaults to this
   * build's own version; it is only a parameter so tests can pin it independently of `package.json`.
   */
  async validateAndUpgrade(rawInput: unknown, currentVersion: string = currentOIBusVersion): Promise<UpgradedConfiguration> {
    const { error } = EXPORT_FILE_SCHEMA.validate(rawInput, { allowUnknown: true });
    if (error) {
      throw new ConfigImportError(`Malformed configuration export file: ${error.message}`);
    }
    const file = rawInput as ConfigExportDTO;

    // Upgrades only ever move a configuration forward: an export from a newer OIBus may carry shapes
    // this build has never heard of, so it is rejected rather than half-understood.
    if (compareVersions(file.oibusVersion, currentVersion) > 0) {
      throw new ConfigImportError(
        `Unsupported export: it was produced by OIBus ${file.oibusVersion}, which is newer than this OIBus instance (${currentVersion})`
      );
    }

    if (compareVersions(file.oibusVersion, MINIMUM_SUPPORTED_VERSION) < 0) {
      throw new ConfigImportError(
        `Unsupported export: it was produced by OIBus ${file.oibusVersion}, but configuration import is only supported from OIBus ${MINIMUM_SUPPORTED_VERSION}`
      );
    }

    const appliedUpgrades = getUpgradesBetween(file.oibusVersion, currentVersion);
    let config = structuredClone(file.config) as unknown as JsonObject;
    for (const upgrade of appliedUpgrades) {
      try {
        config = upgrade.apply(config);
      } catch (upgradeError: unknown) {
        throw new ConfigImportError(
          `Could not upgrade the configuration to OIBus ${upgrade.version} (${upgrade.description}): ${(upgradeError as Error).message}`
        );
      }
    }

    // Settings are only validated once the structure is known to be sound, since manifest validation
    // reaches into it.
    const structureErrors = this.validateStructure(config);
    if (structureErrors.length > 0) {
      throw new ConfigImportError(this.validationFailureMessage(appliedUpgrades), structureErrors);
    }
    const upgraded = config as unknown as OIBusConfigurationDTO;
    const settingsErrors = await this.validateSettings(upgraded);
    if (settingsErrors.length > 0) {
      throw new ConfigImportError(this.validationFailureMessage(appliedUpgrades), settingsErrors);
    }

    return { fromVersion: file.oibusVersion, toVersion: currentVersion, appliedUpgrades, config: upgraded };
  }

  /**
   * Runs the same upgrade + validation as `importConfiguration` and returns what it would write,
   * without writing anything. Rejects exactly like `importConfiguration` would (same
   * `ConfigImportError`), so a file that previews successfully only fails to import on a write-time
   * conflict (e.g. two entries sharing an id).
   */
  async previewConfiguration(rawInput: unknown, remoteAddress?: string): Promise<ConfigImportPreviewDTO> {
    const { fromVersion, toVersion, appliedUpgrades, config } = await this.validateAndUpgrade(rawInput);
    this.assertImporterStaysAllowed(config, remoteAddress);
    return {
      fromVersion,
      toVersion,
      appliedUpgrades: appliedUpgrades.map(upgrade => ({ version: upgrade.version, description: upgrade.description })),
      config
    };
  }

  /**
   * Rejects a configuration whose web server would no longer allow the address it is imported from: once OIBus restarts,
   * the user would lose the access to it, only regained locally (or with the ignoreIpFilters option). A configuration
   * without allowed addresses keeps the local ones.
   * @param remoteAddress the address the configuration is imported from, through the web server, when it must stay allowed
   */
  private assertImporterStaysAllowed(config: OIBusConfigurationDTO, remoteAddress: string | undefined): void {
    const allowedAddresses = config.engine.settings.webServer.allowedAddresses;
    if (!remoteAddress || !allowedAddresses) return;
    if (!new AddressAllowList(allowedAddresses.map(allowed => allowed.address.trim())).allows(remoteAddress)) {
      throw new ConfigImportError('Imported configuration would lock you out of OIBus; nothing was imported', [
        {
          scope: 'engine',
          message:
            `The address ${remoteAddress} you are connected from would no longer be allowed to reach the web server: add it ` +
            `to the allowed addresses of the web server of the configuration`
        }
      ]);
    }
  }

  private validationFailureMessage(appliedUpgrades: Array<ConfigUpgrade>): string {
    return appliedUpgrades.length > 0
      ? 'Imported configuration failed validation after applying config upgrades; nothing was imported'
      : 'Imported configuration failed validation; nothing was imported';
  }

  /**
   * Validates the whole configuration against `CONFIG_SCHEMA`, collecting every failure (not just the
   * first) and attributing each to the entity it belongs to.
   */
  private validateStructure(config: JsonObject): Array<ConfigImportEntityValidationError> {
    const { error } = CONFIG_SCHEMA.validate(config, { abortEarly: false, allowUnknown: true });
    if (!error) return [];
    return error.details.map(detail => this.toValidationError(config, detail));
  }

  private toValidationError(config: JsonObject, detail: Joi.ValidationErrorItem): ConfigImportEntityValidationError {
    const [section, index] = detail.path;
    if (section === 'engine') {
      return { scope: 'engine', message: detail.message };
    }
    const describe = typeof section === 'string' ? SECTION_SCOPES[section] : undefined;
    const entries = typeof section === 'string' ? config[section] : undefined;
    const entry = Array.isArray(entries) && typeof index === 'number' ? (entries[index] as unknown) : undefined;
    if (!describe || !entry || typeof entry !== 'object') {
      return { scope: 'config', message: detail.message };
    }
    const { scope, entityName } = describe(entry as JsonObject);
    const entityId = (entry as JsonObject).oIBusInternalId;
    return {
      scope,
      entityId: typeof entityId === 'string' ? entityId : undefined,
      entityName: typeof entityName === 'string' ? entityName : undefined,
      message: detail.message
    };
  }

  /**
   * Validates every manifest-driven settings blob against the current manifest for its type, using the
   * exact same `JoiValidator.validateSettings` the create/update endpoints use. Runs every check rather
   * than stopping at the first failure, so a rejected import reports every problem at once.
   */
  private async validateSettings(config: OIBusConfigurationDTO): Promise<Array<ConfigImportEntityValidationError>> {
    const errors: Array<ConfigImportEntityValidationError> = [];

    // Same cross-field rule as the engine settings update endpoints
    const { webServer, proxyServer } = config.engine.settings;
    if (proxyServer.enabled && proxyServer.port === webServer.port) {
      errors.push({ scope: 'engine', message: `Web server port and proxy port can not be the same (${webServer.port})` });
    }

    // Same rule as the transformer and engine transformation settings endpoints
    const { customTransformerMemory } = config.engine.settings.transformation;
    for (const transformer of config.transformers) {
      // Required for a custom transformer: the schema reports a missing one
      const maxInputSize = (transformer.settings as { maxInputSize?: number }).maxInputSize ?? 0;
      if (transformer.type === 'custom' && maxInputSize > maxCustomTransformerInputSize(customTransformerMemory)) {
        errors.push({
          scope: `transformer:${transformer.type}`,
          entityId: transformer.oIBusInternalId,
          entityName: (transformer.settings as { name?: string }).name,
          message:
            `The maximum input size (${maxInputSize} MiB) can not exceed half the custom transformer memory: ` +
            `${maxCustomTransformerInputSize(customTransformerMemory)} MiB for ${customTransformerMemory} MiB`
        });
      }
    }

    for (const south of config.southConnectors) {
      const manifest = southManifestList.find(candidate => candidate.id === south.type);
      if (!manifest) {
        errors.push({
          scope: `south:${south.type}`,
          entityId: south.oIBusInternalId,
          entityName: south.settings.name,
          message: `Unknown south connector type "${south.type}"`
        });
        continue;
      }
      await this.collectValidationError(errors, `south:${south.type}`, south.oIBusInternalId, south.settings.name, () =>
        this.validator.validateSettings(manifest.settings, south.settings.settings)
      );

      const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
        attribute => attribute.key === 'settings'
      ) as OIBusObjectAttribute;
      for (const item of south.settings.items) {
        await this.collectValidationError(errors, `south:${south.type}:item`, item.id ?? undefined, item.name, () =>
          this.validator.validateSettings(itemSettingsManifest, item.settings)
        );
      }
    }

    for (const north of config.northConnectors) {
      const manifest = northManifestList.find(candidate => candidate.id === north.type);
      if (!manifest) {
        errors.push({
          scope: `north:${north.type}`,
          entityId: north.oIBusInternalId,
          entityName: north.settings.name,
          message: `Unknown north connector type "${north.type}"`
        });
        continue;
      }
      await this.collectValidationError(errors, `north:${north.type}`, north.oIBusInternalId, north.settings.name, () =>
        this.validator.validateSettings(manifest.settings, north.settings.settings)
      );
    }

    for (const historyQuery of config.historyQueries) {
      const southManifest = southManifestList.find(candidate => candidate.id === historyQuery.settings.southType);
      const northManifest = northManifestList.find(candidate => candidate.id === historyQuery.settings.northType);

      if (!southManifest) {
        errors.push({
          scope: `historyQuerySouth:${historyQuery.settings.southType}`,
          entityId: historyQuery.oIBusInternalId,
          entityName: historyQuery.settings.name,
          message: `Unknown south connector type "${historyQuery.settings.southType}"`
        });
      } else {
        await this.collectValidationError(
          errors,
          `historyQuerySouth:${historyQuery.settings.southType}`,
          historyQuery.oIBusInternalId,
          historyQuery.settings.name,
          () => this.validator.validateSettings(southManifest.settings, historyQuery.settings.southSettings)
        );

        const itemSettingsManifest = southManifest.items.rootAttribute.attributes.find(
          attribute => attribute.key === 'settings'
        ) as OIBusObjectAttribute;
        for (const item of historyQuery.settings.items) {
          await this.collectValidationError(
            errors,
            `historyQuerySouth:${historyQuery.settings.southType}:item`,
            item.id ?? undefined,
            item.name,
            () => this.validator.validateSettings(itemSettingsManifest, item.settings)
          );
        }
      }

      if (!northManifest) {
        errors.push({
          scope: `historyQueryNorth:${historyQuery.settings.northType}`,
          entityId: historyQuery.oIBusInternalId,
          entityName: historyQuery.settings.name,
          message: `Unknown north connector type "${historyQuery.settings.northType}"`
        });
      } else {
        await this.collectValidationError(
          errors,
          `historyQueryNorth:${historyQuery.settings.northType}`,
          historyQuery.oIBusInternalId,
          historyQuery.settings.name,
          () => this.validator.validateSettings(northManifest.settings, historyQuery.settings.northSettings)
        );
      }
    }

    return errors;
  }

  private async collectValidationError(
    errors: Array<ConfigImportEntityValidationError>,
    scope: string,
    entityId: string | undefined,
    entityName: string | undefined,
    run: () => Promise<void>
  ): Promise<void> {
    try {
      await run();
    } catch (error: unknown) {
      errors.push({ scope, entityId, entityName, message: (error as Error).message });
    }
  }

  // ───────────────────────────────────────────────────────────────────────────────────────────
  // Transactional wipe+recreate (import proper)
  // ───────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Runs the full config import pipeline: upgrade + validate (see `validateAndUpgrade`), then
   * transactionally wipes every in-scope section of the local configuration and recreates it from the
   * upgraded configuration, preserving every entity's original id. Nothing is written if
   * `validateAndUpgrade` rejects the file.
   *
   * The engine's own settings (name, web server, proxy server, logging) overwrite the local ones, see
   * `importEngineSettings`; the OIAnalytics registration is exported for informational purposes only and
   * is never written back here.
   *
   * Every secret-shaped field of an imported connector settings blob is empty, because secrets are
   * never exported (`EncryptionService.filterSecrets` strips them on the export side). Left enabled,
   * such a connector would immediately fail to connect with empty credentials, or — worse for a
   * write-capable protocol — connect successfully to a real target with no meaningful settings. Every
   * imported south and north connector, and every configuration workflow, is therefore forced
   * `enabled: false` regardless of the exported value; the response's `warnings` says so once per
   * section, so the caller must re-enter credentials and re-enable each of them manually.
   *
   * The users are not wiped and recreated but matched, see `matchUsers`: a local user an imported user matches keeps
   * its id, its password, its API tokens and its web UI sessions, and only its profile is updated. The local users no
   * imported user matches are deleted, with their API tokens and sessions, and the imported users matching no local
   * user are created with a random password (passwords are never exported).
   *
   * Two sections get special handling so the import can never lock its own caller out or delete a
   * reserved id nothing reseeds after startup:
   *  - The user calling this (`importedBy`) is never deleted, recreated or updated, and any imported user
   *    sharing their id or login is skipped, so the account used to run the import always keeps
   *    working with its existing password.
   *  - The reserved `'subscription'` scan mode (used by push-driven south connectors) is never
   *    deleted; if the configuration also describes it, it is updated in place instead of recreated.
   */
  async importConfiguration(rawInput: unknown, importedBy: string, remoteAddress?: string): Promise<ConfigImportResponseDTO> {
    const upgraded = await this.validateAndUpgrade(rawInput);
    this.assertImporterStaysAllowed(upgraded.config, remoteAddress);
    this.assertWritable();

    const currentUser = this.userRepository!.findById(importedBy);
    if (!currentUser) {
      throw new Error('Config import must be run by an authenticated, existing user');
    }

    const warnings: Array<string> = [];

    // Excluded on EITHER match, not just login: `wipeConfiguration` below preserves the local row by
    // `id` (it's the only stable key across a login rename), so an entry whose id matches the importer's
    // own id must never be recreated — that row was never deleted, and re-inserting it would collide on
    // the primary key. The login match covers an entry describing a different id but the same (UNIQUE)
    // login as the importer.
    const usersToImport = upgraded.config.users.filter(
      user => user.oIBusInternalId !== currentUser.id && user.settings.login !== currentUser.login
    );
    if (usersToImport.length < upgraded.config.users.length) {
      warnings.push(
        `The account you are signed in with ("${currentUser.login}") was preserved with its existing password and was not ` +
          `overwritten by the import, so you are not locked out.`
      );
    }

    return this.writeConfiguration(upgraded, importedBy, { keptUserId: currentUser.id, usersToImport }, warnings);
  }

  /**
   * Matches the imported users with the local ones, first by id, then by login, so that an import keeps the local users
   * it describes, with their password, API tokens and sessions:
   *  - By id, since every entity of the file keeps the id it had where it was exported: a configuration exported from
   *    this OIBus and imported back keeps all its users, even those whose login was changed since in the file or here.
   *  - Then by login, which is unique and what a user signs in with, so that a configuration exported from another
   *    OIBus (where the same account has another id) keeps the local account of the same login instead of replacing it.
   *    That local user keeps its id: the file only references a user for information (audit fields, the user who revoked
   *    a certificate, mapped with `localUserIds`).
   *
   * A local user is matched once, by the first imported user naming it by id, or else by login. The importer is never
   * matched: the imported users sharing its id or login are already left out, and kept under its id.
   *
   * Runs in the import transaction, so that the users matched are the ones the transaction keeps and updates.
   */
  private matchUsers(allUsers: Array<ImportedUser>, { keptUserId, usersToImport: users }: UsersToImport): MatchedUsers {
    const localUsers = this.userRepository!.list();
    const matched = new Map<ImportedUser, User>();
    const matchedIds = new Set<string>();
    const match = (findLocal: (user: ImportedUser) => User | undefined) => {
      for (const user of users) {
        if (matched.has(user)) continue;
        const local = findLocal(user);
        if (!local || matchedIds.has(local.id)) continue;
        matched.set(user, local);
        matchedIds.add(local.id);
      }
    };
    match(user => localUsers.find(local => local.id === user.oIBusInternalId));
    match(user => localUsers.find(local => local.login === user.settings.login));

    const localUserIds = new Map<string, string>();
    for (const user of allUsers) {
      if (!users.includes(user)) localUserIds.set(user.oIBusInternalId, keptUserId);
    }
    for (const [user, local] of matched) {
      localUserIds.set(user.oIBusInternalId, local.id);
    }
    return {
      usersToUpdate: users.filter(user => matched.has(user)).map(user => ({ local: matched.get(user)!, user })),
      usersToCreate: users.filter(user => !matched.has(user)),
      localUserIds
    };
  }

  /**
   * Same as `importConfiguration`, for a configuration sent by OIAnalytics through a remote command: there
   * is no local user running it (the changes are attributed to `'oianalytics'`), and the local users are
   * all kept as they are, with their passwords — the users of the configuration are not imported, since
   * they could only be recreated with random passwords, which would lock everyone out of the local UI.
   */
  async importConfigurationFromOIAnalytics(rawInput: unknown): Promise<ConfigImportResponseDTO> {
    const upgraded = await this.validateAndUpgrade(rawInput);
    this.assertWritable();

    const warnings: Array<string> = [];
    if (upgraded.config.users.length > 0) {
      warnings.push(
        `The ${upgraded.config.users.length} user(s) of the configuration were not imported: the local users are kept with their ` +
          `existing passwords.`
      );
    }
    return this.writeConfiguration(upgraded, 'oianalytics', null, warnings);
  }

  private assertWritable(): void {
    if (
      !this.database ||
      !this.scanModeRepository ||
      !this.certificateRepository ||
      !this.transformerRepository ||
      !this.southConnectorRepository ||
      !this.northConnectorRepository ||
      !this.historyQueryRepository ||
      !this.userRepository ||
      !this.configurationWorkflowRepository ||
      !this.engineRepository
    ) {
      throw new Error('ConfigImportService was constructed without the repositories required to write an import');
    }
  }

  /**
   * Writes the upgraded configuration in a single transaction (see `importConfiguration`).
   * @param users the users to import and the local users to keep, or null to keep every local user and import none
   */
  private async writeConfiguration(
    { fromVersion, toVersion, appliedUpgrades, config }: UpgradedConfiguration,
    importedBy: string,
    users: UsersToImport | null,
    warnings: Array<string>
  ): Promise<ConfigImportResponseDTO> {
    // Passwords must be hashed (argon2, genuinely async) before the synchronous transaction below
    // starts — better-sqlite3 transaction callbacks cannot await anything without letting the
    // transaction commit/roll back around the awaited gap. Which users are created is only known in the transaction
    // (see `matchUsers`), so every imported user gets one, only used when it is created.
    const hashedPasswords = new Map(
      await Promise.all(
        (users?.usersToImport ?? []).map(async user => [user, await argon2.hash(crypto.randomBytes(24).toString('hex'))] as const)
      )
    );

    const importedConnectorCount = config.southConnectors.length + config.northConnectors.length;
    if (importedConnectorCount > 0) {
      warnings.push(
        `${importedConnectorCount} south/north connector(s) were imported without credentials (secrets are never exported) and have ` +
          `been disabled; re-enter their settings and re-enable each one manually before they run again.`
      );
    }
    const importedWorkflowCount = config.southConnectors.reduce((count, south) => count + south.settings.configurationWorkflows.length, 0);
    if (importedWorkflowCount > 0) {
      warnings.push(
        `${importedWorkflowCount} configuration workflow(s) were imported disabled; re-enable each one manually once its south ` +
          `connector is configured.`
      );
    }

    let redirect: Pick<ConfigImportResponseDTO, 'newPort' | 'newProtocol'> = { newPort: null, newProtocol: null };
    const runImport = this.database!.transaction(() => {
      const matchedUsers = users ? this.matchUsers(config.users, users) : null;
      if (matchedUsers && matchedUsers.usersToCreate.length > 0) {
        warnings.unshift(
          `${matchedUsers.usersToCreate.length} user(s) were created with a random password (passwords are never exported); ` +
            `each must be reset before that user can sign in.`
        );
      }
      const keptUserIds = new Set(users ? [users.keptUserId, ...matchedUsers!.usersToUpdate.map(({ local }) => local.id)] : []);
      this.wipeConfiguration(importedBy, users ? userId => keptUserIds.has(userId) : () => true);
      this.recreateConfiguration(config, importedBy, matchedUsers, hashedPasswords, warnings);
      redirect = this.importEngineSettings(config, importedBy, warnings);
    });
    try {
      runImport();
    } catch (error: unknown) {
      // Nothing that reaches this point was caught by `validateAndUpgrade` — e.g. two entries sharing
      // an id, or a reference to an entity missing from the file — so it surfaces here as a raw
      // repository/SQLite error instead. better-sqlite3's `transaction()` wrapper has already rolled
      // back everything (including `wipeConfiguration`) by the time this catch runs, so the local
      // configuration is guaranteed untouched; this only replaces an unhandled 500 with the same clean,
      // structured rejection every other failure mode in this pipeline produces.
      throw new ConfigImportError(
        `Config import failed while writing the new configuration: ${(error as Error).message}. The local configuration was not modified.`
      );
    }

    return {
      fromVersion,
      toVersion,
      appliedUpgrades: appliedUpgrades.map(upgrade => ({ version: upgrade.version, description: upgrade.description })),
      warnings,
      ...redirect
    };
  }

  /**
   * Overwrites the local engine settings (name, web server, proxy server, logging) with the imported
   * ones, and returns the new web server port and protocol when either changed (null otherwise), since
   * the UI must then be reached with them once OIBus restarts after the import.
   *
   * HTTPS is never enabled by an import, on the web server nor on the proxy server: the imported certificates have no
   * private key, and certificate files may not exist on this machine. Restarting with a certificate it can't load, the web
   * server would fall back to HTTP anyway; the HTTPS settings are kept for the user to enable them again.
   *
   * A proxy server enabled without authentication or without allowed destination is imported disabled: it cannot be enabled
   * so. One exported before the proxy server had allowed destinations forwards requests to every one, as after an upgrade.
   *
   * Passwords are secrets, so they are never exported. Each local one (Loki, proxy server, forward
   * proxy) is kept as long as the imported settings still target the same endpoint and user, and
   * cleared otherwise rather than reused for a different server; a warning then asks to re-enter it
   * when the imported settings actually need it.
   */
  private importEngineSettings(
    config: OIBusConfigurationDTO,
    importedBy: string,
    warnings: Array<string>
  ): Pick<ConfigImportResponseDTO, 'newPort' | 'newProtocol'> {
    const local = this.engineRepository!.get()!;
    const imported = structuredClone(config.engine.settings);
    const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '') === (b ?? '');

    const logger = imported.logger;
    const sameLoki = same(logger.loki.address, local.logger.loki.address) && same(logger.loki.username, local.logger.loki.username);
    const lokiPassword = sameLoki ? local.logger.loki.password : '';
    if (!sameLoki && logger.loki.level !== 'silent' && logger.loki.username) {
      warnings.push(
        `The Loki logging password was not imported (secrets are never exported); re-enter it in the engine logging settings ` +
          `before logs can be sent to "${logger.loki.address}".`
      );
    }

    const proxy = imported.proxyServer;
    const sameProxyUser = same(proxy.username, local.proxyServer.username);
    const proxyPassword = sameProxyUser ? local.proxyServer.password : null;
    if (!sameProxyUser && proxy.enabled && proxy.username) {
      warnings.push(
        `The proxy server password of user "${proxy.username}" was not imported (secrets are never exported); re-enter it in the ` +
          `engine proxy server settings.`
      );
    }

    if (proxy.enabled && !proxy.username) {
      proxy.enabled = false;
      warnings.push(
        'The proxy server was imported disabled: it accepted clients without authentication. Set a username and a password ' +
          'in the engine proxy server settings to enable it again.'
      );
    }
    if (!proxy.allowedDestinations) {
      // exported before the proxy server had allowed destinations: it forwarded requests to every one, as after an upgrade
      proxy.allowedDestinations = proxy.enabled ? [{ ...EVERY_DESTINATION }] : [];
      if (proxy.enabled) {
        warnings.push(
          'The proxy server forwards requests to every destination (exported before its allowed destinations): restrict them ' +
            'in the engine proxy server settings.'
        );
      }
    }
    if (proxy.enabled && proxy.allowedDestinations.length === 0) {
      proxy.enabled = false;
      warnings.push(
        'The proxy server was imported disabled: it had no allowed destination. Add the destinations of its clients in the ' +
          'engine proxy server settings to enable it again.'
      );
    }

    const forward = proxy.forward ?? { enabled: false, url: null, username: null, password: null };
    const proxyHttps = proxy.https ?? local.proxyServer.https;
    if (proxy.enabled && proxyHttps.enabled) {
      warnings.push(
        'HTTPS was not enabled on the proxy server by the import (imported certificates have no private key): ' +
          'enable it again in the engine proxy server settings once its certificate is available.'
      );
    }
    proxy.https = { ...proxyHttps, enabled: false };
    const sameForward = same(forward.url, local.proxyServer.forward.url) && same(forward.username, local.proxyServer.forward.username);
    const forwardProxyPassword = sameForward ? local.proxyServer.forward.password : null;
    if (!sameForward && forward.enabled && forward.username) {
      warnings.push(
        `The forward proxy password was not imported (secrets are never exported); re-enter it in the engine proxy server settings ` +
          `before requests can be forwarded to "${forward.url}".`
      );
    }
    proxy.forward = forward;

    const https = imported.webServer.https ?? local.webServer.https;
    if (https.enabled) {
      warnings.push(
        'HTTPS was not enabled by the import (imported certificates have no private key): ' +
          'enable it again in the engine web server settings once its certificate is available.'
      );
    }
    imported.webServer.https = { ...https, enabled: false };
    // Browsers keep Strict-Transport-Security per host name: only the users of this OIBus decide to send it from its own
    if (imported.webServer.strictTransportSecurity && !local.webServer.strictTransportSecurity) {
      warnings.push(
        'Strict-Transport-Security was not enabled by the import: enable it in the engine web server settings once this OIBus ' +
          'serves a certificate the browsers trust.'
      );
    }
    imported.webServer.strictTransportSecurity = local.webServer.strictTransportSecurity;

    const engineCommand = toEngineSettingsCommand(
      {
        ...imported,
        auditRetentionDuration: logger.auditRetentionDuration,
        metricsRetentionDuration: logger.metricsRetentionDuration
      },
      { proxyPassword, forwardProxyPassword, lokiPassword },
      local
    );
    this.warnIfLokiCertificateMissing(engineCommand.logger.loki, warnings);
    this.warnIfSyslogCertificateMissing(engineCommand.logger.syslog, warnings);
    this.engineRepository!.update(engineCommand, importedBy);

    const portChanged = imported.webServer.port !== local.webServer.port;
    if (portChanged) {
      warnings.push(
        `The web server port changed from ${local.webServer.port} to ${imported.webServer.port}: once restarted, OIBus is reached on port ${imported.webServer.port}.`
      );
    }
    if (!portChanged && !local.webServer.https.enabled) {
      return { newPort: null, newProtocol: null };
    }
    return { newPort: imported.webServer.port, newProtocol: 'http' };
  }

  /**
   * The certificates are imported before the engine settings: an `https://` Loki server validated against a trusted
   * certificate missing from the store (or revoked) refuses every certificate, and no log reaches it until one is selected
   */
  private warnIfLokiCertificateMissing(loki: EngineLoggerCommand['loki'], warnings: Array<string>): void {
    if (loki.level === 'silent' || !loki.address || !usesTls(loki.address) || loki.certificateValidation !== 'trusted') {
      return;
    }
    const certificate = loki.trustedCertificateId ? this.certificateRepository!.findById(loki.trustedCertificateId) : null;
    if (!certificate || certificate.status === 'revoked') {
      warnings.push(
        `The certificate the Loki server "${loki.address}" is validated against is not in the certificate store: no log is sent ` +
          'to it until one is selected in the engine logging settings.'
      );
    }
  }

  /**
   * The certificates are imported before the engine settings: a syslog server reached over TLS validated against a trusted
   * certificate missing from the store (or revoked), or presented a client certificate missing (or revoked), refuses the
   * connection, and no log reaches it until one is selected. A client certificate imported without its private key already
   * has its own warning.
   */
  private warnIfSyslogCertificateMissing(syslog: EngineLoggerCommand['syslog'], warnings: Array<string>): void {
    if (syslog.level === 'silent' || !syslog.host || syslog.protocol !== 'tls') {
      return;
    }
    const isMissing = (certificateId: string | null) => {
      const certificate = certificateId ? this.certificateRepository!.findById(certificateId) : null;
      return !certificate || certificate.status === 'revoked';
    };
    if (syslog.certificateValidation === 'trusted' && isMissing(syslog.trustedCertificateId)) {
      warnings.push(
        `The certificate the syslog server "${syslog.host}" is validated against is not in the certificate store: no log is sent ` +
          'to it until one is selected in the engine logging settings.'
      );
    }
    if (syslog.clientCertificateId && isMissing(syslog.clientCertificateId)) {
      warnings.push(
        `The certificate presented to the syslog server "${syslog.host}" is not in the certificate store: no log is sent to it ` +
          'until one is selected in the engine logging settings.'
      );
    }
  }

  /**
   * Deletes every row in every section this import writes to, in the reverse of the creation order
   * `recreateConfiguration` uses — so a row is always deleted before whatever it references.
   *
   * The users `keepUser` accepts are never deleted (the account running the import must keep working, and the users
   * the import describes keep their password, API tokens and sessions), and the reserved `'subscription'` scan mode is
   * never deleted (nothing reseeds it after process startup, so once gone it stays gone). Deleting any other user also
   * deletes its API tokens and sessions through the foreign key cascade. Configuration workflows are deleted explicitly
   * (and audited) before their south connector, instead of silently going with it through the foreign key cascade;
   * deleting one also cascades to its run history and point metadata, which are runtime state and not exported.
   */
  private wipeConfiguration(deletedBy: string, keepUser: (userId: string) => boolean): void {
    for (const user of this.userRepository!.list()) {
      if (keepUser(user.id)) continue;
      this.userRepository!.delete(user.id, deletedBy);
    }
    for (const historyQuery of this.historyQueryRepository!.findAllHistoriesLight()) {
      this.historyQueryRepository!.deleteHistory(historyQuery.id, deletedBy);
    }
    for (const north of this.northConnectorRepository!.findAllNorth()) {
      this.northConnectorRepository!.deleteNorth(north.id, deletedBy);
    }
    for (const workflow of this.configurationWorkflowRepository!.findAll()) {
      this.configurationWorkflowRepository!.delete(workflow.id, deletedBy);
    }
    for (const south of this.southConnectorRepository!.findAllSouth()) {
      this.southConnectorRepository!.deleteSouth(south.id, deletedBy);
    }
    // Standard transformers are seeded once at process startup, not per import — only custom
    // transformers are ever recreated here, so only those are wiped.
    for (const transformer of this.transformerRepository!.list().filter(candidate => candidate.type === 'custom')) {
      this.transformerRepository!.delete(transformer.id, deletedBy);
    }
    for (const certificate of this.certificateRepository!.list()) {
      this.certificateRepository!.delete(certificate.id, deletedBy);
    }
    for (const scanMode of this.scanModeRepository!.findAll()) {
      if (scanMode.id === RESERVED_SCAN_MODE_ID) continue;
      this.scanModeRepository!.delete(scanMode.id, deletedBy);
    }
  }

  /**
   * Recreates every in-scope section from the configuration, in FK-safe order: scan modes →
   * certificates → transformers → south connectors (+ items/groups, then their configuration workflows
   * and item ownership) → north connectors → history queries → users. Every entity is written under its
   * original exported id, except the users matching a local one, which are updated in place (see `matchUsers`).
   */
  private recreateConfiguration(
    config: OIBusConfigurationDTO,
    importedBy: string,
    users: MatchedUsers | null,
    hashedPasswords: Map<ImportedUser, string>,
    warnings: Array<string>
  ): void {
    for (const scanMode of config.scanModes) {
      // The reserved scan mode was never deleted by `wipeConfiguration`, so it must be updated in
      // place rather than (re)created, or the insert would collide with the still-existing row.
      if (scanMode.oIBusInternalId === RESERVED_SCAN_MODE_ID) {
        this.scanModeRepository!.update(RESERVED_SCAN_MODE_ID, scanMode.settings, importedBy);
      } else {
        this.scanModeRepository!.create(scanMode.settings, importedBy, scanMode.oIBusInternalId);
      }
    }

    for (const certificate of config.certificates) {
      // Private keys are never exported (`CertificateDTO` has no such field) — the certificate is
      // still recreated under its original id, so anything referencing it by id keeps resolving, but
      // with an empty private key that makes it unusable for TLS until re-imported. A trusted certificate has none: it is
      // imported as is (an export before trusted certificates only has certificates presented with their private key).
      // A revoked certificate stays revoked, so that it is not trusted again (an export before the revocations has none).
      const kind = certificate.settings.kind ?? 'key-pair';
      const revoked = certificate.settings.status === 'revoked';
      this.certificateRepository!.create({
        id: certificate.oIBusInternalId,
        name: certificate.settings.name,
        description: certificate.settings.description,
        kind,
        format: certificate.settings.format ?? 'x509',
        // an export before the certification authorities of Node.js and of the operating system could be revoked: added to the store
        origin: certificate.settings.origin ?? 'oibus',
        // an export of a pre-release without purposes: the ones of the kind, presented both as a server and as a client
        purposes: certificate.settings.purposes ?? (kind === 'trusted' ? ['trust'] : ['server-authentication', 'client-authentication']),
        status: revoked ? 'revoked' : 'active',
        revokedAt: revoked ? (certificate.settings.revokedAt ?? null) : null,
        revokedBy: revoked ? this.toLocalUserId(certificate.settings.revokedBy, users, importedBy) : null,
        revocationReason: revoked ? (certificate.settings.revocationReason ?? null) : null,
        publicKey: certificate.settings.publicKey,
        privateKey: '',
        certificate: certificate.settings.certificate,
        certificateChain: certificate.settings.certificateChain,
        expiry: certificate.settings.expiry,
        createdBy: importedBy,
        updatedBy: importedBy
      });
      if (kind === 'key-pair' && !revoked) {
        warnings.push(
          `Certificate "${certificate.settings.name}" was imported without its private key; re-import its private key manually.`
        );
      }
    }

    const transformerIdMap = this.recreateTransformers(config, importedBy, warnings);

    // Always a create: `wipeConfiguration` has already deleted every row this loop could otherwise
    // collide with. Passing `isNew: true` explicitly (rather than letting the repository infer it from
    // existence) means a genuine id collision — e.g. two entries sharing an id — surfaces as a real
    // INSERT constraint error instead of silently taking the UPDATE branch; the caller
    // (`importConfiguration`) turns that into a clean `ConfigImportError`.
    for (const south of config.southConnectors) {
      this.southConnectorRepository!.saveSouth(this.buildSouthEntity(south, importedBy), true);
      this.recreateConfigurationWorkflows(south, importedBy);
    }

    for (const north of config.northConnectors) {
      this.northConnectorRepository!.saveNorth(this.buildNorthEntity(north, importedBy, transformerIdMap, warnings), true);
    }

    for (const historyQuery of config.historyQueries) {
      this.historyQueryRepository!.saveHistory(this.buildHistoryEntity(historyQuery, importedBy, transformerIdMap, warnings), true);
    }

    // The file has no password and OIBus has no roles: a kept user keeps its password, so its sessions (bound to its
    // password, see `UserSessionService`) and its API tokens stay valid. Only its profile changes, like an update of the
    // user, which ends neither. The local users the import does not describe were deleted above, with them.
    this.updateKeptUsers(users?.usersToUpdate ?? [], importedBy);
    for (const user of users?.usersToCreate ?? []) {
      this.userRepository!.createWithHashedPassword(toUserCommand(user), hashedPasswords.get(user)!, importedBy, user.oIBusInternalId);
    }
  }

  /** The local id of a user the file names (the importer when it names none), see `matchUsers` */
  private toLocalUserId(userId: string | null | undefined, users: MatchedUsers | null, importedBy: string): string {
    if (!userId) return importedBy;
    return users?.localUserIds.get(userId) ?? userId;
  }

  /**
   * Updates the kept users whose profile changed. A login is unique, so a user only takes the login of another kept user
   * once that one is renamed: the users are renamed in an order freeing each login before it is taken, and when the
   * remaining ones form a cycle (two users swapping their logins), one of them first gets a temporary login.
   */
  private updateKeptUsers(usersToUpdate: MatchedUsers['usersToUpdate'], importedBy: string): void {
    const pending = usersToUpdate
      .map(({ local, user }) => ({ id: local.id, login: local.login, local, command: toUserCommand(user) }))
      .filter(({ local, command }) => !(Object.keys(command) as Array<keyof UserCommand>).every(field => command[field] === local[field]));
    while (pending.length > 0) {
      const heldLogins = new Set(pending.map(({ login }) => login));
      const index = pending.findIndex(({ login, command }) => command.login === login || !heldLogins.has(command.login));
      if (index === -1) {
        const [first] = pending;
        first.login = `${first.command.login}-${crypto.randomUUID()}`;
        this.userRepository!.update(first.id, { ...first.command, login: first.login }, importedBy);
        continue;
      }
      const [next] = pending.splice(index, 1);
      this.userRepository!.update(next.id, next.command, importedBy);
    }
  }

  /**
   * Recreates a south connector's configuration workflows under their original ids (disabled, see
   * `importConfiguration`), then restores which of the connector's just-created items each one owns.
   */
  private recreateConfigurationWorkflows(south: OIAnalyticsSouthCommandDTO, importedBy: string): void {
    for (const workflow of south.settings.configurationWorkflows) {
      this.configurationWorkflowRepository!.create(
        {
          name: workflow.name,
          description: workflow.description ?? null,
          southId: south.oIBusInternalId,
          discoveryScope: workflow.discoveryScope,
          // Same as `ConfigurationWorkflowService`: a remote workflow never diffs against a previous run
          identityKeyFields: workflow.pushToOIAnalytics ? [] : workflow.identityKeyFields,
          fieldProcesses: workflow.fieldProcesses,
          addedFields: workflow.addedFields,
          eligibilityFilter: workflow.eligibilityFilter,
          itemFieldMapping: workflow.itemFieldMapping,
          pushToOIAnalytics: workflow.pushToOIAnalytics,
          pushedFields: workflow.pushToOIAnalytics ? workflow.pushedFields : [],
          scanMode: workflow.scanModeId ? ({ id: workflow.scanModeId } as ScanMode) : null,
          enabled: false
        },
        importedBy,
        workflow.id!
      );
    }
    // Ownership is exported on the items (see ConfigTransferBuilderService), next to their oIBus* audit fields.
    for (const item of south.settings.items as Array<{
      id: string | null;
      createdByWorkflowId?: string | null;
      disabledReason?: string | null;
    }>) {
      if (item.createdByWorkflowId) {
        this.southConnectorRepository!.restoreItemWorkflowOwnership(item.id!, item.createdByWorkflowId, item.disabledReason ?? null);
      }
    }
  }

  /**
   * Recreates every custom transformer under its original id, and builds a map from every exported
   * transformer's original id (custom or standard) to the id it should be referenced by locally.
   * Standard transformers are never recreated (they are seeded once at process startup with their own,
   * independently generated ids) — they are instead matched to the equivalent local standard
   * transformer by `functionName`, since that is the only stable identity they have across installs.
   */
  private recreateTransformers(config: OIBusConfigurationDTO, importedBy: string, warnings: Array<string>): Map<string, string> {
    const transformerIdMap = new Map<string, string>();

    for (const transformer of config.transformers) {
      if (transformer.type === 'standard') {
        const functionName = (transformer.settings as unknown as { functionName: string }).functionName;
        const local = this.transformerRepository!.findByFunctionName(functionName);
        if (local) {
          transformerIdMap.set(transformer.oIBusInternalId, local.id);
        } else {
          warnings.push(`Standard transformer "${functionName}" was not found on this OIBus instance; links to it were skipped.`);
        }
        continue;
      }

      const settings = transformer.settings as {
        name: string;
        description: string;
        inputType: CustomTransformer['inputType'];
        outputType: CustomTransformer['outputType'];
        language: CustomTransformer['language'];
        timeout: number;
        maxInputSize: number;
        customCode: string;
      };
      const customTransformer: CustomTransformer = {
        id: transformer.oIBusInternalId,
        type: 'custom',
        inputType: settings.inputType,
        outputType: settings.outputType,
        name: settings.name,
        description: settings.description,
        customCode: settings.customCode,
        language: settings.language,
        customManifest: transformer.manifest,
        timeout: settings.timeout,
        maxInputSize: settings.maxInputSize,
        createdBy: importedBy,
        updatedBy: importedBy,
        createdAt: '',
        updatedAt: ''
      };
      // Always a create: `wipeConfiguration` already deleted every custom transformer. `isNew: true`
      // means a preserved id that collides with an existing row (e.g. a locally-generated standard
      // transformer sharing the same 6-char id space) INSERTs and fails on the constraint, instead of
      // silently taking the UPDATE branch and overwriting that unrelated row's columns.
      this.transformerRepository!.save(customTransformer, true);
      transformerIdMap.set(transformer.oIBusInternalId, customTransformer.id);
    }

    return transformerIdMap;
  }

  private buildSouthEntity(entry: OIAnalyticsSouthCommandDTO, importedBy: string): SouthConnectorEntity<SouthSettings, SouthItemSettings> {
    const command = entry.settings;
    const groups: Array<SouthItemGroupEntityLight> = command.groups.map(group => ({
      id: group.id!,
      name: group.standardSettings.name,
      scanMode: { id: group.standardSettings.scanModeId } as ScanMode,
      startTimeOffset: group.historySettings.startTimeOffset,
      endTimeOffset: group.historySettings.endTimeOffset,
      maxReadInterval: group.historySettings.maxReadInterval,
      readDelay: group.historySettings.readDelay,
      recoveryStrategy: group.historySettings.recoveryStrategy ?? null,
      emptyIntervalStrategy: group.historySettings.emptyIntervalStrategy ?? null,
      cachingStrategy: group.historySettings.cachingStrategy ?? null,
      thresholdType: group.historySettings.thresholdType ?? null,
      threshold: group.historySettings.threshold ?? null,
      rangeLow: group.historySettings.rangeLow ?? null,
      rangeHigh: group.historySettings.rangeHigh ?? null,
      maxCachingInterval: group.historySettings.maxCachingInterval ?? null,
      createdBy: importedBy,
      updatedBy: importedBy,
      createdAt: '',
      updatedAt: ''
    }));
    const items: Array<SouthConnectorItemEntity<SouthItemSettings>> = command.items.map(item => ({
      id: item.id!,
      name: item.name,
      description: item.description ?? null,
      enabled: item.enabled,
      scanMode: item.scanModeId ? ({ id: item.scanModeId } as ScanMode) : null,
      settings: item.settings,
      group: item.groupId ? ({ id: item.groupId } as SouthItemGroupEntityLight) : null,
      maxReadInterval: item.maxReadInterval,
      readDelay: item.readDelay,
      startTimeOffset: item.startTimeOffset,
      endTimeOffset: item.endTimeOffset,
      recoveryStrategy: item.recoveryStrategy,
      emptyIntervalStrategy: item.emptyIntervalStrategy,
      cachingStrategy: item.cachingStrategy,
      thresholdType: item.thresholdType,
      threshold: item.threshold,
      rangeLow: item.rangeLow,
      rangeHigh: item.rangeHigh,
      maxCachingInterval: item.maxCachingInterval,
      createdBy: importedBy,
      updatedBy: importedBy,
      createdAt: '',
      updatedAt: ''
    }));
    return {
      id: entry.oIBusInternalId,
      name: command.name,
      type: command.type,
      description: command.description,
      enabled: false,
      settings: command.settings as unknown as SouthSettings,
      items,
      groups,
      createdBy: importedBy,
      updatedBy: importedBy,
      createdAt: '',
      updatedAt: ''
    };
  }

  private buildNorthEntity(
    entry: OIAnalyticsNorthCommandDTO,
    importedBy: string,
    transformerIdMap: Map<string, string>,
    warnings: Array<string>
  ): NorthConnectorEntity<NorthSettings> {
    const command = entry.settings;
    const transformers: Array<NorthTransformerWithOptions> = [];
    for (const transformerWithOptions of command.transformers) {
      const localTransformerId = this.resolveTransformerLink(
        transformerWithOptions.transformerId,
        transformerIdMap,
        'north connector',
        command.name,
        warnings
      );
      if (!localTransformerId) continue;
      const transformer = this.transformerRepository!.findById(localTransformerId)!;
      transformers.push({
        id: transformerWithOptions.id,
        transformer,
        // Exported without their secrets, but by the versions which did not know them
        options: encryptTransformerOptions(transformer, transformerWithOptions.options, null),
        source: this.buildTransformerSource(transformerWithOptions.source)
      });
    }
    return {
      id: entry.oIBusInternalId,
      name: command.name,
      type: command.type,
      description: command.description,
      enabled: false,
      settings: command.settings as unknown as NorthSettings,
      caching: this.buildNorthCachingEntity(command.caching),
      transformers,
      createdBy: importedBy,
      updatedBy: importedBy,
      createdAt: '',
      updatedAt: ''
    };
  }

  /**
   * Resolves an exported transformer link's `transformerId` to the id it should be referenced by
   * locally (see `recreateTransformers`), pushing a skip warning and returning `null` if the linked
   * transformer couldn't be matched — shared by `buildNorthEntity` and `buildHistoryEntity`, whose
   * transformer-link resolution is otherwise identical.
   */
  private resolveTransformerLink(
    transformerId: string,
    transformerIdMap: Map<string, string>,
    ownerKind: 'north connector' | 'history query',
    ownerName: string,
    warnings: Array<string>
  ): string | null {
    const localTransformerId = transformerIdMap.get(transformerId);
    if (!localTransformerId) {
      warnings.push(
        `Skipped a transformer link on ${ownerKind} "${ownerName}": referenced transformer "${transformerId}" could not be matched locally.`
      );
      return null;
    }
    return localTransformerId;
  }

  /**
   * Builds the entity-shape `caching` field (a `ScanMode` id stand-in plus throttling/error/archive)
   * from its exported command shape — shared by `buildNorthEntity` and `buildHistoryEntity`, whose
   * north/history query `caching` command shapes are otherwise identical.
   */
  private buildCachingEntity(caching: {
    trigger: { scanModeId: string; numberOfElements: number; numberOfFiles: number };
    throttling: {
      runMinDelay: number;
      maxSize: number;
      maxNumberOfElements: number;
      maxQueuedContents?: number;
      maxQueuedContentSize?: number;
    };
    error: { retryInterval: number; retryCount: number; retentionDuration: number; maxSize: number };
    archive: { enabled: boolean; retentionDuration: number; maxSize: number };
  }): {
    trigger: { scanMode: ScanMode; numberOfElements: number; numberOfFiles: number };
    throttling: { runMinDelay: number; maxSize: number; maxNumberOfElements: number };
    error: { retryInterval: number; retryCount: number; retentionDuration: number; maxSize: number };
    archive: { enabled: boolean; retentionDuration: number; maxSize: number };
  } {
    return {
      trigger: {
        scanMode: { id: caching.trigger.scanModeId } as ScanMode,
        numberOfElements: caching.trigger.numberOfElements,
        numberOfFiles: caching.trigger.numberOfFiles
      },
      throttling: {
        runMinDelay: caching.throttling.runMinDelay,
        maxSize: caching.throttling.maxSize,
        maxNumberOfElements: caching.throttling.maxNumberOfElements
      },
      error: { ...caching.error },
      archive: { ...caching.archive }
    };
  }

  /** `buildCachingEntity` with the limits of the queue of the north */
  private buildNorthCachingEntity(
    caching: OIAnalyticsNorthCommandDTO['settings']['caching']
  ): NorthConnectorEntity<NorthSettings>['caching'] {
    const entity = this.buildCachingEntity(caching);
    return {
      ...entity,
      throttling: {
        ...entity.throttling,
        maxQueuedContents: caching.throttling.maxQueuedContents,
        maxQueuedContentSize: caching.throttling.maxQueuedContentSize
      }
    };
  }

  /**
   * Builds a `TransformerSource` from its exported command shape. Only `.id` (and, for a south source,
   * the south/group/item ids threaded through it) is ever read back out of these objects by
   * `NorthConnectorRepository`'s persistence SQL, so the south/group/item objects here are deliberately
   * minimal id-only stand-ins rather than full entities re-read from the repositories.
   */
  private buildTransformerSource(source: TransformerSourceCommandDTO): TransformerSource {
    switch (source.type) {
      case 'south':
        return {
          type: 'south',
          south: { id: source.southId } as SourceOriginSouth['south'],
          group: source.groupId ? ({ id: source.groupId } as SourceOriginSouth['group']) : undefined,
          items: source.items.map(item => ({ id: item.id }) as SourceOriginSouth['items'][number]),
          excludedItems: (source.excludedItems ?? []).map(item => ({ id: item.id }) as SourceOriginSouth['items'][number])
        };
      case 'oibus-api':
        return { type: 'oibus-api', dataSourceId: source.dataSourceId };
      case 'oianalytics-setpoint':
        return { type: 'oianalytics-setpoint' };
    }
  }

  private buildHistoryEntity(
    entry: OIBusConfigurationDTO['historyQueries'][number],
    importedBy: string,
    transformerIdMap: Map<string, string>,
    warnings: Array<string>
  ): HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings> {
    const command = entry.settings;
    const items: Array<HistoryQueryItemEntity<SouthItemSettings>> = command.items.map(item => ({
      id: item.id!,
      name: item.name,
      description: item.description ?? null,
      enabled: item.enabled,
      settings: item.settings,
      createdBy: importedBy,
      updatedBy: importedBy,
      createdAt: '',
      updatedAt: ''
    }));
    const northTransformers: Array<HistoryTransformerWithOptions> = [];
    for (const transformerWithOptions of command.northTransformers) {
      const localTransformerId = this.resolveTransformerLink(
        transformerWithOptions.transformerId,
        transformerIdMap,
        'history query',
        command.name,
        warnings
      );
      if (!localTransformerId) continue;
      const transformer = this.transformerRepository!.findById(localTransformerId)!;
      northTransformers.push({
        id: transformerWithOptions.id,
        transformer,
        // Exported without their secrets, but by the versions which did not know them
        options: encryptTransformerOptions(transformer, transformerWithOptions.options, null),
        items: transformerWithOptions.items.map(item => ({
          id: item.id,
          name: item.name,
          enabled: item.enabled,
          createdBy: importedBy,
          updatedBy: importedBy,
          createdAt: '',
          updatedAt: ''
        }))
      });
    }
    return {
      id: entry.oIBusInternalId,
      name: command.name,
      description: command.description,
      status: 'PENDING',
      southType: command.southType,
      southSettings: command.southSettings,
      queryTimeRange: { ...command.queryTimeRange },
      northType: command.northType,
      northSettings: command.northSettings,
      caching: this.buildCachingEntity(command.caching),
      items,
      northTransformers,
      createdBy: importedBy,
      updatedBy: importedBy,
      createdAt: '',
      updatedAt: ''
    };
  }
}

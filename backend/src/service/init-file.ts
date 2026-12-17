import { existsSync, readFileSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { EngineSettingsCommandDTO } from '../../shared/model/api/engine.model';
import type { InitAdminDTO, OIBusInitFileDTO } from '../../shared/model/api/init-file.model';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../shared/model/domain/user.model';

import type { OIBusInitConfig } from '../model/oibus-init-config.model';
import { DEFAULT_ENGINE_SETTINGS } from '../repository/config/engine.repository';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import { engineSchema, registrationSchema, scanModeSchema } from '../web-server/controllers/validators/oibus-validation-schema';
import { northManifestList } from './north-manifests';
import { southManifestList } from './south-manifests';

/** The configuration of a new OIBus, in its data folder: applied at its first start, then deleted */
export const INIT_FILE_NAME = 'oibus.init.json';
/** An init file that could not be applied, kept to show why */
export const FAILED_INIT_FILE_NAME = 'oibus.init.failed.json';
/** The file OIBus is a new OIBus without */
export const CONFIG_DATABASE_NAME = 'oibus.db';

const DEFAULT_ADMIN_LOGIN = 'admin';
const SECTIONS: ReadonlyArray<keyof OIBusInitFileDTO> = [
  'engine',
  'admin',
  'scanModes',
  'northConnectors',
  'southConnectors',
  'registration'
];
const LIST_SECTIONS: ReadonlyArray<keyof OIBusInitFileDTO> = ['scanModes', 'northConnectors', 'southConnectors'];
/** The keys of the init file of OIBus 3, still read: the options of its installers */
const LEGACY_KEYS: Record<keyof OIBusInitConfig, 'string' | 'number' | 'boolean'> = {
  engineName: 'string',
  adminUsername: 'string',
  adminPassword: 'string',
  port: 'number',
  https: 'boolean'
};

/** An init file that is not valid: each message names what is wrong */
export class InitFileError extends Error {
  readonly errors: Array<string>;

  constructor(errors: Array<string>) {
    super(`The init file is not valid:\n- ${errors.join('\n- ')}`);
    this.errors = errors;
  }
}

/**
 * Whether a data folder has no configuration yet: no configuration database, or an empty one (created by a first start
 * stopped before its migrations). The init file is applied to a new OIBus only.
 */
export const isNewOIBus = (dataFolder: string): boolean => {
  const database = path.resolve(dataFolder, CONFIG_DATABASE_NAME);
  return !existsSync(database) || statSync(database).size === 0;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The engine settings of a new OIBus, as the engine settings request of the API takes them */
const toDefaultEngineCommand = (): EngineSettingsCommandDTO => {
  const settings = structuredClone(DEFAULT_ENGINE_SETTINGS);
  return {
    general: settings.general,
    webServer: settings.webServer,
    transformation: settings.transformation,
    proxyServer: {
      ...settings.proxyServer,
      forward: { ...settings.proxyServer.forward }
    },
    logger: {
      ...settings.logger,
      loki: {
        level: settings.logger.loki.level,
        interval: settings.logger.loki.interval,
        address: settings.logger.loki.address ?? '',
        certificateValidation: settings.logger.loki.certificateValidation,
        trustedCertificateId: settings.logger.loki.trustedCertificateId,
        username: settings.logger.loki.username ?? '',
        password: settings.logger.loki.password ?? ''
      },
      syslog: { ...settings.logger.syslog, host: settings.logger.syslog.host ?? '' },
      auditRetentionDuration: settings.auditRetentionDuration,
      metricsRetentionDuration: settings.metricsRetentionDuration
    },
    auditRetentionDuration: settings.auditRetentionDuration,
    metricsRetentionDuration: settings.metricsRetentionDuration
  };
};

/**
 * The init file of a new OIBus left as it is: its default engine settings and account, and nothing else to create.
 * The installers write their options in it when no other file is given.
 */
export const createInitFileTemplate = (): Required<OIBusInitFileDTO> => ({
  engine: toDefaultEngineCommand(),
  admin: { login: DEFAULT_ADMIN_LOGIN, password: null },
  scanModes: [],
  northConnectors: [],
  southConnectors: [],
  registration: null
});

/**
 * Reads the content of an init file, checking only its shape: the content of each section is checked by `checkInitFile`.
 * The keys of the init file of OIBus 3 (`engineName`, `adminUsername`, `adminPassword`, `port`, `https`) are written in
 * their sections.
 * @throws InitFileError when it is not JSON, has a section OIBus does not know (a typo would otherwise be skipped
 * silently) or a section of the wrong type
 */
export const parseInitFile = (content: string): OIBusInitFileDTO => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error: unknown) {
    throw new InitFileError([`It is not valid JSON: ${(error as Error).message}`]);
  }
  if (!isObject(parsed)) {
    throw new InitFileError(['It must be a JSON object']);
  }
  const errors: Array<string> = [];
  const legacyOptions: OIBusInitConfig = {};
  const sections: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key in LEGACY_KEYS) {
      const legacyKey = key as keyof OIBusInitConfig;
      if (typeof value !== LEGACY_KEYS[legacyKey]) {
        errors.push(`"${key}" must be a ${LEGACY_KEYS[legacyKey]}`);
      } else {
        (legacyOptions as Record<string, unknown>)[key] = value;
      }
      continue;
    }
    sections[key] = value;
    if (!SECTIONS.includes(key as keyof OIBusInitFileDTO)) {
      errors.push(`Unknown section "${key}": the sections are ${SECTIONS.map(section => `"${section}"`).join(', ')}`);
    } else if (LIST_SECTIONS.includes(key as keyof OIBusInitFileDTO)) {
      if (!Array.isArray(value)) errors.push(`"${key}" must be a list`);
    } else if (key === 'registration') {
      if (value !== null && !isObject(value)) errors.push(`"registration" must be an object or null`);
    } else if (!isObject(value)) {
      errors.push(`"${key}" must be an object`);
    }
  }
  if (errors.length > 0) {
    throw new InitFileError(errors);
  }
  return withInitOptions(sections as OIBusInitFileDTO, legacyOptions);
};

/**
 * Reads the init file of the current folder (the data folder)
 * @returns null without one
 * @throws InitFileError when it is not valid (see `parseInitFile`)
 */
export const readInitFile = (filePath = INIT_FILE_NAME): OIBusInitFileDTO | null =>
  existsSync(filePath) ? parseInitFile(readFileSync(filePath, 'utf8')) : null;

/**
 * Writes the options of an installer (or of the environment of a Docker container) in an init file: the engine name,
 * the port and the protocol of the web server, and the login and password of the account. A section the file does not
 * have starts from the template.
 */
export const withInitOptions = (file: OIBusInitFileDTO, options: OIBusInitConfig): OIBusInitFileDTO => {
  const result = structuredClone(file);
  if (options.engineName !== undefined || options.port !== undefined || options.https !== undefined) {
    const engine = result.engine ?? toDefaultEngineCommand();
    if (options.engineName !== undefined) engine.general = { ...engine.general, name: options.engineName };
    if (options.port !== undefined) engine.webServer = { ...engine.webServer, port: options.port };
    if (options.https !== undefined) {
      engine.webServer = {
        ...engine.webServer,
        https: { enabled: options.https, certificateId: engine.webServer.https?.certificateId ?? null }
      };
    }
    result.engine = engine;
  }
  if (options.adminUsername !== undefined || options.adminPassword !== undefined) {
    const admin: InitAdminDTO = result.admin ?? { login: DEFAULT_ADMIN_LOGIN, password: null };
    result.admin = {
      login: options.adminUsername ?? admin.login,
      password: options.adminPassword ?? admin.password
    };
  }
  return result;
};

/** What OIBus creates its engine settings and its account with, from an init file */
export const toInitConfig = (file: OIBusInitFileDTO): OIBusInitConfig => ({
  engineName: file.engine?.general.name,
  port: file.engine?.webServer.port,
  https: file.engine?.webServer.https?.enabled,
  adminUsername: file.admin?.login,
  adminPassword: file.admin?.password ?? undefined
});

const validationMessage = (error: unknown): string => (error as Error).message;

/**
 * Checks the content of each section of an init file, as the requests of the API check it, without the configuration of
 * an OIBus: what depends on it (a name already used, a scan mode a connector refers to) is checked when the file is
 * applied.
 * @returns the errors found, empty when the file is valid
 */
export const checkInitFile = async (file: OIBusInitFileDTO, validator: JoiValidator): Promise<Array<string>> => {
  const errors: Array<string> = [];
  const check = async (label: string, validate: () => Promise<void>) => {
    try {
      await validate();
    } catch (error: unknown) {
      errors.push(`${label}: ${validationMessage(error)}`);
    }
  };

  if (file.engine) {
    const engine = file.engine;
    // OIBus generates the certificate of the web server at its first start: the file only says whether it serves HTTPS
    const { https, ...webServer } = engine.webServer ?? {};
    await check('engine', () => validator.validate(engineSchema, { ...engine, webServer }));
    if (https !== undefined && (!isObject(https) || typeof https.enabled !== 'boolean' || https.certificateId != null)) {
      errors.push(
        'engine: "webServer.https" must be { "enabled": true or false, "certificateId": null }: OIBus generates the certificate ' +
          'of the web server at its first start'
      );
    }
    if (engine.webServer?.port !== undefined && engine.webServer.port === engine.proxyServer?.port) {
      errors.push('engine: the web server and the proxy server can not use the same port');
    }
  }
  if (file.admin) {
    const { login, password } = file.admin;
    if (typeof login !== 'string' || login.length < 4) {
      errors.push('admin: "login" must have at least 4 characters');
    }
    if (
      password !== null &&
      (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH)
    ) {
      errors.push(`admin: "password" must have from ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters, or be null`);
    }
  }
  const scanModeNames = new Set<string>();
  for (const [index, scanMode] of (file.scanModes ?? []).entries()) {
    const label = `scanModes[${index}]${scanMode?.name ? ` ("${scanMode.name}")` : ''}`;
    await check(label, () => validator.validate(scanModeSchema, scanMode));
    if (scanModeNames.has(scanMode?.name)) errors.push(`${label}: the name is used by another scan mode`);
    scanModeNames.add(scanMode?.name);
  }
  for (const [section, manifests] of [
    ['northConnectors', northManifestList],
    ['southConnectors', southManifestList]
  ] as const) {
    const names = new Set<string>();
    for (const [index, connector] of (file[section] ?? []).entries()) {
      const label = `${section}[${index}]${connector?.name ? ` ("${connector.name}")` : ''}`;
      const manifest = manifests.find(element => element.id === connector?.type);
      if (!manifest) {
        errors.push(`${label}: unknown type "${connector?.type}"`);
        continue;
      }
      await check(label, () => validator.validateSettings(manifest.settings, connector.settings ?? {}));
      if (names.has(connector.name)) errors.push(`${label}: the name is used by another connector of this section`);
      names.add(connector.name);
    }
  }
  if (file.registration) {
    const registration = file.registration;
    await check('registration', () => validator.validate(registrationSchema, registration));
  }
  return errors;
};

/**
 * Writes the init file of a new OIBus in its data folder, for an installer: the file given (or the template) with the
 * options of the installer, checked. Nothing is written in a data folder that already has a configuration: OIBus would
 * not apply it.
 * @param source the init file to start from, null for the template
 * @returns whether the file was written
 * @throws InitFileError when the file is not valid
 */
export const prepareInitFile = async (
  dataFolder: string,
  source: string | null,
  options: OIBusInitConfig,
  validator: JoiValidator
): Promise<boolean> => {
  if (!isNewOIBus(dataFolder)) {
    return false;
  }
  const file = withInitOptions(source ? parseInitFile(await fs.readFile(source, 'utf8')) : createInitFileTemplate(), options);
  const errors = await checkInitFile(file, validator);
  if (errors.length > 0) {
    throw new InitFileError(errors);
  }
  const target = path.resolve(dataFolder, INIT_FILE_NAME);
  // It may hold the password of the account and the secrets of the connectors: for the user running OIBus only
  await fs.writeFile(target, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(target, 0o600);
  return true;
};

import type { Database } from 'better-sqlite3';

import type {
  AllowedAddress,
  AllowedDestination,
  AuthTokenDuration,
  StandardCertificateAuthorities,
  SyslogProtocol
} from '../../../shared/model/domain/engine.model';
import { DEFAULT_TRANSFORMATION_SETTINGS } from '../../../shared/model/domain/engine.model';
import type { LogLevel, LogRetention } from '../../../shared/model/domain/logs.model';
import { DEFAULT_LOG_RETENTION } from '../../../shared/model/domain/logs.model';
import type { ServerCertificateValidation } from '../../../shared/model/domain/server-identity.model';

import { version } from '../../../package.json';
import type { AuditEntityType } from '../../model/audit.model';
import type {
  EngineGeneralCommand,
  EngineLoggerCommand,
  EngineProxyCommand,
  EngineSettings,
  EngineSettingsCommand,
  EngineTransformationCommand,
  EngineWebServerCommand
} from '../../model/engine.model';
import type AuditService from '../../service/audit.service';
import { redactAuditSnapshots } from '../../service/audit.service';
import { generateRandomId } from '../../service/utils';

const ENGINES_TABLE = 'engines';

/** The values of the transformation_* columns, in their order in the queries */
const transformationValues = (transformation: EngineTransformationCommand): [number, number, number, number] => [
  transformation.largeFileSize,
  transformation.maxConcurrentLargeFiles,
  transformation.maxConcurrentCustomTransformers,
  transformation.customTransformerMemory
];

/** The values of the log_database_*_retention columns, in their order in the queries */
const retentionValues = (retention: LogRetention): [number, number, number, number] => [
  retention.error,
  retention.info,
  retention.debug,
  retention.trace
];

type EngineAuditSection = Extract<
  AuditEntityType,
  'engine_general' | 'engine_web_server' | 'engine_transformation' | 'engine_proxy_server' | 'engine_logging'
>;
const ALL_ENGINE_SECTIONS: Array<EngineAuditSection> = [
  'engine_general',
  'engine_web_server',
  'engine_transformation',
  'engine_proxy_server',
  'engine_logging'
];

/**
 * Each engine settings section is audited as its own entity, matching what users edit (engine name, web server,
 * proxy server and logging settings), so that the audit trail only shows the settings of the edited section.
 */
const ENGINE_SECTIONS: Record<
  EngineAuditSection,
  { extract: (settings: EngineSettings) => Record<string, unknown>; redact: (section: Record<string, unknown>) => Record<string, unknown> }
> = {
  engine_general: {
    extract: settings => ({ ...settings.general }),
    redact: section => section
  },
  engine_web_server: {
    extract: settings => ({ ...settings.webServer }),
    redact: section => section
  },
  engine_transformation: {
    extract: settings => ({ ...settings.transformation }),
    redact: section => section
  },
  engine_proxy_server: {
    extract: settings => ({ ...settings.proxyServer }),
    redact: section => ({
      ...section,
      password: '',
      forward: { ...(section.forward as EngineSettings['proxyServer']['forward']), password: '' }
    })
  },
  engine_logging: {
    // The audit and metrics retention durations are edited along with the logging settings
    extract: settings => ({
      ...settings.logger,
      auditRetentionDuration: settings.auditRetentionDuration,
      metricsRetentionDuration: settings.metricsRetentionDuration
    }),
    redact: section => ({ ...section, loki: { ...(section.loki as EngineSettings['logger']['loki']), password: '' } })
  }
};

export const DEFAULT_ENGINE_SETTINGS: Omit<
  EngineSettings,
  'id' | 'version' | 'launcherVersion' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
> = {
  auditRetentionDuration: 90,
  metricsRetentionDuration: 30,
  general: {
    name: 'OIBus',
    description: null,
    // A new OIBus trusts the certification authorities of the operating system too (the upgrade keeps the ones of Node.js)
    standardCertificateAuthorities: 'bundled-and-system'
  },
  webServer: {
    port: 2223,
    authTokenDuration: '7d',
    // A new OIBus serves HTTPS, with a self-signed certificate of the store generated at its first start
    https: {
      enabled: true,
      certificateId: null
    },
    strictTransportSecurity: false,
    allowedAddresses: [],
    contentEndpoint: {
      enabled: false,
      allowedAddresses: [],
      maxFileSize: 1024,
      maxContentSize: 20
    }
  },
  transformation: { ...DEFAULT_TRANSFORMATION_SETTINGS },
  proxyServer: {
    enabled: false,
    port: 9000,
    https: {
      enabled: false,
      certificateId: null
    },
    forward: {
      enabled: false,
      url: null,
      certificateValidation: 'standard',
      trustedCertificateId: null,
      username: null,
      password: null
    },
    username: null,
    password: null,
    allowedAddresses: [],
    allowedDestinations: []
  },
  logger: {
    console: {
      level: 'silent'
    },
    file: {
      level: 'info',
      maxFileSize: 50,
      numberOfFiles: 5
    },
    database: {
      level: 'info',
      retention: { ...DEFAULT_LOG_RETENTION }
    },
    loki: {
      level: 'silent',
      interval: 60,
      address: '',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      username: '',
      password: ''
    },
    oia: {
      level: 'silent',
      interval: 10
    },
    syslog: {
      level: 'silent',
      host: '',
      port: 514,
      protocol: 'udp4',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      clientCertificateId: null
    }
  }
};

/**
 * Repository used for Engine settings
 */
export default class EngineRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(
    database: Database,
    auditService: AuditService,
    launcherVersion: string,
    defaultPort = DEFAULT_ENGINE_SETTINGS.webServer.port,
    defaultName = DEFAULT_ENGINE_SETTINGS.general.name,
    defaultHttps = DEFAULT_ENGINE_SETTINGS.webServer.https.enabled
  ) {
    this.database = database;
    this.auditService = auditService;
    this.createDefault(
      {
        ...DEFAULT_ENGINE_SETTINGS,
        webServer: {
          ...DEFAULT_ENGINE_SETTINGS.webServer,
          port: defaultPort,
          https: { ...DEFAULT_ENGINE_SETTINGS.webServer.https, enabled: defaultHttps }
        },
        general: { ...DEFAULT_ENGINE_SETTINGS.general, name: defaultName }
      },
      launcherVersion
    );
  }

  get(): EngineSettings | null {
    const query =
      'SELECT id, name, description, standard_certificate_authorities, port, auth_token_duration, https_enabled, https_certificate_id, strict_transport_security, ' +
      'allowed_addresses, enable_content_endpoint, content_endpoint_allowed_addresses, content_endpoint_max_file_size, content_endpoint_max_content_size, ' +
      'transformation_large_file_size, transformation_max_concurrent_large_files, transformation_max_concurrent_custom_transformers, ' +
      'transformation_custom_transformer_memory, audit_retention_duration, metrics_retention_duration, oibus_version, ' +
      'oibus_launcher_version, proxy_enabled, proxy_port, proxy_https_enabled, proxy_https_certificate_id, ' +
      'forward_proxy_enabled, forward_proxy_url, forward_proxy_certificate_validation, forward_proxy_trusted_certificate_id, ' +
      'forward_proxy_username, forward_proxy_password, proxy_username, proxy_password, proxy_allowed_addresses, proxy_allowed_destinations, ' +
      'log_console_level, log_file_level, log_file_max_file_size, log_file_number_of_files, ' +
      'log_database_level, log_database_error_retention, log_database_info_retention, log_database_debug_retention, log_database_trace_retention, ' +
      'log_loki_level, log_loki_interval, log_loki_address, log_loki_certificate_validation, log_loki_trusted_certificate_id, ' +
      'log_loki_username, log_loki_password, ' +
      'log_oia_level, log_oia_interval, ' +
      'log_syslog_level, log_syslog_host, log_syslog_port, log_syslog_protocol, ' +
      'log_syslog_certificate_validation, log_syslog_trusted_certificate_id, log_syslog_client_certificate_id, ' +
      `created_by, updated_by, created_at, updated_at FROM ${ENGINES_TABLE};`;
    const results: Array<Record<string, string | number>> = this.database.prepare(query).all() as Array<Record<string, string | number>>;

    if (results.length > 0) {
      return this.toEngineSettings(results[0]);
    } else {
      return null;
    }
  }

  update(command: EngineSettingsCommand, updatedBy: string): void {
    const before = this.get();
    const query =
      `UPDATE ${ENGINES_TABLE} SET name = ?, description = ?, standard_certificate_authorities = ?, port = ?, auth_token_duration = ?, https_enabled = ?, ` +
      'https_certificate_id = ?, strict_transport_security = ?, allowed_addresses = ?, enable_content_endpoint = ?, ' +
      'content_endpoint_allowed_addresses = ?, content_endpoint_max_file_size = ?, content_endpoint_max_content_size = ?, ' +
      'transformation_large_file_size = ?, transformation_max_concurrent_large_files = ?, ' +
      'transformation_max_concurrent_custom_transformers = ?, transformation_custom_transformer_memory = ?, ' +
      'audit_retention_duration = ?, metrics_retention_duration = ?, proxy_enabled = ?, proxy_port = ?, ' +
      'proxy_https_enabled = ?, proxy_https_certificate_id = ?, forward_proxy_enabled = ?, forward_proxy_url = ?, ' +
      'forward_proxy_certificate_validation = ?, forward_proxy_trusted_certificate_id = ?, forward_proxy_username = ?, forward_proxy_password = ?, proxy_username = ?, proxy_password = ?, ' +
      'proxy_allowed_addresses = ?, proxy_allowed_destinations = ?, ' +
      'log_console_level = ?, ' +
      'log_file_level = ?, ' +
      'log_file_max_file_size = ?, ' +
      'log_file_number_of_files = ?, ' +
      'log_database_level = ?, ' +
      'log_database_error_retention = ?, log_database_info_retention = ?, log_database_debug_retention = ?, log_database_trace_retention = ?, ' +
      'log_loki_level = ?, ' +
      'log_loki_interval = ?, ' +
      'log_loki_address = ?, ' +
      'log_loki_certificate_validation = ?, log_loki_trusted_certificate_id = ?, ' +
      'log_loki_username = ?, ' +
      'log_loki_password = ?, ' +
      'log_oia_level = ?, ' +
      'log_oia_interval = ?, ' +
      'log_syslog_level = ?, ' +
      'log_syslog_host = ?, ' +
      'log_syslog_port = ?, ' +
      'log_syslog_protocol = ?, ' +
      'log_syslog_certificate_validation = ?, log_syslog_trusted_certificate_id = ?, log_syslog_client_certificate_id = ?, ' +
      `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${ENGINES_TABLE});`;

    this.database
      .prepare(query)
      .run(
        command.general.name,
        command.general.description,
        command.general.standardCertificateAuthorities,
        command.webServer.port,
        command.webServer.authTokenDuration,
        +command.webServer.https.enabled,
        command.webServer.https.certificateId,
        +command.webServer.strictTransportSecurity,
        JSON.stringify(command.webServer.allowedAddresses),
        +command.webServer.contentEndpoint.enabled,
        JSON.stringify(command.webServer.contentEndpoint.allowedAddresses),
        command.webServer.contentEndpoint.maxFileSize,
        command.webServer.contentEndpoint.maxContentSize,
        ...transformationValues(command.transformation),
        command.auditRetentionDuration,
        command.metricsRetentionDuration,
        +command.proxyServer.enabled,
        command.proxyServer.port,
        +command.proxyServer.https.enabled,
        command.proxyServer.https.certificateId,
        +command.proxyServer.forward.enabled,
        command.proxyServer.forward.url,
        command.proxyServer.forward.certificateValidation,
        command.proxyServer.forward.trustedCertificateId,
        command.proxyServer.forward.username,
        command.proxyServer.forward.password,
        command.proxyServer.username,
        command.proxyServer.password,
        JSON.stringify(command.proxyServer.allowedAddresses),
        JSON.stringify(command.proxyServer.allowedDestinations),
        command.logger.console.level,
        command.logger.file.level,
        command.logger.file.maxFileSize,
        command.logger.file.numberOfFiles,
        command.logger.database.level,
        ...retentionValues(command.logger.database.retention),
        command.logger.loki.level,
        command.logger.loki.interval,
        command.logger.loki.address,
        command.logger.loki.certificateValidation,
        command.logger.loki.trustedCertificateId,
        command.logger.loki.username,
        command.logger.loki.password,
        command.logger.oia.level,
        command.logger.oia.interval,
        command.logger.syslog.level,
        command.logger.syslog.host,
        command.logger.syslog.port,
        command.logger.syslog.protocol,
        command.logger.syslog.certificateValidation,
        command.logger.syslog.trustedCertificateId,
        command.logger.syslog.clientCertificateId,
        updatedBy
      );
    this.recordSectionChanges(before, this.get(), updatedBy, ALL_ENGINE_SECTIONS);
  }

  updateGeneral(command: EngineGeneralCommand, updatedBy: string): void {
    const before = this.get();
    const query =
      `UPDATE ${ENGINES_TABLE} SET name = ?, description = ?, standard_certificate_authorities = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${ENGINES_TABLE});`;
    this.database.prepare(query).run(command.name, command.description, command.standardCertificateAuthorities, updatedBy);
    this.recordSectionChanges(before, this.get(), updatedBy, ['engine_general']);
  }

  updateWebServer(command: EngineWebServerCommand, updatedBy: string): void {
    const before = this.get();
    const query =
      `UPDATE ${ENGINES_TABLE} SET port = ?, auth_token_duration = ?, https_enabled = ?, https_certificate_id = ?, ` +
      `strict_transport_security = ?, allowed_addresses = ?, enable_content_endpoint = ?, content_endpoint_allowed_addresses = ?, ` +
      `content_endpoint_max_file_size = ?, content_endpoint_max_content_size = ?, ` +
      `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${ENGINES_TABLE});`;
    this.database
      .prepare(query)
      .run(
        command.port,
        command.authTokenDuration,
        +command.https.enabled,
        command.https.certificateId,
        +command.strictTransportSecurity,
        JSON.stringify(command.allowedAddresses),
        +command.contentEndpoint.enabled,
        JSON.stringify(command.contentEndpoint.allowedAddresses),
        command.contentEndpoint.maxFileSize,
        command.contentEndpoint.maxContentSize,
        updatedBy
      );
    this.recordSectionChanges(before, this.get(), updatedBy, ['engine_web_server']);
  }

  updateTransformation(command: EngineTransformationCommand, updatedBy: string): void {
    const before = this.get();
    const query =
      `UPDATE ${ENGINES_TABLE} SET transformation_large_file_size = ?, transformation_max_concurrent_large_files = ?, ` +
      `transformation_max_concurrent_custom_transformers = ?, transformation_custom_transformer_memory = ?, ` +
      `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${ENGINES_TABLE});`;
    this.database.prepare(query).run(...transformationValues(command), updatedBy);
    this.recordSectionChanges(before, this.get(), updatedBy, ['engine_transformation']);
  }

  updateProxy(command: EngineProxyCommand, updatedBy: string): void {
    const before = this.get();
    const query =
      `UPDATE ${ENGINES_TABLE} SET proxy_enabled = ?, proxy_port = ?, proxy_https_enabled = ?, proxy_https_certificate_id = ?, ` +
      `forward_proxy_enabled = ?, forward_proxy_url = ?, forward_proxy_certificate_validation = ?, forward_proxy_trusted_certificate_id = ?, ` +
      `forward_proxy_username = ?, forward_proxy_password = ?, ` +
      `proxy_username = ?, proxy_password = ?, proxy_allowed_addresses = ?, proxy_allowed_destinations = ?, ` +
      `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${ENGINES_TABLE});`;
    this.database
      .prepare(query)
      .run(
        +command.enabled,
        command.port,
        +command.https.enabled,
        command.https.certificateId,
        +command.forward.enabled,
        command.forward.url,
        command.forward.certificateValidation,
        command.forward.trustedCertificateId,
        command.forward.username,
        command.forward.password,
        command.username,
        command.password,
        JSON.stringify(command.allowedAddresses),
        JSON.stringify(command.allowedDestinations),
        updatedBy
      );
    this.recordSectionChanges(before, this.get(), updatedBy, ['engine_proxy_server']);
  }

  updateLogger(command: EngineLoggerCommand, updatedBy: string): void {
    const before = this.get();
    const query =
      `UPDATE ${ENGINES_TABLE} SET ` +
      'audit_retention_duration = ?, ' +
      'metrics_retention_duration = ?, ' +
      'log_console_level = ?, ' +
      'log_file_level = ?, ' +
      'log_file_max_file_size = ?, ' +
      'log_file_number_of_files = ?, ' +
      'log_database_level = ?, ' +
      'log_database_error_retention = ?, log_database_info_retention = ?, log_database_debug_retention = ?, log_database_trace_retention = ?, ' +
      'log_syslog_level = ?, ' +
      'log_syslog_host = ?, ' +
      'log_syslog_port = ?, ' +
      'log_syslog_protocol = ?, ' +
      'log_syslog_certificate_validation = ?, log_syslog_trusted_certificate_id = ?, log_syslog_client_certificate_id = ?, ' +
      'log_loki_level = ?, ' +
      'log_loki_interval = ?, ' +
      'log_loki_address = ?, ' +
      'log_loki_certificate_validation = ?, log_loki_trusted_certificate_id = ?, ' +
      'log_loki_username = ?, ' +
      'log_loki_password = ?, ' +
      'log_oia_level = ?, ' +
      'log_oia_interval = ?, ' +
      `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${ENGINES_TABLE});`;
    this.database
      .prepare(query)
      .run(
        command.auditRetentionDuration,
        command.metricsRetentionDuration,
        command.console.level,
        command.file.level,
        command.file.maxFileSize,
        command.file.numberOfFiles,
        command.database.level,
        ...retentionValues(command.database.retention),
        command.syslog.level,
        command.syslog.host,
        command.syslog.port,
        command.syslog.protocol,
        command.syslog.certificateValidation,
        command.syslog.trustedCertificateId,
        command.syslog.clientCertificateId,
        command.loki.level,
        command.loki.interval,
        command.loki.address,
        command.loki.certificateValidation,
        command.loki.trustedCertificateId,
        command.loki.username,
        command.loki.password,
        command.oia.level,
        command.oia.interval,
        updatedBy
      );
    this.recordSectionChanges(before, this.get(), updatedBy, ['engine_logging']);
  }

  updateVersion(version: string, launcherVersion: string): void {
    const query = `UPDATE ${ENGINES_TABLE} SET oibus_version = ?, oibus_launcher_version = ? WHERE rowid=(SELECT MIN(rowid) FROM ${ENGINES_TABLE});`;
    this.database.prepare(query).run(version, launcherVersion);
  }

  protected createDefault(
    command: Omit<EngineSettings, 'id' | 'version' | 'launcherVersion' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'>,
    launcherVersion: string
  ): void {
    if (this.get()) {
      return;
    }

    const query =
      `INSERT INTO ${ENGINES_TABLE} (id, name, description, standard_certificate_authorities, oibus_version, oibus_launcher_version, port, auth_token_duration, https_enabled, ` +
      'https_certificate_id, strict_transport_security, allowed_addresses, enable_content_endpoint, content_endpoint_allowed_addresses, ' +
      'content_endpoint_max_file_size, content_endpoint_max_content_size, ' +
      'transformation_large_file_size, transformation_max_concurrent_large_files, transformation_max_concurrent_custom_transformers, ' +
      'transformation_custom_transformer_memory, audit_retention_duration, metrics_retention_duration, proxy_enabled, proxy_port, proxy_https_enabled, proxy_https_certificate_id, ' +
      'forward_proxy_enabled, forward_proxy_url, forward_proxy_certificate_validation, forward_proxy_trusted_certificate_id, ' +
      'forward_proxy_username, forward_proxy_password, proxy_username, proxy_password, proxy_allowed_addresses, proxy_allowed_destinations, ' +
      'log_console_level, log_file_level, log_file_max_file_size, log_file_number_of_files, log_database_level, ' +
      'log_database_error_retention, log_database_info_retention, log_database_debug_retention, log_database_trace_retention, log_loki_level, log_loki_interval, log_loki_address, ' +
      'log_loki_certificate_validation, log_loki_trusted_certificate_id, log_loki_username, log_loki_password, log_oia_level, log_oia_interval, ' +
      'log_syslog_level, log_syslog_host, log_syslog_port, log_syslog_protocol, ' +
      'log_syslog_certificate_validation, log_syslog_trusted_certificate_id, log_syslog_client_certificate_id, ' +
      `created_by, updated_by, created_at, updated_at) ` +
      `VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;
    this.database
      .prepare(query)
      .run(
        generateRandomId(),
        command.general.name,
        command.general.description,
        command.general.standardCertificateAuthorities,
        version,
        launcherVersion,
        command.webServer.port,
        command.webServer.authTokenDuration,
        +command.webServer.https.enabled,
        command.webServer.https.certificateId,
        +command.webServer.strictTransportSecurity,
        JSON.stringify(command.webServer.allowedAddresses),
        +command.webServer.contentEndpoint.enabled,
        JSON.stringify(command.webServer.contentEndpoint.allowedAddresses),
        command.webServer.contentEndpoint.maxFileSize,
        command.webServer.contentEndpoint.maxContentSize,
        ...transformationValues(command.transformation),
        command.auditRetentionDuration,
        command.metricsRetentionDuration,
        +command.proxyServer.enabled,
        command.proxyServer.port,
        +command.proxyServer.https.enabled,
        command.proxyServer.https.certificateId,
        +command.proxyServer.forward.enabled,
        command.proxyServer.forward.url,
        command.proxyServer.forward.certificateValidation,
        command.proxyServer.forward.trustedCertificateId,
        command.proxyServer.forward.username,
        command.proxyServer.forward.password,
        command.proxyServer.username,
        command.proxyServer.password,
        JSON.stringify(command.proxyServer.allowedAddresses),
        JSON.stringify(command.proxyServer.allowedDestinations),
        command.logger.console.level,
        command.logger.file.level,
        command.logger.file.maxFileSize,
        command.logger.file.numberOfFiles,
        command.logger.database.level,
        ...retentionValues(command.logger.database.retention),
        command.logger.loki.level,
        command.logger.loki.interval,
        command.logger.loki.address,
        command.logger.loki.certificateValidation,
        command.logger.loki.trustedCertificateId,
        command.logger.loki.username,
        command.logger.loki.password,
        command.logger.oia.level,
        command.logger.oia.interval,
        command.logger.syslog.level,
        command.logger.syslog.host,
        command.logger.syslog.port,
        command.logger.syslog.protocol,
        command.logger.syslog.certificateValidation,
        command.logger.syslog.trustedCertificateId,
        command.logger.syslog.clientCertificateId,
        'system',
        'system'
      );
  }

  /**
   * Returns a shallow-enough copy of the engine settings with password fields redacted, mirroring
   * toEngineSettingsDTO in oibus.service.ts (which blanks proxyServer.password,
   * proxyServer.forward.password and logger.loki.password before exposing settings to the frontend),
   * so real secrets never end up persisted in the audit trail.
   */
  /**
   * Record an audit log entry for each given engine settings section that changed
   */
  private recordSectionChanges(
    before: EngineSettings | null,
    after: EngineSettings | null,
    updatedBy: string,
    sections: Array<EngineAuditSection>
  ): void {
    if (!before || !after) return;
    for (const section of sections) {
      const { extract, redact } = ENGINE_SECTIONS[section];
      const previousSection = extract(before);
      const newSection = extract(after);
      if (JSON.stringify(previousSection) === JSON.stringify(newSection)) continue;
      const [previousState, newState] = redactAuditSnapshots(previousSection, newSection, redact);
      this.auditService.record(section, after.id, 'UPDATE', previousState, newState, updatedBy);
    }
  }

  private toEngineSettings(result: Record<string, string | number>): EngineSettings {
    return {
      id: result.id as string,
      version: result.oibus_version as string,
      launcherVersion: result.oibus_launcher_version as string,
      auditRetentionDuration: (result.audit_retention_duration as number | null) ?? null,
      metricsRetentionDuration: (result.metrics_retention_duration as number | null) ?? null,
      general: {
        name: result.name as string,
        description: result.description as string | null,
        standardCertificateAuthorities: result.standard_certificate_authorities as StandardCertificateAuthorities
      },
      webServer: {
        port: result.port as number,
        authTokenDuration: result.auth_token_duration as AuthTokenDuration,
        https: {
          enabled: Boolean(result.https_enabled),
          certificateId: (result.https_certificate_id as string) || null
        },
        strictTransportSecurity: Boolean(result.strict_transport_security),
        allowedAddresses: JSON.parse(result.allowed_addresses as string) as Array<AllowedAddress>,
        contentEndpoint: {
          enabled: Boolean(result.enable_content_endpoint),
          allowedAddresses: JSON.parse(result.content_endpoint_allowed_addresses as string) as Array<AllowedAddress>,
          maxFileSize: result.content_endpoint_max_file_size as number,
          maxContentSize: result.content_endpoint_max_content_size as number
        }
      },
      transformation: {
        largeFileSize: result.transformation_large_file_size as number,
        maxConcurrentLargeFiles: result.transformation_max_concurrent_large_files as number,
        maxConcurrentCustomTransformers: result.transformation_max_concurrent_custom_transformers as number,
        customTransformerMemory: result.transformation_custom_transformer_memory as number
      },
      proxyServer: {
        enabled: Boolean(result.proxy_enabled),
        port: result.proxy_port as number,
        https: {
          enabled: Boolean(result.proxy_https_enabled),
          certificateId: (result.proxy_https_certificate_id as string) || null
        },
        forward: {
          enabled: Boolean(result.forward_proxy_enabled),
          url: (result.forward_proxy_url as string) || null,
          certificateValidation: result.forward_proxy_certificate_validation as ServerCertificateValidation,
          trustedCertificateId: (result.forward_proxy_trusted_certificate_id as string) || null,
          username: (result.forward_proxy_username as string) || null,
          password: (result.forward_proxy_password as string) || null
        },
        username: (result.proxy_username as string) || null,
        password: (result.proxy_password as string) || null,
        allowedAddresses: JSON.parse(result.proxy_allowed_addresses as string) as Array<AllowedAddress>,
        allowedDestinations: JSON.parse(result.proxy_allowed_destinations as string) as Array<AllowedDestination>
      },
      createdBy: result.created_by as string,
      updatedBy: result.updated_by as string,
      createdAt: result.created_at as string,
      updatedAt: result.updated_at as string,
      logger: {
        console: {
          level: result.log_console_level as LogLevel
        },
        file: {
          level: result.log_file_level as LogLevel,
          maxFileSize: result.log_file_max_file_size as number,
          numberOfFiles: result.log_file_number_of_files as number
        },
        database: {
          level: result.log_database_level as LogLevel,
          retention: {
            error: result.log_database_error_retention as number,
            info: result.log_database_info_retention as number,
            debug: result.log_database_debug_retention as number,
            trace: result.log_database_trace_retention as number
          }
        },
        loki: {
          level: result.log_loki_level as LogLevel,
          interval: result.log_loki_interval as number,
          address: result.log_loki_address as string,
          certificateValidation: result.log_loki_certificate_validation as ServerCertificateValidation,
          trustedCertificateId: (result.log_loki_trusted_certificate_id as string) || null,
          username: result.log_loki_username as string,
          password: result.log_loki_password as string
        },
        oia: {
          level: result.log_oia_level as LogLevel,
          interval: result.log_oia_interval as number
        },
        syslog: {
          level: result.log_syslog_level as LogLevel,
          host: result.log_syslog_host as string,
          port: result.log_syslog_port as number,
          protocol: result.log_syslog_protocol as SyslogProtocol,
          certificateValidation: result.log_syslog_certificate_validation as ServerCertificateValidation,
          trustedCertificateId: (result.log_syslog_trusted_certificate_id as string) || null,
          clientCertificateId: (result.log_syslog_client_certificate_id as string) || null
        }
      }
    };
  }
}

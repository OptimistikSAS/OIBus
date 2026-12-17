import type { SouthItemSettings } from '../../shared/model/connector/south-settings.model';
import type {
  AllowedAddress,
  AllowedDestination,
  AuthTokenDuration,
  ContentEndpointSettings,
  EngineTransformationSettings,
  StandardCertificateAuthorities,
  SyslogProtocol,
  WebServerHttpsSettings
} from '../../shared/model/domain/engine.model';
import type { LogLevel, LogRetention } from '../../shared/model/domain/logs.model';
import type { ServerCertificateValidation } from '../../shared/model/domain/server-identity.model';

import type { HistoryQueryItemEntity } from './histor-query.model';
import type { SouthConnectorItemEntity } from './south-connector.model';
import type { BaseEntity, Instant } from './types';

export interface EngineSettings extends BaseEntity {
  version: string;
  launcherVersion: string;
  auditRetentionDuration: number | null;
  metricsRetentionDuration: number | null;
  general: {
    name: string;
    description: string | null;
    /** The certification authorities the standard validation of the certificate of a server trusts */
    standardCertificateAuthorities: StandardCertificateAuthorities;
  };
  webServer: {
    port: number;
    authTokenDuration: AuthTokenDuration;
    https: WebServerHttpsSettings;
    /** Whether the web server sends `Strict-Transport-Security`, while it serves HTTPS with a certificate not self-signed */
    strictTransportSecurity: boolean;
    allowedAddresses: Array<AllowedAddress>;
    contentEndpoint: ContentEndpointSettings;
  };
  transformation: EngineTransformationSettings;
  proxyServer: {
    enabled: boolean;
    port: number | null;
    username: string | null;
    password: string | null;
    https: WebServerHttpsSettings;
    forward: {
      enabled: boolean;
      url: string | null;
      certificateValidation: ServerCertificateValidation;
      trustedCertificateId: string | null;
      username: string | null;
      password: string | null;
    };
    allowedAddresses: Array<AllowedAddress>;
    allowedDestinations: Array<AllowedDestination>;
  };
  logger: {
    console: {
      level: LogLevel;
    };
    file: {
      level: LogLevel;
      maxFileSize: number;
      numberOfFiles: number;
    };
    database: {
      level: LogLevel;
      retention: LogRetention;
    };
    loki: {
      level: LogLevel;
      interval: number;
      address: string;
      /** How the certificate of an `https://` Loki server is validated */
      certificateValidation: ServerCertificateValidation;
      /** The trusted certificate of the store it is validated against, with the `trusted` validation */
      trustedCertificateId: string | null;
      username: string;
      password: string;
    };
    oia: {
      level: LogLevel;
      interval: number;
    };
    syslog: {
      level: LogLevel;
      host: string;
      port: number;
      protocol: SyslogProtocol;
      /** How the certificate of the syslog server is validated, with the `tls` protocol */
      certificateValidation: ServerCertificateValidation;
      /** The trusted certificate of the store it is validated against, with the `trusted` validation */
      trustedCertificateId: string | null;
      /** The certificate of the store OIBus presents to the syslog server (mutual TLS), `null` for none */
      clientCertificateId: string | null;
    };
  };
}

/*
 * What the engine repository persists for each settings section. Built by OIBusService from the API commands:
 * secrets are already encrypted (hashed for the proxy password) or carried over from the current settings, and
 * values the API lets callers omit are explicit nulls.
 */
export type EngineGeneralCommand = EngineSettings['general'];

export type EngineWebServerCommand = EngineSettings['webServer'];

export type EngineProxyCommand = EngineSettings['proxyServer'];

export type EngineTransformationCommand = EngineSettings['transformation'];

export interface EngineLoggerCommand {
  auditRetentionDuration: number | null;
  metricsRetentionDuration: number | null;
  console: { level: LogLevel };
  file: { level: LogLevel; maxFileSize: number; numberOfFiles: number };
  database: { level: LogLevel; retention: LogRetention };
  loki: {
    level: LogLevel;
    interval: number;
    address: string | null;
    certificateValidation: ServerCertificateValidation;
    trustedCertificateId: string | null;
    username: string | null;
    password: string | null;
  };
  oia: { level: LogLevel; interval: number };
  syslog: {
    level: LogLevel;
    host: string | null;
    port: number;
    protocol: SyslogProtocol;
    certificateValidation: ServerCertificateValidation;
    trustedCertificateId: string | null;
    clientCertificateId: string | null;
  };
}

export interface EngineSettingsCommand {
  auditRetentionDuration: number | null;
  metricsRetentionDuration: number | null;
  general: EngineGeneralCommand;
  webServer: EngineWebServerCommand;
  transformation: EngineTransformationCommand;
  proxyServer: EngineProxyCommand;
  logger: Omit<EngineLoggerCommand, 'auditRetentionDuration' | 'metricsRetentionDuration'>;
}

export class OIBusError extends Error {
  readonly _isOIBusError = true;
  readonly forceRetry: boolean;

  constructor(message: string, forceRetry: boolean) {
    super(message);
    this.forceRetry = forceRetry;
  }
}

export interface CacheSize {
  cache: number;
  error: number;
  archive: number;
}

export const METADATA_FOLDER = 'metadata';
export const CONTENT_FOLDER = 'content';

export interface CacheMetadataSourceOriginSouth {
  source: 'south';

  /**
   * True for content retrieved by a history query: `southId` and `southName` are then the ones of the history query
   */
  historyQuery?: boolean;

  /**
   * Datetime in iso format when the query has been triggered
   * @example "2023-01-01T00:00:00Z"
   */
  queryTime: Instant;

  /**
   * Start of the history query interval this content was retrieved from, if any (null for
   * subscription-based or direct-query content, which aren't bound to a time window).
   * @example "2023-01-01T00:00:00Z"
   */
  queryStartTime?: Instant | null;

  /**
   * End of the history query interval this content was retrieved from, if any.
   * @example "2023-01-01T01:00:00Z"
   */
  queryEndTime?: Instant | null;

  /**
   * ID of the south connector at the source of the data
   */
  southId: string;

  /**
   * Name of the south connector at the source of the data, substituted for `@ConnectorName` in
   * transformer filename patterns.
   */
  southName: string;

  /**
   * The items at the source of the data
   */
  items: Array<SouthConnectorItemEntity<SouthItemSettings>> | Array<HistoryQueryItemEntity<SouthItemSettings>>;
}

export interface CacheMetadataSourceOriginOIAnalytics {
  source: 'oianalytics-setpoints';
}

export interface CacheMetadataSourceOriginAPI {
  source: 'oibus-api';
  dataSourceId: string;
}

export interface CacheMetadataSourceOriginTest {
  source: 'test';
}

export type CacheMetadataSource =
  CacheMetadataSourceOriginSouth | CacheMetadataSourceOriginOIAnalytics | CacheMetadataSourceOriginAPI | CacheMetadataSourceOriginTest;

/**
 * What a server of OIBus (its web server or its proxy server) serves since it started listening: HTTP, or HTTPS with a
 * certificate of the store, self-signed or not. Recorded with the credentials the server loaded, which it keeps until it
 * restarts, even when the certificate is replaced in the store meanwhile
 */
export type ServedProtocol = { protocol: 'http' } | { protocol: 'https'; certificateId: string; selfSigned: boolean };

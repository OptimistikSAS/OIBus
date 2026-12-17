import type { BaseEntity, Instant } from '../common/types';
import type { ProxySettings } from '../connector/proxy.model';
import type {
  AllowedAddress,
  AllowedDestination,
  AuthTokenDuration,
  CommandPermission,
  ContentEndpointSettings,
  EngineTransformationSettings,
  RegistrationCommandPermissions,
  RegistrationStatus,
  StandardCertificateAuthorities,
  SyslogProtocol,
  WebServerHttpsSettings,
  WebServerProtocol
} from '../domain/engine.model';
import type { LogLevel, LogRetention } from '../domain/logs.model';
import type { ServerCertificateValidation } from '../domain/server-identity.model';
import type { ServerTrustCommandDTO } from './server-identity.model';

/**
 * Engine settings Data Transfer Object.
 * Represents the configuration settings for the engine.
 */
export interface EngineSettingsDTO extends BaseEntity {
  /**
   * The version of the engine.
   * @example "3.7.0"
   */
  version: string;

  /**
   * The version of the launcher.
   * @example "3.7.0"
   */
  launcherVersion: string;

  /**
   * Number of days audit log entries are kept before being pruned. `null` (or 0) means audit logs
   * are kept forever.
   * @example 90
   */
  auditRetentionDuration: number | null;

  /**
   * Number of days the metrics history (engine metrics, log counts, connector throughput and cache sizes) is kept
   * before being pruned. `null` (or 0) means the metrics history is kept forever.
   * @example 30
   */
  metricsRetentionDuration: number | null;

  /**
   * General engine settings.
   */
  general: {
    /**
     * The name of the engine.
     * @example "OIBus OT"
     */
    name: string;

    /**
     * An optional free-text description of the engine.
     * @example "Collects the data of the production lines of plant A"
     */
    description: string | null;

    /**
     * The certification authorities the standard validation of the certificate of a server trusts: `bundled`, the ones
     * bundled with Node.js, or `bundled-and-system`, these and the ones the operating system trusts (Windows certificate
     * store, macOS keychains, `/etc/ssl/certs` on Linux). The trusted certificate validation does not use them.
     * @example "bundled-and-system"
     */
    standardCertificateAuthorities: StandardCertificateAuthorities;
  };

  /**
   * Web server settings.
   */
  webServer: {
    /**
     * The port on which the engine listens.
     * @example 2223
     */
    port: number;

    /**
     * The lifetime of an authentication token. One of AUTH_TOKEN_DURATIONS (jsonwebtoken `ms`-style duration string).
     * @example "7d"
     */
    authTokenDuration: AuthTokenDuration;

    /**
     * HTTPS settings.
     */
    https: WebServerHttpsSettings;

    /**
     * Whether the web server sends the `Strict-Transport-Security` header, telling browsers to reach its host name only
     * with HTTPS for a year. Only sent while the web server serves HTTPS with a certificate which is not self-signed.
     * @example false
     */
    strictTransportSecurity: boolean;

    /**
     * The remote addresses allowed to reach the web interface and the API (the content endpoints excepted). Local
     * connections are always allowed.
     */
    allowedAddresses: Array<AllowedAddress>;

    /**
     * The content endpoints (`/api/content`), through which external systems push data to the North connectors.
     */
    contentEndpoint: ContentEndpointSettings;
  };

  /**
   * The memory and concurrency limits of the transformations, shared by every North and history query.
   */
  transformation: EngineTransformationSettings;

  /**
   * Proxy server settings.
   */
  proxyServer: {
    /**
     * Whether the proxy is enabled.
     * @example false
     */
    enabled: boolean;

    /**
     * The port for the proxy, if enabled.
     * @example 9000
     */
    port: number | null;

    /**
     * HTTPS settings: whether the proxy server serves HTTPS, with a certificate of the store, instead of HTTP.
     */
    https: WebServerHttpsSettings;

    /**
     * Upstream forward proxy settings.
     */
    forward: {
      /**
       * Whether forwarding to an upstream proxy is enabled.
       * @example false
       */
      enabled: boolean;

      /**
       * The URL of the upstream proxy to forward requests through.
       * @example null
       */
      url: string | null;

      /**
       * How the certificate of an `https://` upstream proxy is validated: `standard` (the public certification authorities),
       * or `trusted` (against `trustedCertificateId`).
       * @example "standard"
       */
      certificateValidation: ServerCertificateValidation;

      /**
       * The id of the trusted certificate of the store the certificate of the upstream proxy is validated against (a
       * certification authority, or the certificate of the proxy itself), with the `trusted` validation.
       * @example null
       */
      trustedCertificateId: string | null;

      /**
       * The username for upstream proxy authentication.
       * @example null
       */
      username: string | null;

      /**
       * The password for upstream proxy authentication.
       * @example null
       */
      password: string | null;
    };

    /**
     * The username clients must use to authenticate with this proxy server. A proxy server cannot be enabled without
     * one: null only on a proxy server enabled without authentication before it was required, which accepts every client
     * until its settings are saved again.
     * @example null
     */
    username: string | null;

    /**
     * The password clients must use to authenticate with this proxy server.
     * @example null
     */
    password: string | null;

    /**
     * The remote addresses allowed to use the proxy server. Local connections are always allowed.
     */
    allowedAddresses: Array<AllowedAddress>;

    /**
     * The destinations the proxy server forwards requests to: it refuses the requests to any other one (403), and every
     * request when there is none.
     */
    allowedDestinations: Array<AllowedDestination>;
  };

  /**
   * Logging parameters for different outputs.
   */
  logger: {
    /**
     * Console logging configuration.
     */
    console: {
      /**
       * The log level for console output.
       */
      level: LogLevel;
    };

    /**
     * File logging configuration.
     */
    file: {
      /**
       * The log level for file output.
       */
      level: LogLevel;

      /**
       * The maximum size of a log file in bytes.
       * @example 10485760
       */
      maxFileSize: number;

      /**
       * The number of log files to keep.
       * @example 5
       */
      numberOfFiles: number;
    };

    /**
     * Database logging configuration.
     */
    database: {
      /**
       * The log level for database output.
       */
      level: LogLevel;

      /**
       * How long the logs are kept, in days, by level.
       */
      retention: LogRetention;
    };

    /**
     * Loki logging configuration.
     */
    loki: {
      /**
       * The log level for Loki output.
       */
      level: LogLevel;

      /**
       * The interval in seconds for sending logs to Loki.
       * @example 60
       */
      interval: number;

      /**
       * The address of the Loki server.
       * @example "http://loki:3100"
       */
      address: string;

      /**
       * How the certificate of an `https://` Loki server is validated: `standard` (the public certification authorities), or
       * `trusted` (against `trustedCertificateId`).
       * @example "standard"
       */
      certificateValidation: ServerCertificateValidation;

      /**
       * The id of the trusted certificate of the store the certificate of the Loki server is validated against (a
       * certification authority, or the certificate of the server itself), with the `trusted` validation.
       * @example null
       */
      trustedCertificateId: string | null;

      /**
       * The username for Loki authentication.
       * @example "user"
       */
      username: string;

      /**
       * The password for Loki authentication.
       * @example "pass"
       */
      password: string;
    };

    /**
     * OIA logging configuration.
     */
    oia: {
      /**
       * The log level for OIA output.
       */
      level: LogLevel;

      /**
       * The interval in seconds for sending logs to OIA.
       * @example 60
       */
      interval: number;
    };

    /**
     * Syslog logging configuration.
     */
    syslog: {
      /**
       * The log level for syslog output.
       */
      level: LogLevel;

      /**
       * The hostname or IP of the syslog server. Empty string disables the transport.
       * @example "syslog.example.com"
       */
      host: string;

      /**
       * The port of the syslog server.
       * @example 514
       */
      port: number;

      /**
       * The transport protocol: `udp4` or `tcp` (in clear), or `tls` (RFC 5425, usually on port 6514).
       * @example "tls"
       */
      protocol: SyslogProtocol;

      /**
       * How the certificate of the syslog server is validated with the `tls` protocol: `standard` (the public certification
       * authorities), or `trusted` (against `trustedCertificateId`).
       * @example "standard"
       */
      certificateValidation: ServerCertificateValidation;

      /**
       * The id of the trusted certificate of the store the certificate of the syslog server is validated against (a
       * certification authority, or the certificate of the server itself), with the `trusted` validation.
       * @example null
       */
      trustedCertificateId: string | null;

      /**
       * The id of the certificate of the store OIBus presents to a syslog server requiring a client certificate (mutual TLS),
       * with the `tls` protocol: `null` to present none.
       * @example null
       */
      clientCertificateId: string | null;
    };
  };
}

/**
 * Registration settings Data Transfer Object.
 * Represents the registration settings for the engine.
 */
export interface RegistrationSettingsDTO extends BaseEntity {
  /**
   * The host URL for registration.
   * @example "https://registration.example.com"
   */
  host: string;

  /**
   * The activation code for registration.
   * @example "ABC123"
   */
  activationCode: string | null;

  /**
   * The current registration status.
   * @example "REGISTERED"
   */
  status: RegistrationStatus;

  /**
   * The date and time when the activation occurred.
   * @example "2023-01-01T00:00:00Z"
   */
  activationDate: Instant;

  /**
   * The date and time when the activation expires.
   * @example "2024-01-01T00:00:00Z"
   */
  activationExpirationDate?: Instant;

  /**
   * The URL to check registration status.
   * @example "https://instant.oianalytics.com/check"
   */
  checkUrl: string | null;

  /**
   * The proxy the requests to OIAnalytics go through, its password left empty.
   */
  proxy: ProxySettings;

  /**
   * Whether to use an API Gateway
   * @example false
   */
  useApiGateway: boolean;

  /**
   * The header key for the API gateway
   * @example null
   */
  apiGatewayHeaderKey: string | null;

  /**
   * The base endpoint used by the API gateway
   * @example /oianalytics
   */
  apiGatewayBaseEndpoint: string | null;

  /**
   * How the certificate of OIAnalytics is validated: `standard` (the public certification authorities), or `trusted`
   * (against `trustedCertificateId`).
   * @example "standard"
   */
  certificateValidation: ServerCertificateValidation;

  /**
   * The id of the trusted certificate of the store the certificate of OIAnalytics is validated against (a certification
   * authority, or the certificate of OIAnalytics itself), with the `trusted` validation.
   * @example null
   */
  trustedCertificateId: string | null;

  /**
   * The interval in seconds for refreshing commands.
   * @example 60
   */
  commandRefreshInterval: number;

  /**
   * The interval in seconds for retrying commands.
   * @example 10
   */
  commandRetryInterval: number;

  /**
   * The interval in seconds for retrying messages.
   * @example 10
   */
  messageRetryInterval: number;

  /**
   * The permissions granted to OIAnalytics. A permission whose commands are only partly allowed is revoked.
   */
  commandPermissions: RegistrationCommandPermissions;

  /**
   * The permissions whose commands are only partly allowed, which happens when an update changes the permission a command
   * requires. Saving them applies their value to all their commands.
   * @example []
   */
  partialCommandPermissions: Array<CommandPermission>;
}

/**
 * Registration settings command DTO.
 * Used as the request body for updating registration settings.
 */
export interface RegistrationSettingsCommandDTO {
  /**
   * The host URL for registration.
   * @example "https://instance.oianalytics.com"
   */
  host: string;

  /**
   * The proxy the requests to OIAnalytics go through: the settings left out (as the ones that do not apply, see
   * `getApplicableProxyKeys`) keep their saved value, and the password left empty keeps the saved one.
   */
  proxy: ProxySettings;

  /**
   * Whether to use an API Gateway
   * @example false
   */
  useApiGateway: boolean;

  /**
   * The header key for the API gateway
   * @example null
   */
  apiGatewayHeaderKey: string | null;

  /**
   * The header value (a secret) used for the API gateway
   * @example null
   */
  apiGatewayHeaderValue: string | null;

  /**
   * The base endpoint used by the API gateway
   * @example /oianalytics
   */
  apiGatewayBaseEndpoint: string | null;

  /**
   * How the certificate of OIAnalytics is validated: `standard` (the public certification authorities), or `trusted`
   * (against `trustedCertificateId`).
   * @example "standard"
   */
  certificateValidation: ServerCertificateValidation;

  /**
   * The id of the trusted certificate of the store the certificate of OIAnalytics is validated against (a certification
   * authority, or the certificate of OIAnalytics itself), with the `trusted` validation.
   * @example null
   */
  trustedCertificateId: string | null;

  /**
   * The identity of OIAnalytics trusted in the form of the registration, after a connection test: its certificate is added to
   * the certificate store as a trusted certificate, and selected (`trustedCertificateId`). Nothing is trusted when omitted.
   */
  serverTrust?: ServerTrustCommandDTO;

  /**
   * The interval in seconds for refreshing commands.
   * @example 60
   */
  commandRefreshInterval: number;

  /**
   * The interval in seconds for retrying commands.
   * @example 10
   */
  commandRetryInterval: number;

  /**
   * The interval in seconds for retrying messages.
   * @example 10
   */
  messageRetryInterval: number;

  /**
   * Permissions for various commands.
   */
  commandPermissions: RegistrationCommandPermissions;
}

/**
 * Engine settings command Data Transfer Object.
 * Used as the request body for updating engine settings.
 */
export interface EngineSettingsCommandDTO {
  general: EngineGeneralCommandDTO;

  webServer: EngineWebServerCommandDTO;

  /**
   * The memory and concurrency limits of the transformations.
   */
  transformation: EngineTransformationCommandDTO;

  proxyServer: EngineProxyCommandDTO;

  logger: EngineLoggerCommandDTO;

  /**
   * Number of days audit log entries are kept before being pruned. `null` (or 0) means audit logs
   * are kept forever.
   * @example 90
   */
  auditRetentionDuration: number | null;

  /**
   * Number of days the metrics history (engine metrics, log counts, connector throughput and cache sizes) is kept
   * before being pruned. `null` (or 0) means the metrics history is kept forever.
   * @example 30
   */
  metricsRetentionDuration: number | null;
}

/**
 * Engine general settings command Data Transfer Object.
 * Used as the request body for updating only the engine name, description and standard certificate authorities.
 */
export interface EngineGeneralCommandDTO {
  /**
   * The name of the engine.
   * @example "OIBus OT"
   */
  name: string;

  /**
   * An optional free-text description of the engine.
   * @example "Collects the data of the production lines of plant A"
   */
  description: string | null;

  /**
   * The certification authorities the standard validation of the certificate of a server trusts: `bundled`, the ones
   * bundled with Node.js, or `bundled-and-system`, these and the ones the operating system trusts. Unchanged when omitted.
   * @example "bundled-and-system"
   */
  standardCertificateAuthorities?: StandardCertificateAuthorities;
}

/**
 * Engine transformation command Data Transfer Object.
 * Used as the request body for updating only the memory and concurrency limits of the transformations (see
 * `EngineTransformationSettings`).
 */
export interface EngineTransformationCommandDTO {
  /**
   * The size from which a file on disk is a large file for the custom transformers, in MiB.
   * @example 16
   */
  largeFileSize: number;

  /**
   * The most large files transformed at once by custom transformers, in all the Norths and history queries.
   * @example 2
   */
  maxConcurrentLargeFiles: number;

  /**
   * The most custom transformers running at once, by all the Norths and history queries.
   * @example 3
   */
  maxConcurrentCustomTransformers: number;

  /**
   * The memory of the sandbox of a custom transformer run, in MiB. It must be at least twice the largest content a custom
   * transformer accepts (`maxInputSize`).
   * @example 256
   */
  customTransformerMemory: number;
}

/**
 * Engine web server command Data Transfer Object.
 * Used as the request body for updating only the web server port, authentication token duration, HTTPS, allowed addresses
 * and content endpoint settings.
 */
export interface EngineWebServerCommandDTO {
  /**
   * The port on which the engine listens.
   * @example 8080
   */
  port: number;

  /**
   * The lifetime of an authentication token. One of AUTH_TOKEN_DURATIONS (jsonwebtoken `ms`-style duration string).
   * @example "7d"
   */
  authTokenDuration: AuthTokenDuration;

  /**
   * HTTPS settings. When omitted (callers predating HTTPS support), the current ones are kept.
   */
  https?: WebServerHttpsSettings;

  /**
   * Whether the web server sends the `Strict-Transport-Security` header, telling browsers to reach its host name only with
   * HTTPS for a year. Only sent while the web server serves HTTPS with a certificate which is not self-signed. When omitted
   * (callers predating this setting), the current value is kept.
   * @example false
   */
  strictTransportSecurity?: boolean;

  /**
   * The remote addresses allowed to reach the web interface and the API (the content endpoints excepted). When omitted
   * (callers predating this setting), the current ones are kept.
   */
  allowedAddresses?: Array<AllowedAddress>;

  /**
   * The content endpoints settings. When omitted (callers predating this setting), the current ones are kept.
   */
  contentEndpoint?: ContentEndpointCommandDTO;
}

/**
 * The content endpoint settings of the engine web server command.
 */
export interface ContentEndpointCommandDTO {
  /**
   * Whether the content endpoints accept data.
   * @example false
   */
  enabled: boolean;

  /**
   * The remote addresses allowed to push data. They are checked instead of the ones of the web server.
   */
  allowedAddresses: Array<AllowedAddress>;

  /**
   * The largest file accepted by `POST /api/content/file`, in MiB, from 1 to 1048576 (1 TiB). When omitted (callers
   * predating this setting), the current one is kept.
   * @example 1024
   */
  maxFileSize?: number;

  /**
   * The largest JSON body accepted by `POST /api/content/content`, in MiB, from 1 to 256. When omitted (callers predating
   * this setting), the current one is kept.
   * @example 20
   */
  maxContentSize?: number;
}

/**
 * Engine proxy command Data Transfer Object.
 * Used as the request body for updating only the proxy settings.
 */
export interface EngineProxyCommandDTO {
  /**
   * Whether the proxy is enabled.
   * @example false
   */
  enabled: boolean;

  /**
   * The port for the proxy, if enabled.
   * @example 9000
   */
  port?: number | null;

  /**
   * HTTPS settings: whether the proxy server serves HTTPS, with a certificate of the store, instead of HTTP. When omitted
   * (callers predating this setting), the current ones are kept.
   */
  https?: WebServerHttpsSettings;

  /**
   * The username clients must use to authenticate with the proxy server, required to enable it.
   * @example null
   */
  username?: string | null;

  /**
   * The password clients must use to authenticate with the proxy server, required to enable it when none is saved: left
   * empty, the saved one is kept.
   * @example null
   */
  password?: string | null;

  /**
   * Upstream forward proxy settings.
   */
  forward?: {
    /**
     * Whether forwarding to an upstream proxy is enabled.
     * @example false
     */
    enabled: boolean;

    /**
     * The URL of the upstream proxy to forward requests through.
     * @example null
     */
    url?: string | null;

    /**
     * How the certificate of an `https://` upstream proxy is validated: `standard` (the public certification authorities), or
     * `trusted` (against `trustedCertificateId`). When omitted (callers predating this setting), the current one is kept.
     * @example "standard"
     */
    certificateValidation?: ServerCertificateValidation;

    /**
     * The id of the trusted certificate of the store the certificate of the upstream proxy is validated against, with the
     * `trusted` validation. When omitted (callers predating this setting), the current one is kept.
     * @example null
     */
    trustedCertificateId?: string | null;

    /**
     * The identity of the upstream proxy trusted in the form, after a connection test: its certificate is added to the
     * certificate store as a trusted certificate, and selected (`trustedCertificateId`). Nothing is trusted when omitted.
     */
    serverTrust?: ServerTrustCommandDTO;

    /**
     * The username for upstream proxy authentication.
     * @example null
     */
    username?: string | null;

    /**
     * The password for upstream proxy authentication.
     * @example null
     */
    password?: string | null;
  };

  /**
   * The remote addresses allowed to use the proxy server. When omitted (callers predating this setting), the current ones
   * are kept.
   */
  allowedAddresses?: Array<AllowedAddress>;

  /**
   * The destinations the proxy server forwards requests to, at least one to enable it. When omitted (callers predating
   * this setting), the current ones are kept.
   */
  allowedDestinations?: Array<AllowedDestination>;
}

/**
 * Engine logger command Data Transfer Object.
 * Used as the request body for updating only the logging parameters.
 * The log category objects are top-level (no wrapper key).
 */
export interface EngineLoggerCommandDTO {
  /**
   * Number of days audit log entries are kept before being pruned. `null` (or 0) means audit logs
   * are kept forever.
   * @example 90
   */
  auditRetentionDuration: number | null;

  /**
   * Number of days the metrics history (engine metrics, log counts, connector throughput and cache sizes) is kept
   * before being pruned. `null` (or 0) means the metrics history is kept forever.
   * @example 30
   */
  metricsRetentionDuration: number | null;

  /**
   * Console logging configuration.
   */
  console: {
    /**
     * The log level for console output.
     * @example "info"
     */
    level: LogLevel;
  };

  /**
   * File logging configuration.
   */
  file: {
    /**
     * The log level for file output.
     * @example "debug"
     */
    level: LogLevel;

    /**
     * The maximum size of a log file in bytes.
     * @example 10485760
     */
    maxFileSize: number;

    /**
     * The number of log files to keep.
     * @example 5
     */
    numberOfFiles: number;
  };

  /**
   * Database logging configuration.
   */
  database: {
    /**
     * The log level for database output.
     * @example "warn"
     */
    level: LogLevel;

    /**
     * How long the logs are kept, in days, by level.
     */
    retention: LogRetention;
  };

  /**
   * Loki logging configuration.
   */
  loki: {
    /**
     * The log level for Loki output.
     * @example "error"
     */
    level: LogLevel;

    /**
     * The interval in seconds for sending logs to Loki.
     * @example 60
     */
    interval: number;

    /**
     * The address of the Loki server.
     * @example "http://loki:3100"
     */
    address?: string;

    /**
     * How the certificate of an `https://` Loki server is validated: `standard` (the public certification authorities), or
     * `trusted` (against `trustedCertificateId`). When omitted (callers predating this setting), the current one is kept.
     * @example "standard"
     */
    certificateValidation?: ServerCertificateValidation;

    /**
     * The id of the trusted certificate of the store the certificate of the Loki server is validated against, with the
     * `trusted` validation. When omitted (callers predating this setting), the current one is kept.
     * @example null
     */
    trustedCertificateId?: string | null;

    /**
     * The identity of the Loki server trusted in the form, after a connection test: its certificate is added to the
     * certificate store as a trusted certificate, and selected (`trustedCertificateId`). Nothing is trusted when omitted.
     */
    serverTrust?: ServerTrustCommandDTO;

    /**
     * The username for Loki authentication.
     * @example "user"
     */
    username?: string;

    /**
     * The password for Loki authentication.
     * @example "pass"
     */
    password?: string;
  };

  /**
   * OIA logging configuration.
   */
  oia: {
    /**
     * The log level for OIA output.
     * @example "info"
     */
    level: LogLevel;

    /**
     * The interval in seconds for sending logs to OIA.
     * @example 60
     */
    interval: number;
  };

  /**
   * Syslog logging configuration.
   */
  syslog: {
    /**
     * The log level for syslog output.
     * @example "info"
     */
    level: LogLevel;

    /**
     * The hostname or IP of the syslog server. Empty string disables the transport.
     * @example "syslog.example.com"
     */
    host?: string;

    /**
     * The port of the syslog server.
     * @example 514
     */
    port: number;

    /**
     * The transport protocol: `udp4` or `tcp` (in clear), or `tls` (RFC 5425, usually on port 6514).
     * @example "tls"
     */
    protocol: SyslogProtocol;

    /**
     * How the certificate of the syslog server is validated with the `tls` protocol: `standard` (the public certification
     * authorities), or `trusted` (against `trustedCertificateId`). When omitted (callers predating this setting), the current
     * one is kept.
     * @example "standard"
     */
    certificateValidation?: ServerCertificateValidation;

    /**
     * The id of the trusted certificate of the store the certificate of the syslog server is validated against, with the
     * `trusted` validation. When omitted (callers predating this setting), the current one is kept.
     * @example null
     */
    trustedCertificateId?: string | null;

    /**
     * The identity of the syslog server trusted in the form, after a connection test: its certificate is added to the
     * certificate store as a trusted certificate, and selected (`trustedCertificateId`). Nothing is trusted when omitted.
     */
    serverTrust?: ServerTrustCommandDTO;

    /**
     * The id of the certificate of the store (with the `client-authentication` purpose) OIBus presents to a syslog server
     * requiring a client certificate, with the `tls` protocol: `null` to present none. When omitted (callers predating this
     * setting), the current one is kept.
     * @example null
     */
    clientCertificateId?: string | null;
  };
}

/**
 * Engine settings update result Data Transfer Object.
 * Returned after updating engine settings to indicate if a redirect is needed.
 */
export interface EngineSettingsUpdateResultDTO {
  /**
   * Whether the client needs to redirect due to a port or protocol change.
   * @example true
   */
  needsRedirect: boolean;

  /**
   * The port to redirect to, if applicable.
   * @example 3333
   */
  newPort: number | null;

  /**
   * The protocol to redirect to, if applicable.
   * @example "https"
   */
  newProtocol: WebServerProtocol | null;
}

/**
 * Information about the OIBus instance.
 */
export interface OIBusInfo {
  /**
   * The version of OIBus.
   * @example "3.7.0"
   */
  version: string;

  /**
   * The version of the launcher.
   * @example "3.7.0"
   */
  launcherVersion: string;

  /**
   * The name of the OIBus instance.
   * @example "OIBus OT"
   */
  oibusName: string;

  /**
   * The ID of the OIBus instance.
   * @example "aBc12F"
   */
  oibusId: string;

  /**
   * The data directory for OIBus.
   * @example "/var/lib/oibus"
   */
  dataDirectory: string;

  /**
   * The binary directory for OIBus.
   * @example "/usr/lib/oibus"
   */
  binaryDirectory: string;

  /**
   * The process ID of the OIBus instance.
   * @example "12345"
   */
  processId: string;

  /**
   * The hostname of the machine running OIBus.
   * @example "server1"
   */
  hostname: string;

  /**
   * The account OIBus runs under: a dedicated account (`oibus`, `nt service\oibus`, `nonroot`), or `root` or
   * `nt authority\system` for an instance that has not been moved to one.
   * @example "oibus"
   */
  runningUser: string;

  /**
   * The operating system of the machine.
   * @example "linux"
   */
  operatingSystem: string;

  /**
   * The architecture of the machine.
   * @example "x64"
   */
  architecture: string;

  /**
   * The platform of the machine.
   * @example "ubuntu"
   */
  platform: string;

  /**
   * Whether IP filters are ignored (disabled) via the --ignoreIpFilters launch flag.
   */
  ignoreIpFilters: boolean;

  /**
   * Whether remote update is ignored (disabled) via the --ignoreRemoteUpdate launch flag.
   */
  ignoreRemoteUpdate: boolean;
}

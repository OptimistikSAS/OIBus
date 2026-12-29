import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';

import argon2 from 'argon2';
import { DateTime } from 'luxon';

import type {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineSettingsDTO,
  EngineSettingsUpdateResultDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO,
  OIBusInfo
} from '../../shared/model/api/engine.model';
import type { OIBusContent } from '../../shared/model/common/content.model';
import type { GetUserInfo } from '../../shared/model/common/types';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { SouthMQTTSettings, SouthOPCUASettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type { CertificateUsage } from '../../shared/model/domain/certificate.model';
import { northSendsCredentialsInClear, southSendsCredentialsInClear } from '../../shared/model/domain/clear-text-credentials.model';
import { southConnectionStringWeakensTls } from '../../shared/model/domain/connection-string-tls.model';
import type {
  CacheContentUpdateCommand,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  EngineMetrics,
  FileCacheContent,
  OIBusConnectionTestResult,
  SecurityWarning,
  WebServerHttpsSettings
} from '../../shared/model/domain/engine.model';
import { usesTls } from '../../shared/model/domain/engine.model';
import type { PresentedServerIdentity, ServerIdentity } from '../../shared/model/domain/server-identity.model';
import type {
  CertificateAuthoritiesDTO,
  DataFlowLinkDTO,
  DataFlowTransformerDTO,
  EngineMemoryDumpDTO,
  HomeMetrics,
  SecurityWarningCommandDTO,
  SecurityWarningConnectorDTO,
  SecurityWarningDTO
} from '../../shared/model/internal/engine.model';
import type { ServerIdentityReviewDTO } from '../../shared/model/internal/server-identity.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type { Certificate, CertificateChange, CertificateKeyPair } from '../model/certificate.model';
import type { EngineLoggerCommand, EngineSettings, ServedProtocol } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import type { SouthConnectorItemEntityLight } from '../model/south-connector.model';
import type { SourceOriginSouth, Transformer } from '../model/transformer.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type EngineRepository from '../repository/config/engine.repository';
import type EngineMetricsRepository from '../repository/metrics/engine-metrics.repository';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import {
  engineGeneralSchema,
  engineLoggerSchema,
  engineProxySchema,
  engineSchema,
  engineTransformationSchema,
  engineWebServerSchema
} from '../web-server/controllers/validators/oibus-validation-schema';
import ProxyServer, { testUpstreamProxyConnection, toUpstreamProxyTrust } from '../web-server/proxy-server';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import {
  toEngineLoggerCommand,
  toEngineProxyCommand,
  toEngineSettingsCommand,
  toEngineTransformationCommand,
  toEngineWebServerCommand
} from './engine-command.utils';
import { writeRedactedHeapSnapshot } from './heap-snapshot';
import type HistoryQueryService from './history-query.service';
import { loggerService } from './logger/logger.service';
import { testLokiConnection, toLokiTrust } from './logger/loki-connection';
import { testSyslogConnection, toSyslogTrust } from './logger/syslog-connection';
import type NorthService from './north.service';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import type OIAnalyticsRegistrationService from './oia/oianalytics-registration.service';
import type { TrustCertificate } from './oia/oianalytics-registration.service';
import type { StoreTrustSettings } from './server-trust.utils';
import { explainExpiredCertificates, testConnectionWithServerIdentity, trustFormIdentityInStore } from './server-trust.utils';
import type SouthService from './south.service';
import { keepSavedSecretOfUrl } from './stored-secret.utils';
import type TransformerService from './transformer.service';
import { applyTransformationSettings } from './transformer.service';
import type UserService from './user.service';
import { toSecurityWarningReference } from './user.service';
import { AddressAllowList, getOIBusInfo } from './utils';
import { assertTlsCredentials, certificationAuthorityKeyFingerprint } from './utils-certificate';
import {
  applyStandardCertificateAuthorities,
  getAppliedCertificateAuthorities,
  logCertificateAuthorities
} from './utils-certificate-authorities';
import { sendsLokiCredentialsInClear, talksToOIAnalyticsInClear } from './utils-clear-text';
import { selectsNoMQTTClientCertificate } from './utils-mqtt';
import { getOPCUASecurityWarnings } from './utils-opcua';
/** The connector types whose settings may have a security warning (see `toConnectorSecurityWarnings`) */
const SECURITY_CHECKED_TYPES: ReadonlyArray<string> = ['opcua', 'mqtt', 'rest', 'influxdb', 'ftp', 'mongodb', 'odbc', 'oledb'];
const HEALTH_SIGNAL_INTERVAL = 1_800_000; // 30 minutes
const CERTIFICATES_CHECK_INTERVAL = 86_400_000; // 1 day
// Finding a memory leak takes the comparison of a few dumps
const MAX_MEMORY_DUMPS = 3;
const MEMORY_DUMP_FILENAME = /^oibus-memory-dump-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.heapsnapshot$/;
// A dump being written, see writeRedactedHeapSnapshot
const PARTIAL_MEMORY_DUMP_FILENAME = /^oibus-memory-dump-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.partial\.heapsnapshot$/;
// The pace the web UI reads them at: sampling faster only costs process.memoryUsage() calls and SQLite writes
const UPDATE_ENGINE_METRICS_INTERVAL = 5000;
export const WEB_SERVER_CERTIFICATE_NAME = 'OIBus web server';
/** The name of the certificate of an upstream proxy trusted in the proxy server settings, in the certificate store */
export const UPSTREAM_PROXY_CERTIFICATE_NAME = 'Upstream proxy';
/** The name of the certificate of the Loki server trusted in the logging settings, added to the store */
export const LOKI_CERTIFICATE_NAME = 'Loki server';
/** The name of the certificate of the syslog server trusted in the logging settings, added to the store */
export const SYSLOG_CERTIFICATE_NAME = 'Syslog server';

/** Adds the certificate of a server trusted in a form to the certificate store, under this name */
export type TrustNamedCertificate = (identity: ServerIdentity, name: string) => { id: string };

/**
 * Where the forward proxy settings select the certificate of the store the certificate of the upstream proxy is validated
 * against: `null` without TLS (an `http://` upstream proxy), where no certificate is validated
 */
/** The settings of an `https://` Loki server the logs are exported to, where the identity trusted in the form is selected */
const toLokiTrustSettings = (loki: EngineLoggerCommandDTO['loki']): StoreTrustSettings | null =>
  loki.address && usesTls(loki.address)
    ? { values: loki as unknown as Record<string, unknown>, entryKey: 'trustedCertificateId', withValidation: true }
    : null;

/** The settings of a syslog server reached over TLS the logs are exported to, where the identity trusted in the form is selected */
const toSyslogTrustSettings = (syslog: EngineLoggerCommandDTO['syslog']): StoreTrustSettings | null =>
  syslog.protocol === 'tls' && syslog.host
    ? { values: syslog as unknown as Record<string, unknown>, entryKey: 'trustedCertificateId', withValidation: true }
    : null;

const toUpstreamProxyTrustSettings = (forward: NonNullable<EngineProxyCommandDTO['forward']>): StoreTrustSettings | null =>
  forward.enabled && forward.url && usesTls(forward.url)
    ? { values: forward as unknown as Record<string, unknown>, entryKey: 'trustedCertificateId', withValidation: true }
    : null;

export default class OIBusService {
  private healthSignalInterval: NodeJS.Timeout | null = null;
  private certificatesCheckInterval: NodeJS.Timeout | null = null;
  private updateEngineMetricsInterval: NodeJS.Timeout | null = null;
  /** The memory dump being written */
  private memoryDump: Promise<EngineMemoryDumpDTO> | null = null;
  private metrics: EngineMetrics;
  // The persisted metrics row is initialised with all-zero min/max gauges. Math.min(0, x)
  // would otherwise pin every min* at 0 forever, so the first sample of each run seeds
  // min/max/current from the live measurement instead of folding in the zero sentinel.
  private engineMetricsSeeded = false;
  private cpuUsageRefInstant = DateTime.now().toMillis(); // Reference between two dates for cpu usage calculation;
  private cpuUsageRef: NodeJS.CpuUsage = process.cpuUsage();

  private readonly proxyServer: ProxyServer;
  private readonly logger: ILogger;

  public loggerEvent: EventEmitter = new EventEmitter(); // Used to trigger logger update for Web server
  // Used to restart the Web server when its port or HTTPS settings change ('updated'), or to apply its other settings ('access-updated')
  public webServerChangeEvent: EventEmitter = new EventEmitter();

  protected readonly validator: JoiValidator;
  private engineRepository: EngineRepository;
  private engineMetricsRepository: EngineMetricsRepository;
  private certificateService: CertificateService;
  private oIAnalyticsRegistrationService: OIAnalyticsRegistrationService;
  private oIAnalyticsMessageService: OIAnalyticsMessageService;
  private southService: SouthService;
  private northService: NorthService;
  private historyQueryService: HistoryQueryService;
  private transformerService: TransformerService;
  private userService: UserService;
  private webServerServed: ServedProtocol | null = null;
  private engine: DataStreamEngine;
  private readonly ignoreIpFilters: boolean;
  private readonly ignoreRemoteUpdate: boolean;

  constructor(
    validator: JoiValidator,
    engineRepository: EngineRepository,
    engineMetricsRepository: EngineMetricsRepository,
    certificateService: CertificateService,
    oIAnalyticsRegistrationService: OIAnalyticsRegistrationService,
    oIAnalyticsMessageService: OIAnalyticsMessageService,
    southService: SouthService,
    northService: NorthService,
    historyQueryService: HistoryQueryService,
    transformerService: TransformerService,
    userService: UserService,
    engine: DataStreamEngine,
    ignoreIpFilters: boolean,
    ignoreRemoteUpdate: boolean
  ) {
    this.validator = validator;
    this.engineRepository = engineRepository;
    this.engineMetricsRepository = engineMetricsRepository;
    this.certificateService = certificateService;
    this.oIAnalyticsRegistrationService = oIAnalyticsRegistrationService;
    this.oIAnalyticsMessageService = oIAnalyticsMessageService;
    this.southService = southService;
    this.northService = northService;
    this.historyQueryService = historyQueryService;
    this.transformerService = transformerService;
    this.userService = userService;
    this.engine = engine;
    this.ignoreIpFilters = ignoreIpFilters;
    this.ignoreRemoteUpdate = ignoreRemoteUpdate;
    this.metrics = this.engineMetricsRepository.getMetrics(this.getEngineSettings().id)!;
    this.logger = loggerService.createChildLogger('internal');
    this.proxyServer = new ProxyServer(this.ignoreIpFilters, https => this.getWebServerCredentials(https), this.certificateService);

    this.oIAnalyticsRegistrationService.registrationEvent.on('updated', async () => {
      const engineSettings = this.getEngineSettings();
      if (engineSettings.logger.oia.level !== 'silent') {
        await this.resetLogger(engineSettings);
      }
    });
  }

  async start(): Promise<void> {
    const start = DateTime.now().toMillis();
    this.logger.info('Starting OIBus...');

    this.removePartialMemoryDumps();
    await this.createWebServerCertificateIfMissing();
    applyTransformationSettings(this.getEngineSettings().transformation);
    await this.engine.start(this.northService.list(), this.southService.list(), this.historyQueryService.list());

    const settings = this.getEngineSettings();
    this.cpuUsageRefInstant = DateTime.now().toMillis(); // Reference between two dates for cpu usage calculation
    this.cpuUsageRef = process.cpuUsage();
    this.engineMetricsRepository.initMetrics(settings.id);
    this.metrics = { ...this.engineMetricsRepository.getMetrics(settings.id)!, metricsStart: DateTime.now().toUTC().toISO()! };
    this.engineMetricsRepository.updateMetrics(settings.id, this.metrics);
    this.engineMetricsSeeded = false;

    this.updateEngineMetricsInterval = setInterval(this.updateEngineMetrics.bind(this), UPDATE_ENGINE_METRICS_INTERVAL);
    this.healthSignalInterval = setInterval(this.logHealthSignal.bind(this), HEALTH_SIGNAL_INTERVAL);
    this.logHealthSignal();
    this.certificatesCheckInterval = setInterval(this.logCertificatesToRenew.bind(this), CERTIFICATES_CHECK_INTERVAL);
    this.logCertificatesToRenew();

    if (settings.proxyServer.enabled) {
      this.proxyServer.start(settings.proxyServer);
    }
    const startDuration = DateTime.now().toMillis() - start;
    this.logger.info(`OIBus started in ${startDuration} ms`);
  }

  /**
   * A new OIBus serves HTTPS with a certificate of the store it has not generated yet: generates a self-signed one and
   * selects it. When it cannot, the web server falls back to HTTP until a certificate is selected.
   */
  private async createWebServerCertificateIfMissing(): Promise<void> {
    const webServer = this.getEngineSettings().webServer;
    if (!webServer.https.enabled || webServer.https.certificateId) {
      return;
    }
    try {
      const certificate = await this.certificateService.createSelfSigned(
        WEB_SERVER_CERTIFICATE_NAME,
        'Self-signed certificate generated by OIBus to serve its web interface with HTTPS',
        {
          commonName: os.hostname(),
          organizationName: '',
          countryName: '',
          stateOrProvinceName: '',
          localityName: '',
          keySize: 2048,
          daysBeforeExpiry: 3650
        },
        'system'
      );
      this.engineRepository.updateWebServer({ ...webServer, https: { ...webServer.https, certificateId: certificate.id } }, 'system');
      this.logger.info(`Self-signed certificate "${certificate.name}" (${certificate.id}) generated for the web server`);
    } catch (error: unknown) {
      this.logger.error(`Could not generate the certificate of the web server: ${(error as Error).message}`);
    }
  }

  getEngineSettings(): EngineSettings {
    return this.engineRepository.get()!;
  }

  getInfo(): OIBusInfo {
    return getOIBusInfo(
      toEngineSettingsDTO(this.getEngineSettings(), id => this.userService.getUserInfo(id)),
      this.ignoreIpFilters,
      this.ignoreRemoteUpdate
    );
  }

  getProxyServer(): ProxyServer {
    return this.proxyServer;
  }

  /**
   * @param remoteAddress the address the settings are updated from, through the web server: it must stay allowed to reach it
   */
  async updateEngineSettings(
    command: EngineSettingsCommandDTO,
    updatedBy: string,
    remoteAddress?: string
  ): Promise<EngineSettingsUpdateResultDTO> {
    await this.validator.validate(engineSchema, command);

    if (command.webServer.port === command.proxyServer.port) {
      throw new Error('Web server port and proxy port can not be the same');
    }

    const oldEngineSettings = this.getEngineSettings();
    const engineCommand = toEngineSettingsCommand(
      command,
      {
        proxyPassword: await hashedOrCurrent(command.proxyServer.password, oldEngineSettings.proxyServer.password),
        forwardProxyPassword: forwardPasswordOrCurrent(command.proxyServer.forward, oldEngineSettings.proxyServer.forward),
        lokiPassword: lokiPasswordOrCurrent(command.logger.loki, oldEngineSettings.logger.loki)
      },
      oldEngineSettings
    );
    this.assertRemoteAddressStaysAllowed(engineCommand.webServer, remoteAddress);
    if (engineCommand.transformation.customTransformerMemory !== oldEngineSettings.transformation.customTransformerMemory) {
      this.transformerService.assertCustomTransformersFit(engineCommand.transformation.customTransformerMemory);
    }
    this.assertWebServerCanStart(oldEngineSettings.webServer, engineCommand.webServer);
    // settings saved without enabling the proxy server nor changing its restrictions keep one enabled before they were required
    if (proxyServerRestrictionsChange(oldEngineSettings.proxyServer, engineCommand.proxyServer)) {
      assertProxyServerIsRestricted(engineCommand.proxyServer);
    }
    this.assertProxyServerCanStart(engineCommand.proxyServer);
    this.assertLokiCanExport(engineCommand.logger.loki);
    this.assertSyslogCanExport(engineCommand.logger.syslog);

    this.engineRepository.update(engineCommand, updatedBy);
    const settings = this.getEngineSettings();
    applyTransformationSettings(settings.transformation);

    if (
      JSON.stringify(oldEngineSettings.logger) !== JSON.stringify(settings.logger) ||
      oldEngineSettings.general.name !== settings.general.name
    ) {
      await this.resetLogger(settings);
    }

    const result = this.restartWebServerIfChanged(oldEngineSettings.webServer, settings.webServer);
    this.proxyServer.stop();
    this.proxyServer.start(settings.proxyServer);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();

    return result;
  }

  async updateEngineGeneral(command: EngineGeneralCommandDTO, updatedBy: string): Promise<void> {
    await this.validator.validate(engineGeneralSchema, command);
    this.engineRepository.updateGeneral({ name: command.name, description: command.description }, updatedBy);
    const settings = this.getEngineSettings();
    await this.resetLogger(settings);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
  }

  /** Applies and logs the certification authorities the standard validation trusts, but the ones revoked in the store */
  private applyStandardCertificateAuthorities(): CertificateAuthoritiesDTO {
    const status = applyStandardCertificateAuthorities(this.certificateService.getRevocationList());
    logCertificateAuthorities(status, this.logger);
    return status;
  }

  /**
   * After a certificate of the store is revoked, reinstated or renewed (see `CertificateChange`), restarts what the engine
   * runs with it: the log exports when they use it (Loki and syslog validating their server against it, syslog presenting
   * it), so that they stop using it once revoked, or present it once renewed, without waiting for their next reconnection;
   * the web server and the proxy server serving it, once renewed. When a certification authority (of the store, of Node.js
   * or of the operating system) is revoked or reinstated, the ones the standard validation trusts are applied again, without
   * it once revoked, and the log exports restart too: their thread sets its own as they start (see
   * `applyLogCertificateAuthorities`). The connectors and history queries are restarted by the engine.
   * @returns whether it is a certification authority, the clients of the standard validation then having to reconnect
   */
  async restartCertificateUsers(usages: Array<CertificateUsage>, change: CertificateChange, certificate: Certificate): Promise<boolean> {
    // a renewed certificate is a key pair, which the standard validation never trusts
    const authority =
      change !== 'renewed' && certificate.format === 'x509' && !!certificationAuthorityKeyFingerprint(certificate.certificate);
    if (authority) {
      this.applyStandardCertificateAuthorities();
    }
    const settings = this.getEngineSettings();
    if (authority || usages.some(usage => usage.type === 'loki' || usage.type === 'syslog')) {
      await this.resetLogger(settings);
    }
    // neither server can use a revoked certificate: only a renewed one is served again
    if (settings.webServer.https.enabled && usages.some(usage => usage.type === 'web-server')) {
      this.logger.info(`The web server restarts to serve the renewed certificate "${certificate.name}"`);
      // after the response to the request renewing it, which the web server may be serving
      setImmediate(() => {
        this.webServerChangeEvent.emit('updated', settings.webServer);
      });
    }
    if (usages.some(usage => usage.type === 'proxy-server')) {
      this.logger.info(`The proxy server restarts to serve the renewed certificate "${certificate.name}"`);
      this.proxyServer.stop();
      this.proxyServer.start(settings.proxyServer);
    }
    return authority;
  }

  /** The certification authorities the standard validation trusts, as applied at the start or at the last revocation */
  getCertificateAuthorities(): CertificateAuthoritiesDTO {
    return getAppliedCertificateAuthorities() ?? this.applyStandardCertificateAuthorities();
  }

  /**
   * @param remoteAddress the address the settings are updated from, through the web server: it must stay allowed to reach it
   */
  async updateEngineWebServer(
    command: EngineWebServerCommandDTO,
    updatedBy: string,
    remoteAddress?: string
  ): Promise<EngineSettingsUpdateResultDTO> {
    await this.validator.validate(engineWebServerSchema, command);
    const oldEngineSettings = this.getEngineSettings();
    if (command.port === oldEngineSettings.proxyServer.port) {
      throw new Error('Web server port and proxy port can not be the same');
    }
    const webServerCommand = toEngineWebServerCommand(command, oldEngineSettings.webServer);
    this.assertRemoteAddressStaysAllowed(webServerCommand, remoteAddress);
    this.assertWebServerCanStart(oldEngineSettings.webServer, webServerCommand);
    this.engineRepository.updateWebServer(webServerCommand, updatedBy);
    const result = this.restartWebServerIfChanged(oldEngineSettings.webServer, this.getEngineSettings().webServer);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    return result;
  }

  /**
   * The new limits apply to the transformations starting next, without restart
   */
  async updateEngineTransformation(command: EngineTransformationCommandDTO, updatedBy: string): Promise<void> {
    await this.validator.validate(engineTransformationSchema, command);
    this.transformerService.assertCustomTransformersFit(command.customTransformerMemory);
    this.engineRepository.updateTransformation(toEngineTransformationCommand(command), updatedBy);
    applyTransformationSettings(this.getEngineSettings().transformation);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
  }

  /**
   * The certificate (followed by its CA chain) and private key the web server serves HTTPS with, read from the certificate
   * store or from PEM files (a relative path is resolved from the data folder, the working directory of OIBus). Throws an
   * OIBusValidationError when they can't be read or don't match.
   */
  /** The certificate of the store serving HTTPS with its private key: missing, it is a validation error of the settings */
  private getStoreKeyPair(certificateId: string | null): CertificateKeyPair {
    if (!certificateId) {
      throw new OIBusValidationError(`Certificate "${certificateId}" not found`);
    }
    try {
      return this.certificateService.getKeyPair(certificateId, 'server-authentication');
    } catch (error: unknown) {
      if (error instanceof NotFoundError) {
        throw new OIBusValidationError(`Certificate "${certificateId}" not found`);
      }
      throw error;
    }
  }

  getWebServerCredentials(https: WebServerHttpsSettings): { cert: string; key: string } {
    const keyPair = this.getStoreKeyPair(https.certificateId);
    if (!keyPair.privateKey) {
      throw new OIBusValidationError(`Certificate "${keyPair.name}" has no private key`);
    }
    const cert = [keyPair.certificate, keyPair.certificateChain].filter(Boolean).join('\n');
    const key = keyPair.privateKey;
    assertTlsCredentials(cert, key);
    return { cert, key };
  }

  /** Records what the web server serves since it started listening (null once it stopped), for the security warnings */
  recordWebServerServed(served: ServedProtocol | null): void {
    this.webServerServed = served;
  }

  /**
   * Rejects the web server settings which would no longer allow the address they are saved from: the user would lose the
   * access to OIBus, only regained locally (or with the ignoreIpFilters option).
   */
  private assertRemoteAddressStaysAllowed(next: EngineSettings['webServer'], remoteAddress: string | undefined): void {
    if (!remoteAddress || this.ignoreIpFilters) return;
    if (!new AddressAllowList(next.allowedAddresses.map(allowed => allowed.address)).allows(remoteAddress)) {
      throw new OIBusValidationError(
        `The address ${remoteAddress} you are connected from would no longer be allowed to reach the web server: add it to ` +
          `the allowed addresses`
      );
    }
  }

  /**
   * When the web server is about to restart with HTTPS, checks that its certificate can be loaded: the settings are
   * rejected rather than leaving the web server unable to serve HTTPS (it then falls back to HTTP).
   */
  private assertWebServerCanStart(previous: EngineSettings['webServer'], next: EngineSettings['webServer']): void {
    if (next.https.enabled && webServerChanged(previous, next)) {
      this.getWebServerCredentials(next.https);
    }
  }

  /**
   * Restarts the web server when its port or HTTPS settings changed: the event is emitted asynchronously to ensure the HTTP
   * response is sent first. The client must then be redirected when the port or protocol it reaches OIBus with changed.
   * The other settings (allowed addresses, content endpoints) apply to the next requests, without restarting it.
   */
  private restartWebServerIfChanged(
    previous: EngineSettings['webServer'],
    next: EngineSettings['webServer']
  ): EngineSettingsUpdateResultDTO {
    if (!webServerChanged(previous, next)) {
      this.webServerChangeEvent.emit('access-updated', next);
      return { needsRedirect: false, newPort: null, newProtocol: null };
    }
    setImmediate(() => {
      this.webServerChangeEvent.emit('updated', next);
    });
    const needsRedirect = previous.port !== next.port || previous.https.enabled !== next.https.enabled;
    return {
      needsRedirect,
      newPort: needsRedirect ? next.port : null,
      newProtocol: needsRedirect ? (next.https.enabled ? 'https' : 'http') : null
    };
  }

  /**
   * @param trustCertificate adds the certificate of the upstream proxy trusted in the form (`forward.serverTrust`) to the
   * certificate store: the forward proxy then validates the certificate of the upstream proxy against it
   */
  async updateEngineProxy(
    command: EngineProxyCommandDTO,
    updatedBy: string,
    trustCertificate: TrustCertificate | null = null
  ): Promise<void> {
    await this.validator.validate(engineProxySchema, command);
    const oldEngineSettings = this.getEngineSettings();
    if (command.enabled && command.port === oldEngineSettings.webServer.port) {
      throw new Error('Web server port and proxy port can not be the same');
    }
    if (trustCertificate && command.forward) {
      trustFormIdentityInStore(toUpstreamProxyTrustSettings(command.forward), command.forward.serverTrust, trustCertificate);
    }
    const proxyCommand = toEngineProxyCommand(
      command,
      {
        proxyPassword: await hashedOrCurrent(command.password, oldEngineSettings.proxyServer.password),
        forwardProxyPassword: forwardPasswordOrCurrent(command.forward, oldEngineSettings.proxyServer.forward)
      },
      oldEngineSettings.proxyServer
    );
    assertProxyServerIsRestricted(proxyCommand);
    this.assertProxyServerCanStart(proxyCommand);
    this.engineRepository.updateProxy(proxyCommand, updatedBy);
    const settings = this.getEngineSettings();
    this.proxyServer.stop();
    this.proxyServer.start(settings.proxyServer);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
  }

  /**
   * Tests the connection to the upstream proxy of the forward proxy settings (not saved yet): with an `https://` upstream
   * proxy, the identity it presents is compared with the trusted one first (see `testConnectionWithServerIdentity`). Only the
   * connection is tested: nothing is sent to the upstream proxy, its credentials included.
   */
  async testUpstreamProxy(command: EngineProxyCommandDTO, withServerIdentity = false): Promise<OIBusConnectionTestResult> {
    await this.validator.validate(engineProxySchema, command);
    const forward = command.forward;
    if (!forward?.enabled || !forward.url) {
      throw new OIBusValidationError('The forward proxy is not enabled');
    }
    const current = this.getEngineSettings().proxyServer.forward;
    const certificateValidation = forward.certificateValidation ?? current.certificateValidation;
    const trust = toUpstreamProxyTrust(
      {
        url: forward.url,
        certificateValidation,
        trustedCertificateId:
          certificateValidation !== 'trusted'
            ? null
            : // callers predating the field don't send it: the current certificate is then kept
              forward.trustedCertificateId === undefined
              ? current.trustedCertificateId
              : forward.trustedCertificateId || null
      },
      this.certificateService,
      forward.serverTrust?.identity ?? null
    );
    return await testConnectionWithServerIdentity(
      {
        retrieveServerIdentity: () => trust.retrieveServerIdentity(),
        getServerIdentityTrustStatus: identity => trust.status(identity),
        testConnection: async () => {
          await testUpstreamProxyConnection(forward.url!, trust.tls());
          return { items: [] };
        }
      },
      withServerIdentity
    );
  }

  /**
   * Checks that the proxy server can start with these settings: its certificate when it serves HTTPS, and the certificate it
   * validates an `https://` upstream proxy against
   */
  private assertProxyServerCanStart(proxyServer: EngineSettings['proxyServer']): void {
    if (!proxyServer.enabled) {
      return;
    }
    if (proxyServer.https.enabled) {
      this.getWebServerCredentials(proxyServer.https);
    }
    const forward = proxyServer.forward;
    if (forward.enabled && forward.url && usesTls(forward.url) && forward.certificateValidation === 'trusted') {
      if (!forward.trustedCertificateId) {
        throw new OIBusValidationError('Select the certificate the upstream proxy is validated against');
      }
      try {
        this.certificateService.getTrustedCertificate(forward.trustedCertificateId);
      } catch (error: unknown) {
        if (error instanceof NotFoundError) {
          throw new OIBusValidationError(`Certificate "${forward.trustedCertificateId}" not found`);
        }
        throw error;
      }
    }
  }

  /**
   * @param trustCertificate adds the certificates of the Loki server and of the syslog server trusted in the form
   * (`loki.serverTrust`, `syslog.serverTrust`) to the certificate store: the export of the logs then validates the certificate
   * of the server against it
   */
  async updateEngineLogger(
    command: EngineLoggerCommandDTO,
    updatedBy: string,
    trustCertificate: TrustNamedCertificate | null = null
  ): Promise<void> {
    await this.validator.validate(engineLoggerSchema, command);
    const oldEngineSettings = this.getEngineSettings();
    if (trustCertificate) {
      trustFormIdentityInStore(toLokiTrustSettings(command.loki), command.loki.serverTrust, identity =>
        trustCertificate(identity, LOKI_CERTIFICATE_NAME)
      );
      trustFormIdentityInStore(toSyslogTrustSettings(command.syslog), command.syslog.serverTrust, identity =>
        trustCertificate(identity, SYSLOG_CERTIFICATE_NAME)
      );
    }
    const loggerCommand = toEngineLoggerCommand(
      // An OIAnalytics not aware of the metrics retention yet does not send it: the current one is kept
      {
        ...command,
        metricsRetentionDuration:
          command.metricsRetentionDuration === undefined ? oldEngineSettings.metricsRetentionDuration : command.metricsRetentionDuration
      },
      { lokiPassword: lokiPasswordOrCurrent(command.loki, oldEngineSettings.logger.loki) },
      oldEngineSettings.logger
    );
    this.assertLokiCanExport(loggerCommand.loki);
    this.assertSyslogCanExport(loggerCommand.syslog);
    this.engineRepository.updateLogger(loggerCommand, updatedBy);
    const settings = this.getEngineSettings();
    await this.resetLogger(settings);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
  }

  /**
   * Tests the export of the logs to Loki with the logging settings (not saved yet): with an `https://` Loki server, the
   * identity it presents is compared with the trusted one first (see `testConnectionWithServerIdentity`), and nothing is sent
   * to it until it is trusted. Then an empty push (no log) tells whether the Loki server takes the credentials.
   */
  async testLoki(command: EngineLoggerCommandDTO, withServerIdentity = false): Promise<OIBusConnectionTestResult> {
    await this.validator.validate(engineLoggerSchema, command);
    if (!command.loki.address) {
      throw new OIBusValidationError('The address of the Loki server is not set');
    }
    if (!/^https?:\/\//i.test(command.loki.address)) {
      throw new OIBusValidationError(`The address of the Loki server "${command.loki.address}" must start with http:// or https://`);
    }
    const current = this.getEngineSettings().logger.loki;
    // the saved password is only sent to the Loki server it is saved for, as the same user
    const sameLoki = command.loki.address === current.address && (command.loki.username || null) === (current.username || null);
    const loki = toEngineLoggerCommand(
      { ...command, metricsRetentionDuration: null },
      { lokiPassword: encryptedOrCurrent(command.loki.password, sameLoki ? current.password : null) },
      { loki: current, syslog: this.getEngineSettings().logger.syslog }
    ).loki;
    const trust = toLokiTrust(
      { address: command.loki.address, certificateValidation: loki.certificateValidation, trustedCertificateId: loki.trustedCertificateId },
      this.certificateService,
      command.loki.serverTrust?.identity ?? null
    );
    return await testConnectionWithServerIdentity(
      {
        retrieveServerIdentity: () => trust.retrieveServerIdentity(),
        getServerIdentityTrustStatus: identity => trust.status(identity),
        testConnection: async () => {
          await testLokiConnection({ address: command.loki.address!, username: loki.username, password: loki.password }, trust.tls());
          return { items: [] };
        }
      },
      withServerIdentity
    );
  }

  /** Checks that the logs can be exported to Loki with these settings: the certificate an https:// Loki server is validated against */
  private assertLokiCanExport(loki: EngineLoggerCommand['loki']): void {
    if (loki.level === 'silent' || !loki.address || !usesTls(loki.address) || loki.certificateValidation !== 'trusted') {
      return;
    }
    if (!loki.trustedCertificateId) {
      throw new OIBusValidationError('Select the certificate the Loki server is validated against');
    }
    try {
      this.certificateService.getTrustedCertificate(loki.trustedCertificateId);
    } catch (error: unknown) {
      if (error instanceof NotFoundError) {
        throw new OIBusValidationError(`Certificate "${loki.trustedCertificateId}" not found`);
      }
      throw error;
    }
  }

  /**
   * Tests the export of the logs to syslog with the logging settings (not saved yet), over TCP or TLS (UDP tells nothing
   * back): with TLS, the identity the syslog server presents is compared with the trusted one first (see
   * `testConnectionWithServerIdentity`), and nothing is sent to it until it is trusted. Then a test message is sent, which the
   * syslog server keeps as an informational log of OIBus.
   */
  async testSyslog(command: EngineLoggerCommandDTO, withServerIdentity = false): Promise<OIBusConnectionTestResult> {
    await this.validator.validate(engineLoggerSchema, command);
    if (!command.syslog.host) {
      throw new OIBusValidationError('The host of the syslog server is not set');
    }
    const protocol = command.syslog.protocol;
    if (protocol === 'udp4') {
      throw new OIBusValidationError('The export to syslog over UDP cannot be tested: the syslog server answers nothing over UDP');
    }
    const settings = this.getEngineSettings();
    const syslog = toEngineLoggerCommand({ ...command, metricsRetentionDuration: null }, { lokiPassword: null }, settings.logger).syslog;
    const trust = toSyslogTrust(
      {
        host: command.syslog.host,
        port: syslog.port,
        protocol,
        certificateValidation: syslog.certificateValidation,
        trustedCertificateId: syslog.trustedCertificateId
      },
      this.certificateService,
      command.syslog.serverTrust?.identity ?? null
    );
    return await testConnectionWithServerIdentity(
      {
        retrieveServerIdentity: () => trust.retrieveServerIdentity(),
        getServerIdentityTrustStatus: identity => trust.status(identity),
        testConnection: async () => {
          const clientCertificate =
            protocol === 'tls' && syslog.clientCertificateId ? this.getSyslogClientCertificate(syslog.clientCertificateId) : null;
          try {
            await testSyslogConnection(
              { host: command.syslog.host!, port: syslog.port, protocol, appName: settings.general.name },
              protocol === 'tls' ? trust.tls() : {},
              clientCertificate
            );
          } catch (error: unknown) {
            throw explainExpiredCertificates(error, [clientCertificate && syslog.clientCertificateId], this.certificateService);
          }
          return { items: [] };
        }
      },
      withServerIdentity
    );
  }

  /** The certificate of the store OIBus presents to the syslog server, with its chain and its private key */
  private getSyslogClientCertificate(certificateId: string): { cert: string; key: string } {
    try {
      const keyPair = this.certificateService.getKeyPair(certificateId, 'client-authentication');
      if (!keyPair.privateKey) {
        // imported from another OIBus, whose configuration exports no private key
        throw new OIBusValidationError(`Certificate "${keyPair.name}" has no private key: import its private key to present it`);
      }
      return { cert: [keyPair.certificate, keyPair.certificateChain].filter(Boolean).join('\n'), key: keyPair.privateKey };
    } catch (error: unknown) {
      if (error instanceof NotFoundError) {
        throw new OIBusValidationError(`Certificate "${certificateId}" not found`);
      }
      throw error;
    }
  }

  /**
   * Checks that the logs can be exported to syslog over TLS with these settings: the certificate the syslog server is
   * validated against, and the certificate presented to it
   */
  private assertSyslogCanExport(syslog: EngineLoggerCommand['syslog']): void {
    if (syslog.level === 'silent' || !syslog.host || syslog.protocol !== 'tls') {
      return;
    }
    if (syslog.certificateValidation === 'trusted') {
      if (!syslog.trustedCertificateId) {
        throw new OIBusValidationError('Select the certificate the syslog server is validated against');
      }
      try {
        this.certificateService.getTrustedCertificate(syslog.trustedCertificateId);
      } catch (error: unknown) {
        if (error instanceof NotFoundError) {
          throw new OIBusValidationError(`Certificate "${syslog.trustedCertificateId}" not found`);
        }
        throw error;
      }
    }
    if (syslog.clientCertificateId) {
      this.getSyslogClientCertificate(syslog.clientCertificateId);
    }
  }

  updateOIBusVersion(version: string, launcherVersion: string): void {
    this.engineRepository.updateVersion(version, launcherVersion);
  }

  async resetLogger(settings: EngineSettings) {
    await loggerService.stop();
    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings();
    await loggerService.start(settings, registration);
    this.loggerEvent.emit('updated', loggerService.createChildLogger('internal', 'web-server'));
  }

  restart(): void {
    setTimeout(() => {
      void this.stopAndExit();
    }, 100); // wait a bit to let the HTTP answer trigger
  }

  /**
   * Stop the engine, then exit so that the launcher starts OIBus again (restart, upgrade, configuration import): the
   * content waiting in the queues of the North connectors is cached first (see DataStreamEngine.stop), the Souths having
   * already removed or moved their files.
   */
  async stopAndExit(): Promise<void> {
    try {
      await this.stop();
    } catch (error: unknown) {
      this.logger.error(`Error while stopping OIBus: ${(error as Error).message}`);
    }
    process.exit();
  }

  /**
   * Write a V8 heap snapshot at the root of the data folder (the process working directory), without the values held in memory
   * (see `writeRedactedHeapSnapshot`). Asked again while a dump is being written, it returns the same one.
   * The whole process (and therefore every data flow) is blocked until the snapshot is taken, and it may temporarily require
   * several times as much memory as the current heap size.
   * Only the last dumps are kept.
   */
  async dumpMemory(): Promise<EngineMemoryDumpDTO> {
    this.memoryDump ??= this.writeMemoryDump().finally(() => {
      this.memoryDump = null;
    });
    return await this.memoryDump;
  }

  private async writeMemoryDump(): Promise<EngineMemoryDumpDTO> {
    const filename = `oibus-memory-dump-${DateTime.now().toUTC().toFormat('yyyy-MM-dd_HH-mm-ss')}.heapsnapshot`;
    const filePath = path.resolve(process.cwd(), filename);
    this.logger.warn(`Writing memory dump to "${filePath}". Data flows are paused until the snapshot is taken`);
    const start = DateTime.now().toMillis();
    await writeRedactedHeapSnapshot(filePath);
    this.logger.info(`Memory dump "${filename}" written in ${DateTime.now().toMillis() - start} ms`);
    this.removeOldMemoryDumps(filename);
    return { filename };
  }

  /**
   * Removes the dumps OIBus was writing when it stopped
   */
  private removePartialMemoryDumps(): void {
    try {
      const partialFilenames = fs
        .readdirSync(process.cwd(), { withFileTypes: true })
        .filter(entry => entry.isFile() && PARTIAL_MEMORY_DUMP_FILENAME.test(entry.name))
        .map(entry => entry.name);
      for (const partialFilename of partialFilenames) {
        fs.rmSync(path.resolve(process.cwd(), partialFilename), { force: true });
        this.logger.info(`Incomplete memory dump "${partialFilename}" removed`);
      }
    } catch (error: unknown) {
      this.logger.error(`Could not remove the incomplete memory dumps: ${(error as Error).message}`);
    }
  }

  /**
   * Keeps the dump just written and the most recent of the others, whose names sort by date
   */
  private removeOldMemoryDumps(lastFilename: string): void {
    try {
      const oldFilenames = fs
        .readdirSync(process.cwd(), { withFileTypes: true })
        .filter(entry => entry.isFile() && MEMORY_DUMP_FILENAME.test(entry.name) && entry.name !== lastFilename)
        .map(entry => entry.name)
        .sort()
        .reverse()
        .slice(MAX_MEMORY_DUMPS - 1);
      for (const oldFilename of oldFilenames) {
        fs.rmSync(path.resolve(process.cwd(), oldFilename), { force: true });
        this.logger.info(`Old memory dump "${oldFilename}" removed`);
      }
    } catch (error: unknown) {
      this.logger.error(`Could not remove the old memory dumps: ${(error as Error).message}`);
    }
  }

  async stop(): Promise<void> {
    const start = DateTime.now().toMillis();
    this.logger.info('Stopping OIBus...');
    await this.engine.stop();
    if (this.healthSignalInterval) {
      clearInterval(this.healthSignalInterval);
      this.healthSignalInterval = null;
    }
    if (this.certificatesCheckInterval) {
      clearInterval(this.certificatesCheckInterval);
      this.certificatesCheckInterval = null;
    }
    if (this.updateEngineMetricsInterval) {
      clearInterval(this.updateEngineMetricsInterval);
      this.updateEngineMetricsInterval = null;
    }
    this.loggerEvent.removeAllListeners();
    this.webServerChangeEvent.removeAllListeners();
    const startDuration = DateTime.now().toMillis() - start;
    this.logger.info(`OIBus stopped in ${startDuration} ms`);
  }

  async addExternalContent(northId: string, dataSourceId: string, content: OIBusContent): Promise<void> {
    await this.engine.addExternalContent(northId, dataSourceId, content);
  }

  /** Logs the certificates in use to renew: a failure must not stop OIBus, which it would from the interval */
  private logCertificatesToRenew(): void {
    try {
      this.certificateService.logCertificatesToRenew();
    } catch (error: unknown) {
      this.logger.error(`Could not check the expiry of the certificates: ${(error as Error).message}`);
    }
  }

  logHealthSignal(): void {
    this.logger.info(JSON.stringify(this.metrics));
  }

  updateEngineMetrics(): void {
    const newRefInstant = DateTime.now().toMillis();
    const cpuUsage = process.cpuUsage();
    const processUptime = process.uptime() * 1000; // number of ms

    // Time is *1000 because cpuUsage is in us (microseconds)
    const instantCpuUsagePercent =
      (cpuUsage.user - this.cpuUsageRef.user + cpuUsage.system - this.cpuUsageRef.system) /
      ((newRefInstant - this.cpuUsageRefInstant) * 1000);
    const averageCpuUsagePercent = (cpuUsage.user + cpuUsage.system) / (processUptime * 1000);

    this.cpuUsageRef = cpuUsage;
    this.cpuUsageRefInstant = newRefInstant;

    const memoryUsage = process.memoryUsage();
    // On the first sample of a run, seed min/max with the live value instead of folding
    // in the persisted zero sentinel (which would pin every min* at 0 via Math.min).
    const seeding = !this.engineMetricsSeeded;
    this.engineMetricsSeeded = true;
    const trackMin = (stored: number, current: number): number => (seeding ? current : Math.min(stored, current));
    const trackMax = (stored: number, current: number): number => (seeding ? current : Math.max(stored, current));
    this.metrics = {
      metricsStart: this.metrics.metricsStart,
      processCpuUsageInstant: instantCpuUsagePercent,
      processCpuUsageAverage: averageCpuUsagePercent,
      processUptime: processUptime,
      freeMemory: os.freemem(),
      totalMemory: os.totalmem(),
      minRss: trackMin(this.metrics.minRss, memoryUsage.rss),
      currentRss: memoryUsage.rss,
      maxRss: trackMax(this.metrics.maxRss, memoryUsage.rss),
      minHeapTotal: trackMin(this.metrics.minHeapTotal, memoryUsage.heapTotal),
      currentHeapTotal: memoryUsage.heapTotal,
      maxHeapTotal: trackMax(this.metrics.maxHeapTotal, memoryUsage.heapTotal),
      minHeapUsed: trackMin(this.metrics.minHeapUsed, memoryUsage.heapUsed),
      currentHeapUsed: memoryUsage.heapUsed,
      maxHeapUsed: trackMax(this.metrics.maxHeapUsed, memoryUsage.heapUsed),
      minExternal: trackMin(this.metrics.minExternal, memoryUsage.external),
      currentExternal: memoryUsage.external,
      maxExternal: trackMax(this.metrics.maxExternal, memoryUsage.external),
      minArrayBuffers: trackMin(this.metrics.minArrayBuffers, memoryUsage.arrayBuffers),
      currentArrayBuffers: memoryUsage.arrayBuffers,
      maxArrayBuffers: trackMax(this.metrics.maxArrayBuffers, memoryUsage.arrayBuffers)
    };

    this.engineMetricsRepository.updateMetrics(this.getEngineSettings().id, this.metrics);
  }

  resetEngineMetrics(): void {
    const settings = this.getEngineSettings();
    this.engineMetricsRepository.removeMetrics(settings.id);
    this.engineMetricsRepository.initMetrics(settings.id);
    this.metrics = this.engineMetricsRepository.getMetrics(settings.id)!;
    // The row was just reset to zeros — reseed min/max from the next live sample.
    this.engineMetricsSeeded = false;
    this.updateEngineMetrics();
  }

  resetNorthMetrics(northId: string): void {
    this.engine.resetNorthMetrics(northId);
  }

  resetSouthMetrics(southId: string): void {
    this.engine.resetSouthMetrics(southId);
  }

  async searchCacheContent(type: 'north' | 'history', id: string, searchParams: CacheSearchParam): Promise<CacheSearchResult> {
    return await this.engine.searchCacheContent(type, id, searchParams);
  }

  async getFileFromCache(type: 'north' | 'history', id: string, folder: DataFolderType, filename: string): Promise<FileCacheContent> {
    return await this.engine.getFileFromCache(type, id, folder, filename);
  }

  async updateCacheContent(type: 'north' | 'history', id: string, updateCommand: CacheContentUpdateCommand): Promise<void> {
    return await this.engine.updateCacheContent(type, id, updateCommand);
  }

  /** Current engine metrics, refreshed every 5 seconds by `updateEngineMetrics`. */
  getEngineMetrics(): EngineMetrics {
    return this.metrics;
  }

  /** Metrics shown on the home page: the engine plus every north and south connector. */
  getHomeMetrics(): HomeMetrics {
    return {
      norths: this.engine.getAllNorthMetrics(),
      engine: this.metrics,
      souths: this.engine.getAllSouthMetrics()
    };
  }

  /**
   * The security warnings, each telling whether the user ignores it: the web server or the proxy server serving HTTP, or
   * HTTPS with a self-signed certificate, built from what each server serves since it started listening (the credentials
   * it loaded then), not from the settings nor the store, which may have changed since: a server not listening has no
   * warning. OIBus sending credentials without TLS: talking to OIAnalytics on an `http://` host, or exporting its logs to
   * Loki with credentials on an `http://` address, built from the settings, which these connections use as soon as they
   * are saved. And the connectors with insecure settings (see `toConnectorSecurityWarnings`).
   */
  getSecurityWarnings(userId: string): Array<SecurityWarningDTO> {
    const warnings = [
      ...this.toSecurityWarnings(this.webServerServed, 'web-server-http', 'web-server-self-signed'),
      ...this.toSecurityWarnings(this.proxyServer.served, 'proxy-server-http', 'proxy-server-self-signed'),
      ...this.toClearTextWarnings(),
      ...this.toConnectorSecurityWarnings()
    ];
    const ignored = this.userService.findIgnoredWarnings(userId);
    return warnings.map(warning => ({
      ...warning,
      ignored: ignored.some(item => item.warning === warning.warning && item.reference === toSecurityWarningReference(warning))
    }));
  }

  /**
   * Hides a security warning from a user, for the certificate or the connector it is about
   * @throws OIBusValidationError when there is no such warning
   */
  ignoreSecurityWarning(userId: string, command: SecurityWarningCommandDTO): void {
    const reference = toSecurityWarningReference(command);
    const current = this.getSecurityWarnings(userId).some(
      warning => warning.warning === command.warning && toSecurityWarningReference(warning) === reference
    );
    if (!current) {
      throw new OIBusValidationError(`No security warning "${command.warning}" to ignore`);
    }
    this.userService.ignoreWarning(userId, command);
  }

  private toSecurityWarnings(
    served: ServedProtocol | null,
    http: SecurityWarning,
    selfSigned: SecurityWarning
  ): Array<Omit<SecurityWarningDTO, 'ignored'>> {
    if (served?.protocol === 'http') {
      return [{ warning: http, certificateId: null, certificateName: null, connector: null }];
    }
    if (served?.protocol === 'https' && served.selfSigned) {
      // the certificate may have been deleted since the server loaded it
      const certificateName = this.certificateService.findEntry(served.certificateId)?.name ?? served.certificateId;
      return [{ warning: selfSigned, certificateId: served.certificateId, certificateName, connector: null }];
    }
    return [];
  }

  /** The warnings about the credentials the engine sends without TLS (see `SECURITY_WARNINGS`) */
  private toClearTextWarnings(): Array<Omit<SecurityWarningDTO, 'ignored'>> {
    const warnings: Array<Omit<SecurityWarningDTO, 'ignored'>> = [];
    if (talksToOIAnalyticsInClear(this.oIAnalyticsRegistrationService.getRegistrationSettings())) {
      warnings.push({ warning: 'oianalytics-http', certificateId: null, certificateName: null, connector: null });
    }
    if (sendsLokiCredentialsInClear(this.getEngineSettings().logger.loki)) {
      warnings.push({ warning: 'loki-http', certificateId: null, certificateName: null, connector: null });
    }
    return warnings;
  }

  /**
   * The security warnings of the settings of the enabled connectors and of the sides of the running history queries, like
   * the reviews of the identity of their server (a disabled connector connects to nothing): an OPC UA connector with the
   * security mode None, a deprecated security policy, no certificate to present or no certificate for the user it
   * authenticates by certificate, a connector sending its credentials
   * without TLS, an MQTT connector authenticating with a certificate it does not select, a MongoDB, ODBC or OLE DB
   * connector whose connection string turns off the validation of the certificate of the server or the encryption. Only
   * the settings
   * of the types checked are read, not the items, and a connector deleted meanwhile has no warning.
   */
  private toConnectorSecurityWarnings(): Array<Omit<SecurityWarningDTO, 'ignored'>> {
    const warnings: Array<Omit<SecurityWarningDTO, 'ignored'>> = [];
    const add = (
      connector: SecurityWarningConnectorDTO,
      type: string,
      getSettings: () => object | null | undefined,
      kind: 'south' | 'north'
    ) => {
      if (!SECURITY_CHECKED_TYPES.includes(type)) {
        return;
      }
      const settings = getSettings();
      if (!settings) {
        return;
      }
      const found: Array<SecurityWarning> = type === 'opcua' ? getOPCUASecurityWarnings(settings as SouthOPCUASettings) : [];
      if (
        kind === 'south'
          ? southSendsCredentialsInClear(type, settings as SouthSettings)
          : northSendsCredentialsInClear(type, settings as NorthSettings)
      ) {
        found.push('clear-text-credentials');
      }
      if (type === 'mqtt' && selectsNoMQTTClientCertificate(settings as SouthMQTTSettings)) {
        found.push('client-certificate-missing');
      }
      if (kind === 'south' && southConnectionStringWeakensTls(type, settings as SouthSettings).length) {
        found.push('connection-string-weakens-tls');
      }
      for (const warning of found) {
        warnings.push({ warning, certificateId: null, certificateName: null, connector });
      }
    };
    for (const connector of this.southService.list().filter(connector => connector.enabled)) {
      add(
        { type: 'south', id: connector.id, name: connector.name, side: null },
        connector.type,
        () => this.southService.findSettings(connector.id),
        'south'
      );
    }
    for (const connector of this.northService.list().filter(connector => connector.enabled)) {
      add(
        { type: 'north', id: connector.id, name: connector.name, side: null },
        connector.type,
        () => this.northService.findSettings(connector.id),
        'north'
      );
    }
    for (const historyQuery of this.historyQueryService.list().filter(historyQuery => historyQuery.status === 'RUNNING')) {
      const connector = { type: 'history-query', id: historyQuery.id, name: historyQuery.name } as const;
      let settings: ReturnType<HistoryQueryService['findSettings']> | undefined;
      const find = () => (settings === undefined ? (settings = this.historyQueryService.findSettings(historyQuery.id)) : settings);
      add({ ...connector, side: 'south' }, historyQuery.southType, () => find()?.southSettings, 'south');
      add({ ...connector, side: 'north' }, historyQuery.northType, () => find()?.northSettings, 'north');
    }
    return warnings;
  }

  /**
   * The connectors, the sides of the history queries and the registration with OIAnalytics refusing their server, which
   * presented an identity not trusted at their last connection: each awaits a user to review this identity and trust it.
   * Only the enabled connectors and the running history queries, as their page shows the identity refused (a stopped one
   * refuses nothing).
   */
  getServerIdentityReviews(): Array<ServerIdentityReviewDTO> {
    const reviews: Array<ServerIdentityReviewDTO> = [];
    const add = (review: Omit<ServerIdentityReviewDTO, 'status'>, getPending: () => PresentedServerIdentity | null) => {
      let pending: PresentedServerIdentity | null = null;
      try {
        pending = getPending();
      } catch {
        // not in the engine
      }
      if (pending && pending.status !== 'trusted') {
        reviews.push({ ...review, status: pending.status });
      }
    };
    for (const south of this.southService.list().filter(south => south.enabled)) {
      add({ type: 'south', id: south.id, name: south.name, side: null }, () =>
        this.engine.getSouth(south.id).south.getPendingServerIdentity()
      );
    }
    for (const north of this.northService.list().filter(north => north.enabled)) {
      add({ type: 'north', id: north.id, name: north.name, side: null }, () =>
        this.engine.getNorth(north.id).north.getPendingServerIdentity()
      );
    }
    for (const historyQuery of this.historyQueryService.list().filter(historyQuery => historyQuery.status === 'RUNNING')) {
      for (const side of ['south', 'north'] as const) {
        add(
          { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side },
          () => this.engine.getHistoryQuery(historyQuery.id).historyQuery.getServerIdentityVerifier(side).pendingIdentity
        );
      }
    }
    add({ type: 'registration', id: null, name: null, side: null }, () => this.oIAnalyticsRegistrationService.pendingServerIdentity);
    return reviews;
  }

  /**
   * The data flow shown on the home page: for each north, the sources it takes data from, one link per source with the
   * transformers applying to it and, for a south, the number of its enabled items whose data the north takes. A north
   * drops the data no transformer applies to, so its transformers are its links. The links of a disabled north are given
   * too: the home page shows them as inactive.
   */
  getDataFlow(): Array<DataFlowLinkDTO> {
    const southItems = new Map<string, Array<SouthConnectorItemEntityLight>>();
    const southItemsOf = (southId: string) => {
      if (!southItems.has(southId)) {
        southItems.set(southId, this.southService.listItems(southId));
      }
      return southItems.get(southId)!;
    };
    // the sources which cannot send data are left out: the content endpoints when disabled, and the setpoints when OIAnalytics
    // cannot send them (OIBus not registered, or the setpoint commands not allowed)
    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings();
    const sendingSources: Record<Exclude<DataFlowLinkDTO['sourceType'], 'south'>, boolean> = {
      'oibus-api': this.getEngineSettings().webServer.contentEndpoint.enabled,
      'oianalytics-setpoint': registration.status === 'REGISTERED' && registration.allowedCommands.includes('setpoint')
    };
    const links: Array<DataFlowLinkDTO> = [];
    for (const northLight of this.northService.list()) {
      const north = this.northService.findById(northLight.id);
      const bySource = new Map<string, { link: DataFlowLinkDTO; itemIds: Set<string> }>();
      for (const { transformer, source } of north.transformers) {
        if (source.type !== 'south' && !sendingSources[source.type]) continue;
        const southId = source.type === 'south' ? source.south.id : null;
        const key = southId ? `south:${southId}` : source.type;
        let entry = bySource.get(key);
        if (!entry) {
          entry = { link: { northId: north.id, sourceType: source.type, southId, transformers: [], itemCount: null }, itemIds: new Set() };
          bySource.set(key, entry);
        }
        if (!entry.link.transformers.some(existing => existing.id === transformer.id)) {
          entry.link.transformers.push(toDataFlowTransformerDTO(transformer));
        }
        if (source.type === 'south') {
          for (const itemId of subscribedItemIds(source, () => southItemsOf(source.south.id))) {
            entry.itemIds.add(itemId);
          }
        }
      }
      for (const { link, itemIds } of bySource.values()) {
        if (link.southId) {
          link.itemCount = southItemsOf(link.southId).filter(item => item.enabled && itemIds.has(item.id)).length;
        }
        links.push(link);
      }
    }
    return links;
  }
}

/** The items of a south a north transformer applies to: its items, or every item of its group or of the south but the excluded ones */
const subscribedItemIds = (source: SourceOriginSouth, southItems: () => Array<SouthConnectorItemEntityLight>): Array<string> => {
  if (source.items.length > 0) {
    return source.items.map(item => item.id);
  }
  const excludedItemIds = new Set((source.excludedItems ?? []).map(item => item.id));
  return (source.group ? source.group.items : southItems()).map(item => item.id).filter(itemId => !excludedItemIds.has(itemId));
};

const toDataFlowTransformerDTO = (transformer: Transformer): DataFlowTransformerDTO =>
  transformer.type === 'standard'
    ? { id: transformer.id, type: 'standard', functionName: transformer.functionName }
    : { id: transformer.id, type: 'custom', name: transformer.name };

/* c8 ignore next */
export const toEngineSettingsDTO = (engineSettings: EngineSettings, getUserInfo: GetUserInfo): EngineSettingsDTO => {
  return {
    id: engineSettings.id,
    createdBy: getUserInfo(engineSettings.createdBy),
    updatedBy: getUserInfo(engineSettings.updatedBy),
    createdAt: engineSettings.createdAt,
    updatedAt: engineSettings.updatedAt,
    version: engineSettings.version,
    launcherVersion: engineSettings.launcherVersion,
    auditRetentionDuration: engineSettings.auditRetentionDuration,
    metricsRetentionDuration: engineSettings.metricsRetentionDuration,
    general: {
      name: engineSettings.general.name,
      description: engineSettings.general.description
    },
    webServer: {
      port: engineSettings.webServer.port,
      authTokenDuration: engineSettings.webServer.authTokenDuration,
      https: { ...engineSettings.webServer.https },
      strictTransportSecurity: engineSettings.webServer.strictTransportSecurity,
      allowedAddresses: engineSettings.webServer.allowedAddresses.map(allowed => ({ ...allowed })),
      contentEndpoint: {
        enabled: engineSettings.webServer.contentEndpoint.enabled,
        allowedAddresses: engineSettings.webServer.contentEndpoint.allowedAddresses.map(allowed => ({ ...allowed })),
        maxFileSize: engineSettings.webServer.contentEndpoint.maxFileSize,
        maxContentSize: engineSettings.webServer.contentEndpoint.maxContentSize
      }
    },
    transformation: { ...engineSettings.transformation },
    proxyServer: {
      enabled: engineSettings.proxyServer.enabled,
      port: engineSettings.proxyServer.port,
      https: { ...engineSettings.proxyServer.https },
      forward: {
        enabled: engineSettings.proxyServer.forward.enabled,
        url: engineSettings.proxyServer.forward.url,
        certificateValidation: engineSettings.proxyServer.forward.certificateValidation,
        trustedCertificateId: engineSettings.proxyServer.forward.trustedCertificateId,
        username: engineSettings.proxyServer.forward.username,
        password: ''
      },
      username: engineSettings.proxyServer.username,
      password: '',
      allowedAddresses: engineSettings.proxyServer.allowedAddresses.map(allowed => ({ ...allowed })),
      allowedDestinations: engineSettings.proxyServer.allowedDestinations.map(allowed => ({ ...allowed }))
    },
    logger: {
      console: {
        level: engineSettings.logger.console.level
      },
      file: {
        level: engineSettings.logger.file.level,
        maxFileSize: engineSettings.logger.file.maxFileSize,
        numberOfFiles: engineSettings.logger.file.numberOfFiles
      },
      database: {
        level: engineSettings.logger.database.level,
        retention: { ...engineSettings.logger.database.retention }
      },

      loki: {
        level: engineSettings.logger.loki.level,
        interval: engineSettings.logger.loki.interval,
        address: engineSettings.logger.loki.address,
        certificateValidation: engineSettings.logger.loki.certificateValidation,
        trustedCertificateId: engineSettings.logger.loki.trustedCertificateId,
        username: engineSettings.logger.loki.username,
        password: ''
      },
      oia: {
        level: engineSettings.logger.oia.level,
        interval: engineSettings.logger.oia.interval
      },
      syslog: {
        level: engineSettings.logger.syslog.level,
        host: engineSettings.logger.syslog.host,
        port: engineSettings.logger.syslog.port,
        protocol: engineSettings.logger.syslog.protocol,
        certificateValidation: engineSettings.logger.syslog.certificateValidation,
        trustedCertificateId: engineSettings.logger.syslog.trustedCertificateId,
        clientCertificateId: engineSettings.logger.syslog.clientCertificateId
      }
    }
  };
};

/** Whether the web server must restart: the authentication token duration is read at each sign in. */
const webServerChanged = (previous: EngineSettings['webServer'], next: EngineSettings['webServer']): boolean =>
  previous.port !== next.port || JSON.stringify(previous.https) !== JSON.stringify(next.https);

/** An empty secret in an API command keeps the current one; a new one is encrypted. */
const encryptedOrCurrent = (secret: string | null | undefined, current: string | null): string | null =>
  secret ? encryptionService.encryptText(secret) : current;

/** Same for the password of Loki, the current one being kept for the server it was saved for only (see `keepSavedSecret`). */
const lokiPasswordOrCurrent = (loki: EngineLoggerCommandDTO['loki'], current: EngineSettings['logger']['loki']): string | null =>
  loki.password
    ? encryptionService.encryptText(loki.password)
    : keepSavedSecretOfUrl('password', current.password, loki.address, current.address, !!loki.username);

/** Same for the password of the upstream proxy of the forward proxy. */
const forwardPasswordOrCurrent = (
  forward: EngineProxyCommandDTO['forward'],
  current: EngineSettings['proxyServer']['forward']
): string | null =>
  forward?.password
    ? encryptionService.encryptText(forward.password)
    : keepSavedSecretOfUrl('password', current.password, forward?.url, current.url, !!forward?.enabled && !!forward.username);

/** Same for the proxy server password, which is hashed instead: it is only ever checked, never sent. */
const hashedOrCurrent = async (secret: string | null | undefined, current: string | null): Promise<string | null> =>
  secret ? await argon2.hash(secret) : current;

/**
 * A proxy server is enabled with the credentials its clients authenticate with, and the destinations it forwards their
 * requests to: it neither relays the requests of anyone nor reaches every host of the network
 * @throws OIBusValidationError when an enabled proxy server has no username, no password or no allowed destination
 */
export const assertProxyServerIsRestricted = (proxyServer: EngineSettings['proxyServer']): void => {
  if (!proxyServer.enabled) {
    return;
  }
  if (!proxyServer.username || !proxyServer.password) {
    throw new OIBusValidationError('The proxy server requires a username and a password to be enabled');
  }
  if (proxyServer.allowedDestinations.length === 0) {
    throw new OIBusValidationError('The proxy server requires at least one allowed destination to be enabled');
  }
};

/**
 * Whether saving `after` enables the proxy server, or changes who may use it or where it forwards requests to (an empty
 * username being none)
 */
const proxyServerRestrictionsChange = (before: EngineSettings['proxyServer'], after: EngineSettings['proxyServer']): boolean =>
  (after.enabled && !before.enabled) ||
  (before.username || null) !== (after.username || null) ||
  (before.password || null) !== (after.password || null) ||
  !isDeepStrictEqual(before.allowedDestinations, after.allowedDestinations);

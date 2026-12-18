import './pkg-subpath-imports';

import path from 'node:path';

import DataStreamEngine from './engine/data-stream-engine';
import {
  migrateCrypto,
  migrateDataFolder,
  migrateEntities,
  migrateLogs,
  migrateMetrics,
  migrateSouthCache
} from './migration/migration-service';
import ApiTokenService from './service/api-token.service';
import CleanupService from './service/cache/cleanup.service';
import CertificateService, { assertCertificateUsable } from './service/certificate.service';
import ConfigImportService from './service/config-transfer/config-import.service';
import ConfigTransferService from './service/config-transfer/config-transfer.service';
import ConfigTransferBuilderService from './service/config-transfer/config-transfer-builder.service';
import ConfigurationWorkflowService from './service/configuration-workflow.service';
import ConfigurationWorkflowRunService from './service/configuration-workflow-run.service';
import { encryptionService } from './service/encryption.service';
import HistoryQueryService from './service/history-query.service';
import { CONFIG_DATABASE_NAME, InitFileError, isNewOIBus, prepareInitFile, toInitConfig } from './service/init-file';
import InitFileService, { loadInitFile } from './service/init-file.service';
import LogService from './service/log.service';
import { loggerService } from './service/logger/logger.service';
import MetricsHistoryService from './service/metrics/metrics-history.service';
import MetricsHistoryReadService from './service/metrics-history-read.service';
import NorthService from './service/north.service';
import OIAnalyticsClient from './service/oia/oianalytics-client.service';
import OIAnalyticsCommandService from './service/oia/oianalytics-command.service';
import OIAnalyticsMessageService from './service/oia/oianalytics-message.service';
import OianalyticsRegistrationService from './service/oia/oianalytics-registration.service';
import OIAnalyticsSessionService from './service/oia/oianalytics-session.service';
import OIBusService from './service/oibus.service';
import RepositoryService from './service/repository.service';
import RetentionCleanupService from './service/retention-cleanup.service';
import ScanModeService from './service/scan-mode.service';
import SouthService from './service/south.service';
import TransformerService from './service/transformer.service';
import UserService from './service/user.service';
import UserSessionService from './service/user-session.service';
import { createFolder, createOwnerOnlyFile, getCommandLineArguments, getOIBusInfo, readInitConfig } from './service/utils';
import { toRevocationList } from './service/utils-certificate';
import { applyStandardCertificateAuthorities, logCertificateAuthorities } from './service/utils-certificate-authorities';
import { setReachedServerListener, toHostName } from './service/utils-tls';
import JoiValidator from './web-server/controllers/validators/joi.validator';
import WebServer from './web-server/web-server';

const CONFIG_DATABASE = CONFIG_DATABASE_NAME;
const CRYPTO_DATABASE = 'crypto.db';
const CACHE_FOLDER = './cache';
const CACHE_DATABASE = 'cache.db';
const LOG_FOLDER_NAME = 'logs';
const LOG_DB_NAME = 'logs.db';
const METRICS_DB_NAME = 'metrics.db';
const HELPERS_FOLDER = 'helpers';
// The Windows drivers (@oibus/oledb, @oibus/opc-classic, @oibus/pi) copy their helper executable out of the OIBus binary
// before running it, and check its SHA-256 first. They copy it into the data folder rather than the temporary folder of
// the operating system, which other users can write to. A variable already set is kept.
const HELPER_EXTRACT_DIR_VARIABLES = ['OIBUS_OLEDB_EXTRACT_DIR', 'OIBUS_OPC_CLASSIC_EXTRACT_DIR', 'OIBUS_PI_EXTRACT_DIR'];

/**
 * Writes the init file of a new OIBus in its data folder, for the installers (`--prepareInit`), then stops: with the code 1
 * when the init file is not valid
 * @param source the init file given, or null for the template
 */
async function prepareInit(dataFolder: string, source: string | null): Promise<void> {
  try {
    if (await prepareInitFile(dataFolder, source, readInitConfig(), new JoiValidator())) {
      console.info(`Init file written in ${dataFolder}: OIBus applies it at its first start`);
    } else {
      console.info(`${dataFolder} already has an OIBus configuration: no init file is written`);
    }
    process.exit(0);
  } catch (error: unknown) {
    console.error(error instanceof InitFileError ? error.message : `Could not write the init file: ${(error as Error).message}`);
    process.exit(1);
  }
}

export async function bootstrap(): Promise<void> {
  const { configFile, version, ignoreIpFilters, ignoreRemoteUpdate, launcherVersion, prepareInit: initSource } = getCommandLineArguments();
  if (initSource !== null) {
    return prepareInit(path.resolve(configFile), typeof initSource === 'string' ? path.resolve(initSource) : null);
  }

  const binaryFolder = process.cwd();

  const baseDir = path.resolve(configFile);
  console.info(
    `Starting OIBus with launcherVersion = ${launcherVersion}, ignoreIpFilters = ${ignoreIpFilters}, ignoreRemoteUpdate = ${ignoreRemoteUpdate} and data folder directory ${baseDir}...`
  );
  process.chdir(baseDir);

  // Create the base cache folder
  await createFolder(CACHE_FOLDER);
  await createFolder(LOG_FOLDER_NAME);
  await createFolder(HELPERS_FOLDER);
  for (const variable of HELPER_EXTRACT_DIR_VARIABLES) {
    process.env[variable] ||= path.resolve(HELPERS_FOLDER);
  }

  // Before it is created below: the init file is applied to a new OIBus only
  const newOIBus = isNewOIBus(process.cwd());

  // The configuration (encrypted secrets, password hashes) and the key of the secrets are created for the user running
  // OIBus only
  await createOwnerOnlyFile(path.resolve(CONFIG_DATABASE));
  await createOwnerOnlyFile(path.resolve(CRYPTO_DATABASE));

  // run migrations
  await migrateDataFolder(path.resolve(CONFIG_DATABASE));
  await migrateEntities(path.resolve(CONFIG_DATABASE));
  await migrateLogs(path.resolve(LOG_FOLDER_NAME, LOG_DB_NAME));
  await migrateMetrics(path.resolve(LOG_FOLDER_NAME, METRICS_DB_NAME));
  await migrateCrypto(path.resolve(CRYPTO_DATABASE));
  await migrateSouthCache(path.resolve(CACHE_FOLDER, CACHE_DATABASE));

  // The init file of an installer, else the environment of a Docker container
  const initFile = await loadInitFile(newOIBus, new JoiValidator());
  const initConfig = initFile && newOIBus ? toInitConfig(initFile) : readInitConfig();

  const repositoryService = new RepositoryService(
    path.resolve(CONFIG_DATABASE),
    path.resolve(LOG_FOLDER_NAME, LOG_DB_NAME),
    path.resolve(LOG_FOLDER_NAME, METRICS_DB_NAME),
    path.resolve(CRYPTO_DATABASE),
    path.resolve(CACHE_FOLDER, CACHE_DATABASE),
    launcherVersion,
    initConfig
  );

  const oibusSettings = repositoryService.engineRepository.get();
  if (!oibusSettings) {
    console.error('Error while loading OIBus settings from database');
    return;
  }
  console.info(`OIBus settings loaded. OIBus ID: ${oibusSettings.id} ; OIBus name : ${oibusSettings.general.name}.`);

  if (!repositoryService.cryptoRepository.getCryptoSettings(oibusSettings.id)) {
    repositoryService.cryptoRepository.createCryptoSettings(oibusSettings.id);
  }
  const cryptoSettings = repositoryService.cryptoRepository.getCryptoSettings(oibusSettings.id);
  if (!cryptoSettings) {
    console.error('Error while loading OIBus crypto settings from database');
    return;
  }
  encryptionService.init(cryptoSettings);

  if (version) {
    console.info(`OIBus version: ${oibusSettings.version}`);
    console.info(`Launcher version: ${launcherVersion}`);
    process.exit(0);
  }

  await createFolder(LOG_FOLDER_NAME);
  loggerService.init(path.resolve(LOG_FOLDER_NAME), path.resolve(CONFIG_DATABASE));
  await loggerService.start(oibusSettings, repositoryService.oianalyticsRegistrationRepository.get()!);
  // Before any TLS connection of this thread: the registration, the connectors... without the ones revoked in the store
  logCertificateAuthorities(
    applyStandardCertificateAuthorities(
      oibusSettings.general.standardCertificateAuthorities,
      toRevocationList(repositoryService.certificateRepository.list().filter(certificate => certificate.status === 'revoked'))
    ),
    loggerService.createChildLogger('internal')
  );

  // the certificate the registration validates OIAnalytics against, refused once revoked, and the certificates revoked, refused
  // whatever the validation
  const oIAnalyticsClient = new OIAnalyticsClient({
    getTrustedCertificate: certificateId => {
      const certificate = repositoryService.certificateRepository.findById(certificateId);
      if (!certificate) {
        throw new Error(`Certificate "${certificateId}" not found`);
      }
      assertCertificateUsable(certificate, 'trust');
      return certificate;
    },
    getRevocationList: () =>
      toRevocationList(repositoryService.certificateRepository.list().filter(certificate => certificate.status === 'revoked'))
  });

  const oIAnalyticsRegistrationService = new OianalyticsRegistrationService(
    new JoiValidator(),
    oIAnalyticsClient,
    repositoryService.oianalyticsRegistrationRepository,
    repositoryService.engineRepository,
    repositoryService.certificateRepository,
    loggerService.createChildLogger('internal')
  );
  oIAnalyticsRegistrationService.start();

  const configTransferBuilderService = new ConfigTransferBuilderService(
    repositoryService.engineRepository,
    repositoryService.scanModeRepository,
    repositoryService.certificateRepository,
    repositoryService.userRepository,
    repositoryService.southConnectorRepository,
    repositoryService.northConnectorRepository,
    repositoryService.historyQueryRepository,
    repositoryService.transformerRepository,
    repositoryService.configurationWorkflowRepository,
    ignoreIpFilters,
    ignoreRemoteUpdate
  );

  const oIAnalyticsMessageService = new OIAnalyticsMessageService(
    repositoryService.oianalyticsMessageRepository,
    oIAnalyticsRegistrationService,
    oIAnalyticsClient,
    configTransferBuilderService
  );

  // The connectors and the web server read the certificates of the store through it
  const certificateService = new CertificateService(
    new JoiValidator(),
    repositoryService.certificateRepository,
    oIAnalyticsMessageService,
    loggerService.createChildLogger('internal')
  );

  const configTransferService = new ConfigTransferService(
    configTransferBuilderService,
    repositoryService.engineRepository,
    oIAnalyticsRegistrationService
  );

  const configImportService = new ConfigImportService(
    new JoiValidator(),
    repositoryService.oibusConfigDatabase,
    repositoryService.scanModeRepository,
    repositoryService.certificateRepository,
    repositoryService.transformerRepository,
    repositoryService.southConnectorRepository,
    repositoryService.northConnectorRepository,
    repositoryService.historyQueryRepository,
    repositoryService.userRepository,
    repositoryService.configurationWorkflowRepository,
    repositoryService.engineRepository
  );

  const dataStreamEngine = new DataStreamEngine(
    repositoryService.northConnectorRepository,
    repositoryService.northMetricsRepository,
    repositoryService.southConnectorRepository,
    repositoryService.southMetricsRepository,
    repositoryService.historyQueryRepository,
    repositoryService.historyQueryMetricsRepository,
    repositoryService.southCacheRepository,
    certificateService,
    repositoryService.oianalyticsRegistrationRepository,
    oIAnalyticsMessageService,
    repositoryService.scanModeRepository,
    repositoryService.configurationWorkflowRepository
  );

  const transformerService = new TransformerService(
    new JoiValidator(),
    repositoryService.transformerRepository,
    oIAnalyticsMessageService,
    dataStreamEngine
  );

  const northService = new NorthService(
    new JoiValidator(),
    repositoryService.northConnectorRepository,
    repositoryService.southConnectorRepository,
    repositoryService.southItemGroupRepository,
    repositoryService.northMetricsRepository,
    repositoryService.scanModeRepository,
    repositoryService.logRepository,
    certificateService,
    repositoryService.oianalyticsRegistrationRepository,
    oIAnalyticsMessageService,
    transformerService,
    dataStreamEngine
  );
  const southService = new SouthService(
    new JoiValidator(),
    repositoryService.southConnectorRepository,
    repositoryService.logRepository,
    repositoryService.southMetricsRepository,
    repositoryService.southCacheRepository,
    repositoryService.scanModeRepository,
    repositoryService.oianalyticsRegistrationRepository,
    certificateService,
    oIAnalyticsMessageService,
    dataStreamEngine,
    repositoryService.southItemGroupRepository,
    transformerService,
    repositoryService.northConnectorRepository,
    repositoryService.oibusConfigDatabase
  );
  const configurationWorkflowService = new ConfigurationWorkflowService(
    repositoryService.configurationWorkflowRepository,
    repositoryService.southConnectorRepository,
    repositoryService.scanModeRepository,
    dataStreamEngine,
    oIAnalyticsRegistrationService
  );
  const configurationWorkflowRunService = new ConfigurationWorkflowRunService(
    configurationWorkflowService,
    repositoryService.workflowRunRepository,
    repositoryService.itemPointMetadataRepository,
    repositoryService.southConnectorRepository,
    southService,
    dataStreamEngine,
    oIAnalyticsMessageService,
    oIAnalyticsRegistrationService
  );
  // DataStreamEngine.onScanModeTriggered needs to reach ConfigurationWorkflowRunService.runScheduled
  // to fire a scheduled workflow run, but ConfigurationWorkflowRunService itself depends on
  // dataStreamEngine (constructed above) - a lazy callback sidesteps the resulting cycle.
  dataStreamEngine.setWorkflowRunCallback((southId, workflowId) => configurationWorkflowRunService.runScheduled(southId, workflowId));
  const historyQueryService = new HistoryQueryService(
    new JoiValidator(),
    repositoryService.historyQueryRepository,
    repositoryService.northConnectorRepository,
    repositoryService.southConnectorRepository,
    repositoryService.scanModeRepository,
    repositoryService.logRepository,
    repositoryService.historyQueryMetricsRepository,
    southService,
    northService,
    transformerService,
    oIAnalyticsMessageService,
    dataStreamEngine
  );

  const userService = new UserService(new JoiValidator(), repositoryService.userRepository);
  const apiTokenService = new ApiTokenService(new JoiValidator(), repositoryService.apiTokenRepository, repositoryService.userRepository);
  const userSessionService = new UserSessionService(repositoryService.userSessionRepository, repositoryService.userRepository);
  const logService = new LogService(new JoiValidator(), repositoryService.logRepository);
  const oIBusService = new OIBusService(
    new JoiValidator(),
    repositoryService.engineRepository,
    repositoryService.engineMetricsRepository,
    certificateService,
    oIAnalyticsRegistrationService,
    oIAnalyticsMessageService,
    southService,
    northService,
    historyQueryService,
    transformerService,
    userService,
    dataStreamEngine,
    ignoreIpFilters,
    ignoreRemoteUpdate
  );
  // a certificate revoked or reinstated: what uses it restarts, and a certification authority changes the ones the standard
  // validation trusts
  certificateService.setRevocationListener((usages, revoked, certificate) =>
    dataStreamEngine.restartCertificateUsers(usages, revoked, oIBusService.refreshStandardCertificateAuthorities(certificate))
  );
  // a certification authority OIAnalytics is reached through cannot be revoked: the ones of its last chain are kept across
  // restarts
  const registrationRepository = repositoryService.oianalyticsRegistrationRepository;
  const getRegistrationHost = () => {
    const registration = registrationRepository.get();
    return registration?.status === 'REGISTERED' ? toHostName(registration.host) : null;
  };
  let reachedAuthorities = registrationRepository.getReachedAuthorities();
  certificateService.setRegistrationReach(() => {
    const host = getRegistrationHost();
    return host ? { host, authorities: reachedAuthorities?.host === host ? reachedAuthorities.authorities : [] } : null;
  });
  setReachedServerListener((hostname, authorities) => {
    // called by the validation of a certificate, which Node.js runs without catching its errors: one would stop OIBus
    try {
      const unchanged =
        reachedAuthorities?.host === hostname && [...reachedAuthorities.authorities].sort().join() === [...authorities].sort().join();
      if (!unchanged && hostname === getRegistrationHost()) {
        reachedAuthorities = { host: hostname, authorities };
        registrationRepository.setReachedAuthorities(reachedAuthorities);
      }
    } catch (error: unknown) {
      loggerService.logger.error(
        `Could not keep the certification authorities through which ${hostname} was reached: ${(error as Error).message}`
      );
    }
  });
  await oIBusService.start();

  const scanModeService = new ScanModeService(
    new JoiValidator(),
    repositoryService.scanModeRepository,
    repositoryService.southConnectorRepository,
    repositoryService.southCacheRepository,
    oIAnalyticsMessageService,
    dataStreamEngine
  );
  const oIAnalyticsSessionService = new OIAnalyticsSessionService(
    oIAnalyticsRegistrationService,
    oIAnalyticsClient,
    southService,
    northService,
    historyQueryService,
    configurationWorkflowRunService,
    loggerService.createChildLogger('internal'),
    path.resolve(CACHE_FOLDER, 'tmp')
  );
  const oIAnalyticsCommandService = new OIAnalyticsCommandService(
    repositoryService.oianalyticsCommandRepository,
    oIAnalyticsRegistrationService,
    oIAnalyticsMessageService,
    oIAnalyticsClient,
    oIBusService,
    scanModeService,
    certificateService,
    southService,
    northService,
    historyQueryService,
    transformerService,
    configImportService,
    oIAnalyticsSessionService,
    loggerService.createChildLogger('internal'),
    binaryFolder,
    path.resolve(LOG_FOLDER_NAME, LOG_DB_NAME),
    path.resolve(CACHE_FOLDER, 'tmp'),
    ignoreRemoteUpdate,
    launcherVersion
  );
  await oIAnalyticsCommandService.start();
  oIAnalyticsMessageService.start(); // Start after command to send the full config with a new version after an update

  const cleanupService = new CleanupService(
    loggerService.createChildLogger('internal'),
    './',
    repositoryService.historyQueryRepository,
    repositoryService.northConnectorRepository,
    repositoryService.southConnectorRepository,
    repositoryService.oianalyticsMessageRepository,
    repositoryService.oianalyticsCommandRepository,
    dataStreamEngine
  );
  await cleanupService.start();

  const retentionCleanupService = new RetentionCleanupService(
    repositoryService.auditRepository,
    repositoryService.metricsHistoryRepository,
    repositoryService.engineRepository
  );
  await retentionCleanupService.start();

  const metricsHistoryService = new MetricsHistoryService(
    repositoryService.metricsHistoryRepository,
    dataStreamEngine,
    {
      registrationRepository: repositoryService.oianalyticsRegistrationRepository,
      messageRepository: repositoryService.oianalyticsMessageRepository,
      commandRepository: repositoryService.oianalyticsCommandRepository,
      client: oIAnalyticsClient
    },
    {
      dataFolder: baseDir,
      databases: {
        config: path.resolve(CONFIG_DATABASE),
        cache: path.resolve(CACHE_FOLDER, CACHE_DATABASE),
        logs: path.resolve(LOG_FOLDER_NAME, LOG_DB_NAME),
        metrics: path.resolve(LOG_FOLDER_NAME, METRICS_DB_NAME)
      }
    }
  );
  metricsHistoryService.start();

  // Before the web server starts: it serves the configuration of the file once applied
  const initFileService = new InitFileService(
    oIBusService,
    scanModeService,
    northService,
    southService,
    oIAnalyticsRegistrationService,
    loggerService.createChildLogger('internal')
  );
  if (initFile) {
    await initFileService.start(initFile, newOIBus);
  }

  const server = new WebServer(
    // Read again: OIBus generates the certificate of the web server of a new OIBus when it starts
    oIBusService.getEngineSettings().webServer,
    repositoryService.auditService,
    scanModeService,
    certificateService,
    logService,
    new MetricsHistoryReadService(repositoryService.metricsHistoryRepository),
    userService,
    apiTokenService,
    userSessionService,
    oIAnalyticsRegistrationService,
    oIAnalyticsCommandService,
    oIBusService,
    southService,
    northService,
    transformerService,
    historyQueryService,
    configurationWorkflowService,
    configurationWorkflowRunService,
    configTransferService,
    configImportService,
    ignoreIpFilters,
    // In the data folder rather than the temporary folder of the system, which other users can read and may be held in memory
    path.resolve(CACHE_FOLDER, 'tmp', 'uploads'),
    loggerService.createChildLogger('internal', 'web-server')
  );
  await server.init();

  let stopping = false;
  const stopEverything = async (signal: string) => {
    if (stopping) return;
    console.info(`${signal} received. Stopping everything.`);
    stopping = true;
    await oIAnalyticsSessionService.stop();
    await southService.closeAllExploreSessions();
    await oIBusService.stop();
    await oIAnalyticsCommandService.stop();
    await oIAnalyticsMessageService.stop();
    await server.stop();
    await cleanupService.stop();
    await retentionCleanupService.stop();
    oIAnalyticsRegistrationService.stop();
    initFileService.stop();
    // Last, to keep what was done and logged while stopping
    metricsHistoryService.stop();
    await loggerService.stop();
    console.info('OIBus stopped');
    stopping = false;
    process.exit();
  };
  // Catch Ctrl+C and termination signals to properly stop the Engine
  process.on('SIGINT', () => stopEverything('SIGINT (Ctrl+C)'));
  process.on('SIGTERM', () => stopEverything('SIGTERM'));

  const updatedOIBusSettings = repositoryService.engineRepository.get()!;
  loggerService.logger.info(
    `OIBus fully started: ${JSON.stringify(getOIBusInfo(updatedOIBusSettings, ignoreIpFilters, ignoreRemoteUpdate))}`
  );
  console.info(`OIBus fully started: ${JSON.stringify(getOIBusInfo(updatedOIBusSettings, ignoreIpFilters, ignoreRemoteUpdate))}`);
}

// Only auto-run when invoked as the application entry point, not when imported in tests.
export function runAsMain(): boolean {
  const isMain = process.argv[1] != null && (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));
  if (isMain) {
    bootstrap().catch(console.error);
  }
  return isMain;
}

runAsMain();

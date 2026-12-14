import type { Database as DatabaseType } from 'better-sqlite3';
import Database from 'better-sqlite3';

import type { OIBusInitConfig } from '../model/oibus-init-config.model';
import SouthCacheRepository from '../repository/cache/south-cache.repository';
import ApiTokenRepository from '../repository/config/api-token.repository';
import AuditRepository from '../repository/config/audit.repository';
import CertificateRepository from '../repository/config/certificate.repository';
import ConfigurationWorkflowRepository from '../repository/config/configuration-workflow.repository';
import EngineRepository from '../repository/config/engine.repository';
import HistoryQueryRepository from '../repository/config/history-query.repository';
import ItemPointMetadataRepository from '../repository/config/item-point-metadata.repository';
import NorthConnectorRepository from '../repository/config/north-connector.repository';
import OIAnalyticsCommandRepository from '../repository/config/oianalytics-command.repository';
import OIAnalyticsMessageRepository from '../repository/config/oianalytics-message.repository';
import OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import ScanModeRepository from '../repository/config/scan-mode.repository';
import SouthConnectorRepository from '../repository/config/south-connector.repository';
import SouthItemGroupRepository from '../repository/config/south-item-group.repository';
import TransformerRepository from '../repository/config/transformer.repository';
import UserRepository from '../repository/config/user.repository';
import UserSessionRepository from '../repository/config/user-session.repository';
import WorkflowRunRepository from '../repository/config/workflow-run.repository';
import CryptoRepository from '../repository/crypto/crypto.repository';
import LogRepository from '../repository/logs/log.repository';
import EngineMetricsRepository from '../repository/metrics/engine-metrics.repository';
import HistoryQueryMetricsRepository from '../repository/metrics/history-query-metrics.repository';
import MetricsHistoryRepository from '../repository/metrics/metrics-history.repository';
import NorthConnectorMetricsRepository from '../repository/metrics/north-connector-metrics.repository';
import SouthConnectorMetricsRepository from '../repository/metrics/south-connector-metrics.repository';
import AuditService from './audit.service';

export default class RepositoryService {
  private readonly oibusDatabase;
  private readonly logsDatabase;
  private readonly metricsDatabase;
  private readonly cryptoDatabase;
  private readonly cacheDatabase;

  private readonly _auditRepository: AuditRepository;
  private readonly _auditService: AuditService;
  private readonly _engineRepository: EngineRepository;
  private readonly _cryptoRepository: CryptoRepository;
  private readonly _scanModeRepository: ScanModeRepository;
  private readonly _certificateRepository: CertificateRepository;
  private readonly _northConnectorRepository: NorthConnectorRepository;
  private readonly _southConnectorRepository: SouthConnectorRepository;
  private readonly _southItemGroupRepository: SouthItemGroupRepository;
  private readonly _configurationWorkflowRepository: ConfigurationWorkflowRepository;
  private readonly _workflowRunRepository: WorkflowRunRepository;
  private readonly _itemPointMetadataRepository: ItemPointMetadataRepository;
  private readonly _logRepository: LogRepository;
  private readonly _southMetricsRepository: SouthConnectorMetricsRepository;
  private readonly _engineMetricsRepository: EngineMetricsRepository;
  private readonly _southCacheRepository: SouthCacheRepository;
  private readonly _northMetricsRepository: NorthConnectorMetricsRepository;
  private readonly _historyQueryMetricsRepository: HistoryQueryMetricsRepository;
  private readonly _metricsHistoryRepository: MetricsHistoryRepository;
  private readonly _historyQueryRepository: HistoryQueryRepository;
  private readonly _userRepository: UserRepository;
  private readonly _apiTokenRepository: ApiTokenRepository;
  private readonly _userSessionRepository: UserSessionRepository;
  private readonly _oianalyticsRegistrationRepository: OIAnalyticsRegistrationRepository;
  private readonly _oianalyticsCommandRepository: OIAnalyticsCommandRepository;
  private readonly _oianalyticsMessageRepository: OIAnalyticsMessageRepository;
  private readonly _transformerRepository: TransformerRepository;

  constructor(
    oibusDatabasePath: string,
    logsDatabasePath: string,
    metricsDatabasePath: string,
    cryptoDatabasePath: string,
    cacheDatabasePath: string,
    launcherVersion: string,
    initConfig: OIBusInitConfig = {}
  ) {
    this.oibusDatabase = Database(oibusDatabasePath);
    this.metricsDatabase = Database(metricsDatabasePath);
    this.cryptoDatabase = Database(cryptoDatabasePath);
    this.cacheDatabase = Database(cacheDatabasePath);
    this.logsDatabase = Database(logsDatabasePath);
    // Enable WAL mode and set busy timeout because this database is used in two separates threads (main thread and logger)
    this.logsDatabase.pragma('journal_mode = WAL');
    this.logsDatabase.pragma('busy_timeout = 5000');
    // WAL + NORMAL synchronous removes per-upsert fsync from the event loop.
    // cache.db receives a tracked-instant upsert on every south scan (can be 1 Hz+);
    this.cacheDatabase.pragma('journal_mode = WAL');
    this.cacheDatabase.pragma('synchronous = NORMAL');
    // metrics.db receives a metrics update on every scan and every north send.
    // WAL checkpoints asynchronously so writers never block readers.
    this.metricsDatabase.pragma('journal_mode = WAL');
    this.metricsDatabase.pragma('synchronous = NORMAL');

    this._auditRepository = new AuditRepository(this.oibusDatabase);
    this._auditService = new AuditService(this._auditRepository);

    this._scanModeRepository = new ScanModeRepository(this.oibusDatabase, this._auditService);
    this._certificateRepository = new CertificateRepository(this.oibusDatabase, this._auditService);
    this._engineRepository = new EngineRepository(
      this.oibusDatabase,
      this._auditService,
      launcherVersion,
      initConfig.port,
      initConfig.engineName,
      initConfig.https
    );
    this._northConnectorRepository = new NorthConnectorRepository(this.oibusDatabase, this._auditService);
    this._southConnectorRepository = new SouthConnectorRepository(this.oibusDatabase, this._auditService);
    this._southItemGroupRepository = new SouthItemGroupRepository(this.oibusDatabase, this._auditService);
    this._configurationWorkflowRepository = new ConfigurationWorkflowRepository(this.oibusDatabase, this._auditService);
    this._workflowRunRepository = new WorkflowRunRepository(this.oibusDatabase);
    this._itemPointMetadataRepository = new ItemPointMetadataRepository(this.oibusDatabase);
    this._historyQueryRepository = new HistoryQueryRepository(this.oibusDatabase, this._auditService);
    this._userRepository = new UserRepository(this.oibusDatabase, this._auditService, initConfig.adminUsername, initConfig.adminPassword);
    this._apiTokenRepository = new ApiTokenRepository(this.oibusDatabase, this._auditService);
    this._userSessionRepository = new UserSessionRepository(this.oibusDatabase, this._auditService);
    this._oianalyticsRegistrationRepository = new OIAnalyticsRegistrationRepository(this.oibusDatabase, this._auditService);
    this._oianalyticsCommandRepository = new OIAnalyticsCommandRepository(this.oibusDatabase);
    this._oianalyticsMessageRepository = new OIAnalyticsMessageRepository(this.oibusDatabase);
    this._transformerRepository = new TransformerRepository(this.oibusDatabase, this._auditService);

    this._cryptoRepository = new CryptoRepository(this.cryptoDatabase);

    this._southCacheRepository = new SouthCacheRepository(this.cacheDatabase);

    this._logRepository = new LogRepository(this.logsDatabase);

    this._engineMetricsRepository = new EngineMetricsRepository(this.metricsDatabase);
    this._southMetricsRepository = new SouthConnectorMetricsRepository(this.metricsDatabase);
    this._northMetricsRepository = new NorthConnectorMetricsRepository(this.metricsDatabase);
    this._historyQueryMetricsRepository = new HistoryQueryMetricsRepository(this.metricsDatabase);
    this._metricsHistoryRepository = new MetricsHistoryRepository(this.metricsDatabase);
  }

  /**
   * The raw config database handle, exposed so a caller that needs to span several repositories in
   * one atomic operation (config import's transactional wipe+recreate) can wrap them in a single
   * `database.transaction()` — nested `.transaction()` calls made by the individual repository
   * methods then run as SAVEPOINTs against this same connection instead of their own top-level
   * transaction, so a failure partway through still rolls back everything.
   */
  get oibusConfigDatabase(): DatabaseType {
    return this.oibusDatabase;
  }

  get auditRepository(): AuditRepository {
    return this._auditRepository;
  }

  get auditService(): AuditService {
    return this._auditService;
  }

  get cryptoRepository(): CryptoRepository {
    return this._cryptoRepository;
  }

  get userRepository(): UserRepository {
    return this._userRepository;
  }

  get apiTokenRepository(): ApiTokenRepository {
    return this._apiTokenRepository;
  }

  get userSessionRepository(): UserSessionRepository {
    return this._userSessionRepository;
  }

  get logRepository(): LogRepository {
    return this._logRepository;
  }

  get southMetricsRepository(): SouthConnectorMetricsRepository {
    return this._southMetricsRepository;
  }

  get engineMetricsRepository(): EngineMetricsRepository {
    return this._engineMetricsRepository;
  }

  get oianalyticsRegistrationRepository(): OIAnalyticsRegistrationRepository {
    return this._oianalyticsRegistrationRepository;
  }

  get oianalyticsCommandRepository(): OIAnalyticsCommandRepository {
    return this._oianalyticsCommandRepository;
  }

  get oianalyticsMessageRepository(): OIAnalyticsMessageRepository {
    return this._oianalyticsMessageRepository;
  }

  get southCacheRepository(): SouthCacheRepository {
    return this._southCacheRepository;
  }

  get northMetricsRepository(): NorthConnectorMetricsRepository {
    return this._northMetricsRepository;
  }

  get historyQueryMetricsRepository(): HistoryQueryMetricsRepository {
    return this._historyQueryMetricsRepository;
  }

  get metricsHistoryRepository(): MetricsHistoryRepository {
    return this._metricsHistoryRepository;
  }

  get engineRepository(): EngineRepository {
    return this._engineRepository;
  }

  get scanModeRepository(): ScanModeRepository {
    return this._scanModeRepository;
  }

  get certificateRepository(): CertificateRepository {
    return this._certificateRepository;
  }

  get northConnectorRepository(): NorthConnectorRepository {
    return this._northConnectorRepository;
  }

  get southConnectorRepository(): SouthConnectorRepository {
    return this._southConnectorRepository;
  }

  get southItemGroupRepository(): SouthItemGroupRepository {
    return this._southItemGroupRepository;
  }

  get configurationWorkflowRepository(): ConfigurationWorkflowRepository {
    return this._configurationWorkflowRepository;
  }

  get workflowRunRepository(): WorkflowRunRepository {
    return this._workflowRunRepository;
  }

  get itemPointMetadataRepository(): ItemPointMetadataRepository {
    return this._itemPointMetadataRepository;
  }

  get historyQueryRepository(): HistoryQueryRepository {
    return this._historyQueryRepository;
  }

  get transformerRepository(): TransformerRepository {
    return this._transformerRepository;
  }

  close(): void {
    this.oibusDatabase.close();
    this.metricsDatabase.close();
    this.cryptoDatabase.close();
    this.cacheDatabase.close();
    this.logsDatabase.close();
  }
}

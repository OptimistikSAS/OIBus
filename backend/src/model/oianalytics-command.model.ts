import type { CertificateCommandDTO, CertificateRevokeCommandDTO } from '../../shared/model/api/certificate.model';
import type {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO
} from '../../shared/model/api/engine.model';
import type { HistoryQueryCommandDTO, HistoryQueryItemCommandDTO } from '../../shared/model/api/history-query.model';
import type { NorthConnectorCommandDTO } from '../../shared/model/api/north-connector.model';
import type { ScanModeCommandDTO } from '../../shared/model/api/scan-mode.model';
import type { SouthConnectorCommandDTO, SouthConnectorItemCommandDTO } from '../../shared/model/api/south-connector.model';
import type { CustomTransformerCommandDTO, TransformerTestRequest } from '../../shared/model/api/transformer.model';
import type {
  CacheContentUpdateCommand,
  CacheSearchParam,
  DataFolderType,
  RegistrationCommandPermissions
} from '../../shared/model/domain/engine.model';
import type { HistoryQueryStatus } from '../../shared/model/domain/history-query.model';
import type { SouthConnectorItemTestingSettings } from '../../shared/model/domain/south-connector.model';
import type {
  CertificateImportCommandContentDTO,
  OIBusCommandStatus,
  OIBusCommandType,
  OIBusRevokeCertificateAuthorityCommandContent,
  OIBusTestTransformerItemCommandContent
} from '../../shared/model/oia/command.model';

import type { BaseEntity, Instant } from './types';

export interface BaseOIBusCommand extends BaseEntity {
  type: OIBusCommandType;
  ack: boolean;
  completedDate: Instant | null;
  retrievedDate: Instant | null;
  status: OIBusCommandStatus;
  result: string | null;
  targetVersion: string;
}

export interface OIBusUpdateVersionCommand extends BaseOIBusCommand {
  type: 'update-version';
  commandContent: {
    version: string;
    assetId: string;
    /** The SHA-256 digest of the release archive (see `OIBusUpdateVersionCommandDTO`), `null` when OIAnalytics did not send it */
    assetSha256: string | null;
    updateLauncher: boolean;
    backupFolders: string;
  };
}

export interface OIBusRestartEngineCommand extends BaseOIBusCommand {
  type: 'restart-engine';
}

export interface OIBusUpdateEngineGeneralCommand extends BaseOIBusCommand {
  type: 'update-engine-general';
  commandContent: EngineGeneralCommandDTO;
}

export interface OIBusUpdateEngineWebServerCommand extends BaseOIBusCommand {
  type: 'update-engine-web-server';
  commandContent: EngineWebServerCommandDTO;
}

export interface OIBusUpdateEngineProxyCommand extends BaseOIBusCommand {
  type: 'update-engine-proxy';
  commandContent: EngineProxyCommandDTO;
}

export interface OIBusUpdateEngineLoggerCommand extends BaseOIBusCommand {
  type: 'update-engine-logger';
  commandContent: EngineLoggerCommandDTO;
}

export interface OIBusUpdateEngineTransformationCommand extends BaseOIBusCommand {
  type: 'update-engine-transformation';
  commandContent: EngineTransformationCommandDTO;
}

export interface OIBusImportConfigurationCommand extends BaseOIBusCommand {
  type: 'import-configuration';
  commandContent: { fileId: string };
}

export interface OIBusOpenInteractiveSessionCommand extends BaseOIBusCommand {
  type: 'open-interactive-session';
  commandContent: { sessionId: string };
}

export interface OIBusDumpMemoryCommand extends BaseOIBusCommand {
  type: 'dump-memory';
}

export interface OIBusRetrieveLogsDatabaseCommand extends BaseOIBusCommand {
  type: 'retrieve-logs-database';
}

export interface OIBusUpdateRegistrationSettingsCommand extends BaseOIBusCommand {
  type: 'update-registration-settings';
  commandContent: {
    commandRefreshInterval: number;
    commandRetryInterval: number;
    messageRetryInterval: number;
    commandPermissions: RegistrationCommandPermissions;
  };
}

export interface OIBusCreateScanModeCommand extends BaseOIBusCommand {
  type: 'create-scan-mode';
  commandContent: ScanModeCommandDTO;
}

export interface OIBusUpdateScanModeCommand extends BaseOIBusCommand {
  type: 'update-scan-mode';
  scanModeId: string;
  commandContent: ScanModeCommandDTO;
}

export interface OIBusDeleteScanModeCommand extends BaseOIBusCommand {
  type: 'delete-scan-mode';
  scanModeId: string;
}

export interface OIBusCreateCertificateCommand extends BaseOIBusCommand {
  type: 'create-certificate';
  commandContent: CertificateCommandDTO;
}

export interface OIBusImportCertificateCommand extends BaseOIBusCommand {
  type: 'import-certificate';
  commandContent: CertificateImportCommandContentDTO;
}

export interface OIBusUpdateCertificateCommand extends BaseOIBusCommand {
  type: 'update-certificate';
  certificateId: string;
  commandContent: CertificateCommandDTO;
}

export interface OIBusDeleteCertificateCommand extends BaseOIBusCommand {
  type: 'delete-certificate';
  certificateId: string;
}

export interface OIBusRevokeCertificateCommand extends BaseOIBusCommand {
  type: 'revoke-certificate';
  certificateId: string;
  commandContent: CertificateRevokeCommandDTO;
}

export interface OIBusReinstateCertificateCommand extends BaseOIBusCommand {
  type: 'reinstate-certificate';
  certificateId: string;
}

export interface OIBusRevokeCertificateAuthorityCommand extends BaseOIBusCommand {
  type: 'revoke-certificate-authority';
  commandContent: OIBusRevokeCertificateAuthorityCommandContent;
}

export interface OIBusCreateSouthConnectorCommand extends BaseOIBusCommand {
  type: 'create-south';
  southConnectorId: string | null; // used to retrieve passwords in case of duplicate
  commandContent: SouthConnectorCommandDTO;
}

export interface OIBusUpdateSouthConnectorCommand extends BaseOIBusCommand {
  type: 'update-south';
  southConnectorId: string;
  commandContent: SouthConnectorCommandDTO;
}

export interface OIBusDeleteSouthConnectorCommand extends BaseOIBusCommand {
  type: 'delete-south';
  southConnectorId: string;
}

export interface OIBusTestSouthConnectorCommand extends BaseOIBusCommand {
  type: 'test-south-connection';
  targetVersion: string;
  southConnectorId: string;
  commandContent: SouthConnectorCommandDTO;
}

export interface OIBusTestSouthConnectorItemCommand extends BaseOIBusCommand {
  type: 'test-south-item';
  targetVersion: string;
  southConnectorId: string;
  itemId: string;
  commandContent: {
    southCommand: SouthConnectorCommandDTO;
    itemCommand: SouthConnectorItemCommandDTO;
    testingSettings: SouthConnectorItemTestingSettings;
  };
}

export interface OIBusUpdateSouthConnectorStatusCommand extends BaseOIBusCommand {
  type: 'update-south-status';
  southConnectorId: string;
  commandContent: {
    enabled: boolean;
  };
}

export interface OIBusCreateNorthConnectorCommand extends BaseOIBusCommand {
  type: 'create-north';
  northConnectorId: string | null; // used to retrieve passwords in case of duplicate
  commandContent: NorthConnectorCommandDTO;
}

export interface OIBusUpdateNorthConnectorCommand extends BaseOIBusCommand {
  type: 'update-north';
  northConnectorId: string;
  commandContent: NorthConnectorCommandDTO;
}

export interface OIBusDeleteNorthConnectorCommand extends BaseOIBusCommand {
  type: 'delete-north';
  northConnectorId: string;
}

export interface OIBusTestNorthConnectorCommand extends BaseOIBusCommand {
  type: 'test-north-connection';
  targetVersion: string;
  northConnectorId: string;
  commandContent: NorthConnectorCommandDTO;
}

export interface OIBusUpdateNorthConnectorStatusCommand extends BaseOIBusCommand {
  type: 'update-north-status';
  northConnectorId: string;
  commandContent: {
    enabled: boolean;
  };
}

export interface OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand extends BaseOIBusCommand {
  type: 'create-or-update-south-items-from-csv';
  southConnectorId: string;
  commandContent: {
    deleteItemsNotPresent: boolean;
    csvContent: string;
    delimiter: string;
  };
}

export interface OIBusCreateHistoryQueryCommand extends BaseOIBusCommand {
  type: 'create-history-query';
  northConnectorId: string | undefined; // used to retrieve passwords in case it is created from a north connector
  southConnectorId: string | undefined; // used to retrieve passwords in case it is created from a south connector
  historyQueryId: string | undefined; // used to retrieve passwords in case of duplicate
  commandContent: HistoryQueryCommandDTO;
}

export interface OIBusUpdateHistoryQueryCommand extends BaseOIBusCommand {
  type: 'update-history-query';
  historyQueryId: string;
  commandContent: {
    resetCache: boolean;
    historyQuery: HistoryQueryCommandDTO;
  };
}

export interface OIBusDeleteHistoryQueryCommand extends BaseOIBusCommand {
  type: 'delete-history-query';
  historyQueryId: string;
}

export interface OIBusTestHistoryQueryNorthConnectionCommand extends BaseOIBusCommand {
  type: 'test-history-query-north-connection';
  historyQueryId: string;
  northConnectorId: string | undefined;
  commandContent: HistoryQueryCommandDTO;
}

export interface OIBusTestHistoryQuerySouthConnectionCommand extends BaseOIBusCommand {
  type: 'test-history-query-south-connection';
  historyQueryId: string;
  southConnectorId: string | undefined;
  commandContent: HistoryQueryCommandDTO;
}

export interface OIBusTestHistoryQuerySouthItemCommand extends BaseOIBusCommand {
  type: 'test-history-query-south-item';
  historyQueryId: string;
  southConnectorId: string | undefined;
  itemId: string;
  commandContent: {
    historyCommand: HistoryQueryCommandDTO;
    itemCommand: HistoryQueryItemCommandDTO;
    testingSettings: SouthConnectorItemTestingSettings;
  };
}

export interface OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand extends BaseOIBusCommand {
  type: 'create-or-update-history-query-south-items-from-csv';
  historyQueryId: string;
  commandContent: {
    deleteItemsNotPresent: boolean;
    csvContent: string;
    delimiter: string;
  };
}

export interface OIBusUpdateHistoryQueryStatusCommand extends BaseOIBusCommand {
  type: 'update-history-query-status';
  historyQueryId: string;
  commandContent: {
    historyQueryStatus: HistoryQueryStatus;
  };
}

export interface OIBusSetpointCommand extends BaseOIBusCommand {
  type: 'setpoint';
  northConnectorId: string;
  commandContent: Array<{
    reference: string;
    value: string;
  }>;
}

export interface OIBusSearchNorthCacheContentCommand extends BaseOIBusCommand {
  type: 'search-north-cache-content';
  northConnectorId: string;
  commandContent: CacheSearchParam;
}

export interface OIBusSearchHistoryCacheContentCommand extends BaseOIBusCommand {
  type: 'search-history-cache-content';
  historyQueryId: string;
  commandContent: CacheSearchParam;
}

export interface OIBusGetNorthCacheFileContentCommand extends BaseOIBusCommand {
  type: 'get-north-cache-file-content';
  northConnectorId: string;
  commandContent: {
    folder: DataFolderType;
    filename: string;
  };
}

export interface OIBusGetHistoryCacheFileContentCommand extends BaseOIBusCommand {
  type: 'get-history-cache-file-content';
  historyQueryId: string;
  commandContent: {
    folder: DataFolderType;
    filename: string;
  };
}

export interface OIBusUpdateNorthCacheContentCommand extends BaseOIBusCommand {
  type: 'update-north-cache-content';
  northConnectorId: string;
  commandContent: CacheContentUpdateCommand;
}

export interface OIBusUpdateHistoryCacheContentCommand extends BaseOIBusCommand {
  type: 'update-history-cache-content';
  historyQueryId: string;
  commandContent: CacheContentUpdateCommand;
}

export interface OIBusCreateCustomTransformerCommand extends BaseOIBusCommand {
  type: 'create-custom-transformer';
  commandContent: CustomTransformerCommandDTO;
}

export interface OIBusUpdateCustomTransformerCommand extends BaseOIBusCommand {
  type: 'update-custom-transformer';
  transformerId: string;
  commandContent: CustomTransformerCommandDTO;
}

export interface OIBusDeleteCustomTransformerCommand extends BaseOIBusCommand {
  type: 'delete-custom-transformer';
  transformerId: string;
}

export interface OIBusTestCustomTransformerCommand extends BaseOIBusCommand {
  type: 'test-custom-transformer';
  targetVersion: string;
  commandContent: { command: CustomTransformerCommandDTO; testRequest: TransformerTestRequest };
}

export interface OIBusTestTransformerCommand extends BaseOIBusCommand {
  type: 'test-transformer';
  targetVersion: string;
  transformerId: string;
  // Either pasted input data (TransformerTestRequest) or an existing/unsaved south item to read from.
  commandContent: TransformerTestRequest | OIBusTestTransformerItemCommandContent;
}

export type OIBusCommand =
  | OIBusUpdateVersionCommand
  | OIBusRestartEngineCommand
  | OIBusUpdateEngineGeneralCommand
  | OIBusUpdateEngineWebServerCommand
  | OIBusUpdateEngineProxyCommand
  | OIBusUpdateEngineLoggerCommand
  | OIBusUpdateEngineTransformationCommand
  | OIBusImportConfigurationCommand
  | OIBusOpenInteractiveSessionCommand
  | OIBusDumpMemoryCommand
  | OIBusRetrieveLogsDatabaseCommand
  | OIBusUpdateRegistrationSettingsCommand
  | OIBusCreateScanModeCommand
  | OIBusUpdateScanModeCommand
  | OIBusDeleteScanModeCommand
  | OIBusCreateCertificateCommand
  | OIBusImportCertificateCommand
  | OIBusUpdateCertificateCommand
  | OIBusDeleteCertificateCommand
  | OIBusRevokeCertificateCommand
  | OIBusReinstateCertificateCommand
  | OIBusRevokeCertificateAuthorityCommand
  | OIBusCreateSouthConnectorCommand
  | OIBusUpdateSouthConnectorCommand
  | OIBusDeleteSouthConnectorCommand
  | OIBusTestSouthConnectorCommand
  | OIBusTestSouthConnectorItemCommand
  | OIBusUpdateSouthConnectorStatusCommand
  | OIBusCreateNorthConnectorCommand
  | OIBusUpdateNorthConnectorCommand
  | OIBusDeleteNorthConnectorCommand
  | OIBusTestNorthConnectorCommand
  | OIBusUpdateNorthConnectorStatusCommand
  | OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand
  | OIBusCreateHistoryQueryCommand
  | OIBusUpdateHistoryQueryCommand
  | OIBusDeleteHistoryQueryCommand
  | OIBusTestHistoryQueryNorthConnectionCommand
  | OIBusTestHistoryQuerySouthConnectionCommand
  | OIBusTestHistoryQuerySouthItemCommand
  | OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand
  | OIBusUpdateHistoryQueryStatusCommand
  | OIBusSetpointCommand
  | OIBusSearchNorthCacheContentCommand
  | OIBusSearchHistoryCacheContentCommand
  | OIBusGetNorthCacheFileContentCommand
  | OIBusGetHistoryCacheFileContentCommand
  | OIBusUpdateNorthCacheContentCommand
  | OIBusUpdateHistoryCacheContentCommand
  | OIBusCreateCustomTransformerCommand
  | OIBusUpdateCustomTransformerCommand
  | OIBusDeleteCustomTransformerCommand
  | OIBusTestCustomTransformerCommand
  | OIBusTestTransformerCommand;

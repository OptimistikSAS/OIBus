//
// DTO to send to OIAnalytics
//
import { CertificateCommandDTO, CertificateRevokeCommandDTO } from '../../../shared/model/api/certificate.model';
import {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineWebServerCommandDTO
} from '../../../shared/model/api/engine.model';
import { HistoryQueryCommandDTO, HistoryQueryItemCommandDTO } from '../../../shared/model/api/history-query.model';
import { IPFilterCommandDTO } from '../../../shared/model/api/ip-filter.model';
import { NorthConnectorCommandDTO } from '../../../shared/model/api/north-connector.model';
import { ScanModeCommandDTO } from '../../../shared/model/api/scan-mode.model';
import { SouthConnectorCommandDTO, SouthConnectorItemCommandDTO } from '../../../shared/model/api/south-connector.model';
import { CustomTransformerCommandDTO, TransformerTestRequest } from '../../../shared/model/api/transformer.model';
import { CacheContentUpdateCommand, CacheSearchParam, DataFolderType } from '../../../shared/model/domain/engine.model';
import { HistoryQueryStatus } from '../../../shared/model/domain/history-query.model';
import { SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';
import { CertificateImportCommandContentDTO, OIBusTestTransformerItemCommandContent } from '../../../shared/model/oia/command.model';

//
// DTO fetch from OIAnalytics
//
/**
 * Tokens issued by OIAnalytics. The lifetimes are in seconds, from the reception of the answer.
 */
export interface OIAnalyticsTokensDTO {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresIn: number;
}

/**
 * Answer of OIAnalytics when checking a registration: the tokens are only set once it has been approved
 */
export interface OIAnalyticsCheckRegistrationDTO extends Partial<OIAnalyticsTokensDTO> {
  status: string;
  expired: boolean;
}

export const OIANALYTICS_FETCH_COMMAND_TYPES = [
  'update-version',
  'restart-engine',
  'update-engine-general',
  'update-engine-web-server',
  'update-engine-proxy',
  'update-engine-logger',
  'import-configuration',
  'open-interactive-session',
  'dump-memory',
  'retrieve-logs-database',
  'update-registration-settings',
  'create-scan-mode',
  'update-scan-mode',
  'delete-scan-mode',
  'create-ip-filter',
  'update-ip-filter',
  'delete-ip-filter',
  'create-certificate',
  'import-certificate',
  'update-certificate',
  'delete-certificate',
  'revoke-certificate',
  'reinstate-certificate',
  'create-south',
  'update-south',
  'delete-south',
  'create-or-update-south-items-from-csv',
  'test-south-connection',
  'test-south-item',
  'update-south-status',
  'create-north',
  'update-north',
  'delete-north',
  'test-north-connection',
  'update-north-status',
  'create-history-query',
  'update-history-query',
  'delete-history-query',
  'test-history-query-north-connection',
  'test-history-query-south-connection',
  'test-history-query-south-item',
  'create-or-update-history-query-south-items-from-csv',
  'update-history-query-status',
  'setpoint',
  'search-north-cache-content',
  'search-history-cache-content',
  'get-north-cache-file-content',
  'get-history-cache-file-content',
  'update-north-cache-content',
  'update-history-cache-content',
  'create-custom-transformer',
  'update-custom-transformer',
  'delete-custom-transformer',
  'test-custom-transformer',
  'test-transformer'
] as const;
export type OIAnalyticsFetchCommandType = (typeof OIANALYTICS_FETCH_COMMAND_TYPES)[number];

export interface BaseOIAnalyticsFetchCommandDTO {
  id: string;
  type: OIAnalyticsFetchCommandType;
  targetVersion: string;
}

export interface OIAnalyticsFetchUpdateVersionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-version';
  version: string;
  assetId: string;
  updateLauncher: boolean;
  backupFoldersPattern: string;
}

export interface OIAnalyticsFetchRestartEngineCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'restart-engine';
}

export interface OIAnalyticsFetchUpdateEngineGeneralCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-engine-general';
  commandContent: EngineGeneralCommandDTO;
}

export interface OIAnalyticsFetchUpdateEngineWebServerCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-engine-web-server';
  commandContent: EngineWebServerCommandDTO;
}

export interface OIAnalyticsFetchUpdateEngineProxyCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-engine-proxy';
  commandContent: EngineProxyCommandDTO;
}

export interface OIAnalyticsFetchUpdateEngineLoggerCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-engine-logger';
  commandContent: EngineLoggerCommandDTO;
}

export interface OIAnalyticsFetchImportConfigurationCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'import-configuration';
  commandContent: { fileId: string };
}

export interface OIAnalyticsFetchOpenInteractiveSessionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'open-interactive-session';
  commandContent: { sessionId: string };
}

export interface OIAnalyticsFetchDumpMemoryCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'dump-memory';
}

export interface OIAnalyticsFetchRetrieveLogsDatabaseCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'retrieve-logs-database';
}

export interface OIAnalyticsFetchUpdateRegistrationSettingsCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-registration-settings';
  commandContent: {
    commandRefreshInterval: number;
    commandRetryInterval: number;
    messageRetryInterval: number;
  };
}

export interface OIAnalyticsFetchCreateScanModeCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-scan-mode';
  commandContent: ScanModeCommandDTO;
}

export interface OIAnalyticsFetchUpdateScanModeCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-scan-mode';
  scanModeId: string;
  commandContent: ScanModeCommandDTO;
}

export interface OIAnalyticsFetchDeleteScanModeCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'delete-scan-mode';
  scanModeId: string;
}

export interface OIAnalyticsFetchCreateIPFilterCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-ip-filter';
  commandContent: IPFilterCommandDTO;
}

export interface OIAnalyticsFetchUpdateIPFilterCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-ip-filter';
  ipFilterId: string;
  commandContent: IPFilterCommandDTO;
}

export interface OIAnalyticsFetchDeleteIPFilterCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'delete-ip-filter';
  ipFilterId: string;
}

export interface OIAnalyticsFetchCreateCertificateCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-certificate';
  commandContent: CertificateCommandDTO;
}

export interface OIAnalyticsFetchImportCertificateCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'import-certificate';
  commandContent: CertificateImportCommandContentDTO;
}

export interface OIAnalyticsFetchUpdateCertificateCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-certificate';
  certificateId: string;
  commandContent: CertificateCommandDTO;
}

export interface OIAnalyticsFetchDeleteCertificateCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'delete-certificate';
  certificateId: string;
}

export interface OIAnalyticsFetchRevokeCertificateCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'revoke-certificate';
  certificateId: string;
  commandContent: CertificateRevokeCommandDTO;
}

export interface OIAnalyticsFetchReinstateCertificateCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'reinstate-certificate';
  certificateId: string;
}

export interface OIAnalyticsFetchCreateSouthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-south';
  retrieveSecretsFromSouth: string | null; // used to retrieve passwords in case of duplicate
  commandContent: SouthConnectorCommandDTO;
}

export interface OIAnalyticsFetchUpdateSouthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-south';
  southConnectorId: string;
  commandContent: SouthConnectorCommandDTO;
}

export interface OIAnalyticsFetchDeleteSouthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'delete-south';
  southConnectorId: string;
}

export interface OIAnalyticsFetchUpdateSouthConnectorStatusCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-south-status';
  southConnectorId: string;
  enabled: boolean;
}

export interface OIAnalyticsFetchCreateOrUpdateSouthConnectorItemsFromCSVCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-or-update-south-items-from-csv';
  southConnectorId: string;
  deleteItemsNotPresent: boolean;
  csvContent: string;
  delimiter: string;
}

export interface OIAnalyticsFetchTestSouthConnectionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-south-connection';
  southConnectorId: string;
  commandContent: SouthConnectorCommandDTO;
}

export interface OIAnalyticsFetchTestSouthItemCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-south-item';
  southConnectorId: string;
  itemId: string;
  commandContent: {
    southCommand: SouthConnectorCommandDTO;
    itemCommand: SouthConnectorItemCommandDTO;
    testingSettings: SouthConnectorItemTestingSettings;
  };
}

export interface OIAnalyticsFetchCreateNorthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-north';
  retrieveSecretsFromNorth: string | null; // used to retrieve passwords in case of duplicate
  commandContent: NorthConnectorCommandDTO;
}

export interface OIAnalyticsFetchUpdateNorthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-north';
  northConnectorId: string;
  commandContent: NorthConnectorCommandDTO;
}

export interface OIAnalyticsFetchDeleteNorthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'delete-north';
  northConnectorId: string;
}

export interface OIAnalyticsFetchTestNorthConnectionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-north-connection';
  northConnectorId: string;
  commandContent: NorthConnectorCommandDTO;
}

export interface OIAnalyticsFetchUpdateNorthConnectorStatusCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-north-status';
  northConnectorId: string;
  enabled: boolean;
}

export interface OIAnalyticsFetchCreateHistoryQueryCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-history-query';
  retrieveSecretsFromSouth: string | null;
  retrieveSecretsFromNorth: string | null;
  retrieveSecretsFromHistoryQuery: string | null;
  commandContent: HistoryQueryCommandDTO;
}

export interface OIAnalyticsFetchUpdateHistoryQueryCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-history-query';
  historyId: string;
  commandContent: {
    resetCache: boolean;
    historyQuery: HistoryQueryCommandDTO;
  };
}

export interface OIAnalyticsFetchDeleteHistoryQueryCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'delete-history-query';
  historyId: string;
}

export interface OIAnalyticsFetchTestHistoryQueryNorthConnectionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-history-query-north-connection';
  historyId: string;
  northConnectorId: string;
  commandContent: HistoryQueryCommandDTO;
}

export interface OIAnalyticsFetchTestHistoryQuerySouthConnectionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-history-query-south-connection';
  historyId: string;
  southConnectorId: string;
  commandContent: HistoryQueryCommandDTO;
}

export interface OIAnalyticsFetchTestHistoryQuerySouthItemConnectionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-history-query-south-item';
  historyId: string;
  southConnectorId: string;
  itemId: string;
  commandContent: {
    historyCommand: HistoryQueryCommandDTO;
    itemCommand: HistoryQueryItemCommandDTO;
    testingSettings: SouthConnectorItemTestingSettings;
  };
}

export interface OIAnalyticsFetchCreateOrUpdateHistoryQuerySouthItemsFromCSVCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-or-update-history-query-south-items-from-csv';
  historyId: string;
  deleteItemsNotPresent: boolean;
  csvContent: string;
  delimiter: string;
}

export interface OIAnalyticsFetchUpdateHistoryQueryStatusCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-history-query-status';
  historyId: string;
  historyQueryStatus: HistoryQueryStatus;
}

export interface OIAnalyticsFetchSetpointCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'setpoint';
  northConnectorId: string;
  commandContent: {
    pointId: string;
    value: string;
  };
}

export interface OIAnalyticsFetchSearchNorthCacheContentCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'search-north-cache-content';
  northConnectorId: string;
  commandContent: {
    searchParams: CacheSearchParam;
    maxNumberOfFilesReturned: number;
  };
}

export interface OIAnalyticsFetchSearchHistoryCacheContentCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'search-history-cache-content';
  historyQueryId: string;
  commandContent: {
    searchParams: CacheSearchParam;
    maxNumberOfFilesReturned: number;
  };
}

export interface OIAnalyticsFetchGetNorthCacheFileContentCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'get-north-cache-file-content';
  northConnectorId: string;
  commandContent: {
    folder: DataFolderType;
    filename: string;
  };
}

export interface OIAnalyticsFetchGetHistoryCacheFileContentCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'get-history-cache-file-content';
  historyQueryId: string;
  commandContent: {
    folder: DataFolderType;
    filename: string;
  };
}

export interface OIAnalyticsFetchUpdateNorthCacheContentCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-north-cache-content';
  northConnectorId: string;
  commandContent: CacheContentUpdateCommand;
}

export interface OIAnalyticsFetchUpdateHistoryCacheContentCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-history-cache-content';
  historyQueryId: string;
  commandContent: CacheContentUpdateCommand;
}

export interface OIAnalyticsFetchCreateCustomTransformerCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-custom-transformer';
  commandContent: CustomTransformerCommandDTO;
}

export interface OIAnalyticsFetchUpdateCustomTransformerCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-custom-transformer';
  transformerId: string;
  commandContent: CustomTransformerCommandDTO;
}

export interface OIAnalyticsFetchDeleteCustomTransformerCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'delete-custom-transformer';
  transformerId: string;
}

export interface OIAnalyticsFetchTestCustomTransformerCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-custom-transformer';
  commandContent: TransformerTestRequest;
}

export interface OIAnalyticsFetchTestTransformerCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'test-transformer';
  transformerId: string;
  commandContent: TransformerTestRequest | OIBusTestTransformerItemCommandContent;
}

export type OIAnalyticsFetchCommandDTO =
  | OIAnalyticsFetchUpdateVersionCommandDTO
  | OIAnalyticsFetchRestartEngineCommandDTO
  | OIAnalyticsFetchUpdateEngineGeneralCommandDTO
  | OIAnalyticsFetchUpdateEngineWebServerCommandDTO
  | OIAnalyticsFetchUpdateEngineProxyCommandDTO
  | OIAnalyticsFetchUpdateEngineLoggerCommandDTO
  | OIAnalyticsFetchImportConfigurationCommandDTO
  | OIAnalyticsFetchOpenInteractiveSessionCommandDTO
  | OIAnalyticsFetchDumpMemoryCommandDTO
  | OIAnalyticsFetchRetrieveLogsDatabaseCommandDTO
  | OIAnalyticsFetchUpdateRegistrationSettingsCommandDTO
  | OIAnalyticsFetchCreateScanModeCommandDTO
  | OIAnalyticsFetchUpdateScanModeCommandDTO
  | OIAnalyticsFetchDeleteScanModeCommandDTO
  | OIAnalyticsFetchCreateIPFilterCommandDTO
  | OIAnalyticsFetchUpdateIPFilterCommandDTO
  | OIAnalyticsFetchDeleteIPFilterCommandDTO
  | OIAnalyticsFetchCreateCertificateCommandDTO
  | OIAnalyticsFetchImportCertificateCommandDTO
  | OIAnalyticsFetchUpdateCertificateCommandDTO
  | OIAnalyticsFetchDeleteCertificateCommandDTO
  | OIAnalyticsFetchRevokeCertificateCommandDTO
  | OIAnalyticsFetchReinstateCertificateCommandDTO
  | OIAnalyticsFetchCreateSouthConnectorCommandDTO
  | OIAnalyticsFetchUpdateSouthConnectorCommandDTO
  | OIAnalyticsFetchDeleteSouthConnectorCommandDTO
  | OIAnalyticsFetchTestSouthConnectionCommandDTO
  | OIAnalyticsFetchTestSouthItemCommandDTO
  | OIAnalyticsFetchUpdateSouthConnectorStatusCommandDTO
  | OIAnalyticsFetchCreateOrUpdateSouthConnectorItemsFromCSVCommandDTO
  | OIAnalyticsFetchCreateNorthConnectorCommandDTO
  | OIAnalyticsFetchUpdateNorthConnectorCommandDTO
  | OIAnalyticsFetchDeleteNorthConnectorCommandDTO
  | OIAnalyticsFetchTestNorthConnectionCommandDTO
  | OIAnalyticsFetchUpdateNorthConnectorStatusCommandDTO
  | OIAnalyticsFetchCreateHistoryQueryCommandDTO
  | OIAnalyticsFetchUpdateHistoryQueryCommandDTO
  | OIAnalyticsFetchDeleteHistoryQueryCommandDTO
  | OIAnalyticsFetchTestHistoryQueryNorthConnectionCommandDTO
  | OIAnalyticsFetchTestHistoryQuerySouthConnectionCommandDTO
  | OIAnalyticsFetchTestHistoryQuerySouthItemConnectionCommandDTO
  | OIAnalyticsFetchCreateOrUpdateHistoryQuerySouthItemsFromCSVCommandDTO
  | OIAnalyticsFetchUpdateHistoryQueryStatusCommandDTO
  | OIAnalyticsFetchSetpointCommandDTO
  | OIAnalyticsFetchSearchNorthCacheContentCommandDTO
  | OIAnalyticsFetchSearchHistoryCacheContentCommandDTO
  | OIAnalyticsFetchGetNorthCacheFileContentCommandDTO
  | OIAnalyticsFetchGetHistoryCacheFileContentCommandDTO
  | OIAnalyticsFetchUpdateNorthCacheContentCommandDTO
  | OIAnalyticsFetchUpdateHistoryCacheContentCommandDTO
  | OIAnalyticsFetchCreateCustomTransformerCommandDTO
  | OIAnalyticsFetchUpdateCustomTransformerCommandDTO
  | OIAnalyticsFetchDeleteCustomTransformerCommandDTO
  | OIAnalyticsFetchTestCustomTransformerCommandDTO
  | OIAnalyticsFetchTestTransformerCommandDTO;

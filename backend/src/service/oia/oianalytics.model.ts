//
// DTO to send to OIAnalytics
//
import type { CertificateCommandDTO, CertificateRevokeCommandDTO } from '../../../shared/model/api/certificate.model';
import type {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO
} from '../../../shared/model/api/engine.model';
import type { HistoryQueryCommandDTO, HistoryQueryItemCommandDTO } from '../../../shared/model/api/history-query.model';
import type { NorthConnectorCommandDTO } from '../../../shared/model/api/north-connector.model';
import type { ScanModeCommandDTO } from '../../../shared/model/api/scan-mode.model';
import type { SouthConnectorCommandDTO, SouthConnectorItemCommandDTO } from '../../../shared/model/api/south-connector.model';
import type { CustomTransformerCommandDTO, TransformerTestRequest } from '../../../shared/model/api/transformer.model';
import type { CacheContentUpdateCommand, CacheSearchParam, DataFolderType } from '../../../shared/model/domain/engine.model';
import type { HistoryQueryStatus } from '../../../shared/model/domain/history-query.model';
import type { SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';
import type {
  CertificateImportCommandContentDTO,
  OIBusRevokeCertificateAuthorityCommandContent,
  OIBusTestTransformerItemCommandContent
} from '../../../shared/model/oia/command.model';

//
// DTO fetch from OIAnalytics
//
/**
 * Access token issued by OIAnalytics. Its lifetime is in seconds, from the reception of the answer.
 */
export interface OIAnalyticsAccessTokenDTO {
  accessToken: string;
  accessTokenExpiresIn: number;
}

/**
 * Answer of OIAnalytics when checking a registration: the access token is only set once it has been approved, without
 * lifetime when it is a long-lived one
 */
export interface OIAnalyticsCheckRegistrationDTO extends Partial<OIAnalyticsAccessTokenDTO> {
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
  'update-engine-transformation',
  'import-configuration',
  'open-interactive-session',
  'dump-memory',
  'retrieve-logs-database',
  'update-registration-settings',
  'create-scan-mode',
  'update-scan-mode',
  'delete-scan-mode',
  'create-certificate',
  'import-certificate',
  'update-certificate',
  'delete-certificate',
  'revoke-certificate',
  'reinstate-certificate',
  'revoke-certificate-authority',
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

/**
 * The file holding the content of a command which can be large (a connector, a history query or a CSV of items), downloaded
 * from OIAnalytics when the command is executed. `null` for a command created for an older version of OIBus, whose content
 * is sent inline: it is refused because of its target version.
 */
export interface OIAnalyticsCommandContentFileDTO {
  /** The SHA-256 digest of the file, in hexadecimal */
  sha256: string;
}

export interface OIAnalyticsFetchUpdateVersionCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-version';
  version: string;
  assetId: string;
  /**
   * The SHA-256 digest of the release archive, in hexadecimal, once OIAnalytics has checked its build provenance attestation.
   * Missing from an OIAnalytics that does not check it: the update is then refused.
   */
  assetSha256?: string | null;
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

export interface OIAnalyticsFetchUpdateEngineTransformationCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-engine-transformation';
  commandContent: EngineTransformationCommandDTO;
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

export interface OIAnalyticsFetchRevokeCertificateAuthorityCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'revoke-certificate-authority';
  commandContent: OIBusRevokeCertificateAuthorityCommandContent;
}

export interface OIAnalyticsFetchCreateSouthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'create-south';
  retrieveSecretsFromSouth: string | null; // used to retrieve passwords in case of duplicate
  contentFile: OIAnalyticsCommandContentFileDTO | null;
}

export interface OIAnalyticsFetchUpdateSouthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-south';
  southConnectorId: string;
  contentFile: OIAnalyticsCommandContentFileDTO | null;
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
  delimiter: string;
  contentFile: OIAnalyticsCommandContentFileDTO | null;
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
  contentFile: OIAnalyticsCommandContentFileDTO | null;
}

export interface OIAnalyticsFetchUpdateNorthConnectorCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-north';
  northConnectorId: string;
  contentFile: OIAnalyticsCommandContentFileDTO | null;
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
  contentFile: OIAnalyticsCommandContentFileDTO | null;
}

export interface OIAnalyticsFetchUpdateHistoryQueryCommandDTO extends BaseOIAnalyticsFetchCommandDTO {
  type: 'update-history-query';
  historyId: string;
  contentFile: OIAnalyticsCommandContentFileDTO | null;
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
  delimiter: string;
  contentFile: OIAnalyticsCommandContentFileDTO | null;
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
  | OIAnalyticsFetchUpdateEngineTransformationCommandDTO
  | OIAnalyticsFetchImportConfigurationCommandDTO
  | OIAnalyticsFetchOpenInteractiveSessionCommandDTO
  | OIAnalyticsFetchDumpMemoryCommandDTO
  | OIAnalyticsFetchRetrieveLogsDatabaseCommandDTO
  | OIAnalyticsFetchUpdateRegistrationSettingsCommandDTO
  | OIAnalyticsFetchCreateScanModeCommandDTO
  | OIAnalyticsFetchUpdateScanModeCommandDTO
  | OIAnalyticsFetchDeleteScanModeCommandDTO
  | OIAnalyticsFetchCreateCertificateCommandDTO
  | OIAnalyticsFetchImportCertificateCommandDTO
  | OIAnalyticsFetchUpdateCertificateCommandDTO
  | OIAnalyticsFetchDeleteCertificateCommandDTO
  | OIAnalyticsFetchRevokeCertificateCommandDTO
  | OIAnalyticsFetchReinstateCertificateCommandDTO
  | OIAnalyticsFetchRevokeCertificateAuthorityCommandDTO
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

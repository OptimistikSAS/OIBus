import type { CertificateCommandDTO, CertificateRevokeCommandDTO } from '../api/certificate.model';
import type {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO
} from '../api/engine.model';
import type { HistoryQueryCommandDTO, HistoryQueryItemCommandDTO } from '../api/history-query.model';
import type { NorthConnectorCommandDTO } from '../api/north-connector.model';
import type { ScanModeCommandDTO } from '../api/scan-mode.model';
import type { SouthConnectorCommandDTO, SouthConnectorItemCommandDTO } from '../api/south-connector.model';
import type { CustomTransformerCommandDTO, TransformerTestRequest } from '../api/transformer.model';
import type { Instant } from '../common/types';
import type { OIBusSouthType } from '../connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../connector/south-settings.model';
import type { CertificateFormat, CertificateKind, CertificatePurpose } from '../domain/certificate.model';
import type {
  CacheContentUpdateCommand,
  CacheSearchParam,
  CommandPermission,
  DataFolderType,
  RegistrationCommandPermissions
} from '../domain/engine.model';
import type { HistoryQueryStatus } from '../domain/history-query.model';
import type { SouthConnectorItemTestingSettings } from '../domain/south-connector.model';

/**
 * List of possible OIBus command types.
 */
export const OIBUS_COMMAND_TYPES = [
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
  'test-south-connection',
  'test-south-item',
  'update-south-status',
  'create-north',
  'update-north',
  'delete-north',
  'test-north-connection',
  'update-north-status',
  'create-or-update-south-items-from-csv',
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

/**
 * Type representing an OIBus command type.
 * @example 'update-version'
 */
export type OIBusCommandType = (typeof OIBUS_COMMAND_TYPES)[number];

/**
 * The permissions a command requires, all of them. Importing a configuration replaces all of it (except the registration
 * and the users), so it requires every permission changing the configuration.
 */
export const COMMAND_REQUIRED_PERMISSIONS: Readonly<Record<OIBusCommandType, ReadonlyArray<CommandPermission>>> = {
  'update-version': ['updateVersion'],
  'restart-engine': ['operate'],
  'update-south-status': ['operate'],
  'update-north-status': ['operate'],
  'update-history-query-status': ['operate'],
  'update-engine-general': ['configureEngine'],
  'update-engine-proxy': ['configureEngine'],
  'update-engine-logger': ['configureEngine'],
  'update-engine-transformation': ['configureEngine'],
  'create-scan-mode': ['configureDataFlow'],
  'update-scan-mode': ['configureDataFlow'],
  'delete-scan-mode': ['configureDataFlow'],
  'create-certificate': ['manageCertificates'],
  'import-certificate': ['manageCertificates'],
  'update-certificate': ['manageCertificates'],
  'delete-certificate': ['manageCertificates'],
  'revoke-certificate': ['manageCertificates'],
  'reinstate-certificate': ['manageCertificates'],
  'revoke-certificate-authority': ['manageCertificates'],
  'create-south': ['configureDataFlow'],
  'update-south': ['configureDataFlow'],
  'delete-south': ['configureDataFlow'],
  'create-or-update-south-items-from-csv': ['configureDataFlow'],
  'create-north': ['configureDataFlow'],
  'update-north': ['configureDataFlow'],
  'delete-north': ['configureDataFlow'],
  'create-history-query': ['configureDataFlow'],
  'update-history-query': ['configureDataFlow'],
  'delete-history-query': ['configureDataFlow'],
  'create-or-update-history-query-south-items-from-csv': ['configureDataFlow'],
  'create-custom-transformer': ['configureCustomCode'],
  'update-custom-transformer': ['configureCustomCode'],
  'delete-custom-transformer': ['configureCustomCode'],
  'test-custom-transformer': ['configureCustomCode'],
  'update-engine-web-server': ['manageAccess'],
  'import-configuration': ['configureEngine', 'configureDataFlow', 'manageCertificates', 'configureCustomCode', 'manageAccess'],
  'update-registration-settings': ['manageRegistration'],
  'test-south-connection': ['connectToDataSources'],
  'test-south-item': ['connectToDataSources'],
  'test-north-connection': ['connectToDataSources'],
  'test-history-query-north-connection': ['connectToDataSources'],
  'test-history-query-south-connection': ['connectToDataSources'],
  'test-history-query-south-item': ['connectToDataSources'],
  'test-transformer': ['connectToDataSources'],
  'open-interactive-session': ['connectToDataSources'],
  'search-north-cache-content': ['manageCache'],
  'search-history-cache-content': ['manageCache'],
  'get-north-cache-file-content': ['manageCache'],
  'get-history-cache-file-content': ['manageCache'],
  'update-north-cache-content': ['manageCache'],
  'update-history-cache-content': ['manageCache'],
  'dump-memory': ['diagnostics'],
  'retrieve-logs-database': ['diagnostics'],
  setpoint: ['setpoint']
};

/**
 * List of possible OIBus command statuses. A command is DELETED when it does not exist anymore on OIAnalytics: this status is
 * only known by OIBus, and never sent to OIAnalytics.
 */
export const OIBUS_COMMAND_STATUS = ['RETRIEVED', 'RUNNING', 'ERRORED', 'CANCELLED', 'COMPLETED', 'DELETED'] as const;

/**
 * Type representing an OIBus command status.
 * @example 'COMPLETED'
 */
export type OIBusCommandStatus = (typeof OIBUS_COMMAND_STATUS)[number];

/**
 * The content of a command which can be large (a connector, a history query or a CSV of items): OIBus does not store it, but
 * downloads it from OIAnalytics when it executes the command.
 */
export interface OIBusCommandContentFile {
  /**
   * The SHA-256 digest of the content, in hexadecimal. `null` when the command was created for an older version of OIBus.
   * @example "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
   */
  contentSha256: string | null;
}

/**
 * Base Data Transfer Object for an OIBus command.
 * Contains common properties for all OIBus commands.
 */
export interface BaseOIBusCommandDTO {
  /**
   * The unique identifier of the command.
   * @example "cmd123"
   */
  id: string;

  /**
   * The type of the command.
   */
  type: OIBusCommandType;

  /**
   * The current status of the command.
   */
  status: OIBusCommandStatus;

  /**
   * Whether the command has been acknowledged.
   * @example true
   */
  ack: boolean;

  /**
   * The date and time when the command was retrieved.
   * @example "2023-10-31T12:34:56.789Z"
   */
  retrievedDate: Instant | null;

  /**
   * The date and time when the command was completed.
   * @example "2023-10-31T12:35:56.789Z"
   */
  completedDate: Instant | null;

  /**
   * The result of the command execution.
   * @example "Success"
   */
  result: string | null;

  /**
   * The OIBus version the command was issued for.
   * @example "3.7.0"
   */
  targetVersion: string;
}

/**
 * Command DTO for updating the OIBus version.
 */
export interface OIBusUpdateVersionCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-version';

  /**
   * The content of the command, including version details and update options.
   */
  commandContent: {
    /**
     * The version to update to.
     * @example "3.7.0"
     */
    version: string;

    /**
     * The asset ID for the update.
     * @example "asset123"
     */
    assetId: string;

    /**
     * The SHA-256 digest of the release archive of the asset, in hexadecimal, sent by OIAnalytics once it has checked the
     * build provenance attestation of the archive. OIBus installs the archive it downloads only if its digest is this one,
     * and refuses the update without one. `null` for a command received from an OIAnalytics that did not send it.
     * @example "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
     */
    assetSha256: string | null;

    /**
     * Whether to update the launcher.
     * @example true
     */
    updateLauncher: boolean;

    /**
     * The folders to back up before updating.
     * @example "/backup"
     */
    backupFolders: string;
  };
}

/**
 * Command DTO for restarting the engine.
 */
export interface OIBusRestartEngineCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'restart-engine';
}

/**
 * Command DTO for updating only the engine's general settings (name, description and standard certificate authorities).
 */
export interface OIBusUpdateEngineGeneralCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-engine-general';

  /**
   * The content of the command: the engine name, description and standard certificate authorities.
   */
  commandContent: EngineGeneralCommandDTO;
}

/**
 * Command DTO for updating only the web server settings.
 */
export interface OIBusUpdateEngineWebServerCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-engine-web-server';

  /**
   * The content of the command, including the web server settings.
   */
  commandContent: EngineWebServerCommandDTO;
}

/**
 * Command DTO for updating only the proxy settings.
 */
export interface OIBusUpdateEngineProxyCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-engine-proxy';

  /**
   * The content of the command, including the proxy settings.
   */
  commandContent: EngineProxyCommandDTO;
}

/**
 * Command DTO for updating only the logging parameters.
 */
export interface OIBusUpdateEngineLoggerCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-engine-logger';

  /**
   * The content of the command, including the logging parameters.
   */
  commandContent: EngineLoggerCommandDTO;
}

/**
 * Command DTO for updating only the transformation settings: the memory and concurrency limits of the transformations.
 */
export interface OIBusUpdateEngineTransformationCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-engine-transformation';

  /**
   * The content of the command, including the transformation settings.
   */
  commandContent: EngineTransformationCommandDTO;
}

/**
 * Command DTO for importing a full configuration (as exported by OIBus), downloaded from OIAnalytics.
 * The local users and the OIAnalytics registration are kept, and OIBus restarts once the configuration is imported.
 */
export interface OIBusImportConfigurationCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'import-configuration';

  /**
   * The content of the command, referencing the configuration file to download from OIAnalytics.
   */
  commandContent: {
    /**
     * The OIAnalytics identifier of the configuration file.
     * @example "1d5c4ee0-1c4a-4a43-9a64-8f6e9c1fa6d7"
     */
    fileId: string;
  };
}

/**
 * Command DTO for opening an interactive session with OIAnalytics: OIBus then polls the requests of the session at a short
 * interval (exploring a data source, testing a connection...) until OIAnalytics closes it.
 */
export interface OIBusOpenInteractiveSessionCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'open-interactive-session';

  /**
   * The content of the command, referencing the session to open.
   */
  commandContent: {
    /**
     * The OIAnalytics identifier of the session.
     * @example "3c1f0a52-8a3e-4c4e-9d6f-2b7e1a0c9d41"
     */
    sessionId: string;
  };
}

/**
 * Command DTO for writing a V8 heap snapshot (memory dump) of OIBus, without the texts held in memory (secrets, data), zipped
 * and uploaded to OIAnalytics.
 * The result of the command describes the uploaded file (see {@link OIBusUploadedFileCommandResult}).
 */
export interface OIBusDumpMemoryCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'dump-memory';
}

/**
 * Command DTO for zipping the logs database of OIBus and uploading it to OIAnalytics.
 * The result of the command describes the uploaded file (see {@link OIBusUploadedFileCommandResult}).
 */
export interface OIBusRetrieveLogsDatabaseCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'retrieve-logs-database';
}

/**
 * The result (serialized in JSON) of a command uploading a file to OIAnalytics.
 */
export interface OIBusUploadedFileCommandResult {
  /**
   * The OIAnalytics identifier of the uploaded file.
   * @example "1d5c4ee0-1c4a-4a43-9a64-8f6e9c1fa6d7"
   */
  fileId: string;

  /**
   * The name of the uploaded zip file.
   * @example "heapdump-My_OIBus-2026_10_13_10_20_30.zip"
   */
  filename: string;

  /**
   * The size of the uploaded zip file, in bytes.
   * @example 1048576
   */
  compressedSize: number;

  /**
   * The size of the zipped file, in bytes.
   * @example 8388608
   */
  uncompressedSize: number;
}

/**
 * Command DTO for updating registration settings.
 */
export interface OIBusUpdateRegistrationSettingsCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-registration-settings';

  /**
   * The content of the command, including registration settings.
   */
  commandContent: {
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
     * The permissions OIAnalytics asks for: a permission can only be revoked remotely, never granted.
     */
    commandPermissions: RegistrationCommandPermissions;
  };
}

/**
 * Command DTO for creating a scan mode.
 */
export interface OIBusCreateScanModeCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-scan-mode';

  /**
   * The content of the command, including scan mode details.
   */
  commandContent: ScanModeCommandDTO;
}

/**
 * Command DTO for updating a scan mode.
 */
export interface OIBusUpdateScanModeCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-scan-mode';

  /**
   * The ID of the scan mode to update.
   * @example "scan123"
   */
  scanModeId: string;

  /**
   * The content of the command, including updated scan mode details.
   */
  commandContent: ScanModeCommandDTO;
}

/**
 * Command DTO for deleting a scan mode.
 */
export interface OIBusDeleteScanModeCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'delete-scan-mode';

  /**
   * The ID of the scan mode to delete.
   * @example "scan123"
   */
  scanModeId: string;
}

/**
 * Command DTO for creating a certificate.
 */
export interface OIBusCreateCertificateCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-certificate';

  /**
   * The content of the command, including certificate details.
   */
  commandContent: CertificateCommandDTO;
}

/**
 * A secret too large for a single RSA-OAEP block (a private key in PEM format), encrypted by OIAnalytics with the public key
 * of OIBus: the secret (UTF-8 text) is encrypted with a random AES-256-GCM key, itself encrypted with the public key of OIBus
 * (RSA-OAEP, SHA-256). All the values are base64 encoded.
 */
export interface OIAnalyticsEncryptedSecretDTO {
  /**
   * The AES-256 key (32 bytes), encrypted with RSA-OAEP (SHA-256) using the public key of OIBus.
   */
  encryptedKey: string;

  /**
   * The AES-GCM initialization vector (12 bytes).
   */
  iv: string;

  /**
   * The AES-GCM encrypted secret, followed by its 16 bytes authentication tag.
   */
  ciphertext: string;
}

/**
 * The content of a command importing a certificate: a certificate presented by OIBus, with its private key (`key-pair`), or a
 * certificate OIBus trusts (`trusted`, without private key).
 */
export interface CertificateImportCommandContentDTO {
  /**
   * Whether OIBus presents the certificate with its private key, or trusts it.
   * @example "key-pair"
   */
  kind: CertificateKind;

  /**
   * The format of the entry: an X.509 certificate (`x509`, when omitted), or the host key of an SSH server (`ssh`, a
   * `trusted` entry whose `certificate` holds the key in the OpenSSH format).
   * @example "x509"
   */
  format?: CertificateFormat;

  /**
   * The purposes of a `key-pair` certificate (`server-authentication`, `client-authentication`): read from its extended key
   * usages when omitted. A `trusted` certificate only has the `trust` purpose.
   * @example ["client-authentication"]
   */
  purposes?: Array<CertificatePurpose> | null;

  /**
   * The name of the certificate.
   * @example "Server SSL Certificate"
   */
  name: string;

  /**
   * A description of the certificate.
   * @example "SSL certificate for securing server communications"
   */
  description: string | null;

  /**
   * The certificate, in PEM format.
   * @example "-----BEGIN CERTIFICATE-----\nMIIDXTCCAkWgAwIBAgIJAKoK/heBjcOuMA0GCSqGSIb3DQEBBQUAMEUx..."
   */
  certificate: string;

  /**
   * The private key in PEM format, encrypted with the public key of OIBus. Required for a `key-pair` certificate, absent for a
   * `trusted` one.
   */
  privateKey?: OIAnalyticsEncryptedSecretDTO | null;

  /**
   * The passphrase of an encrypted private key, encrypted with the public key of OIBus (RSA-OAEP, SHA-256, base64); absent or
   * empty when the private key is not encrypted.
   */
  privateKeyPassphrase?: string | null;

  /**
   * The PEM bundle of the intermediate/root CA certificates of a `key-pair` certificate.
   */
  certificateChain?: string | null;
}

/**
 * Command DTO for importing a certificate.
 */
export interface OIBusImportCertificateCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'import-certificate';

  /**
   * The content of the command: the certificate, and the encrypted private key of a `key-pair` certificate.
   */
  commandContent: CertificateImportCommandContentDTO;
}

/**
 * Command DTO for updating a certificate.
 */
export interface OIBusUpdateCertificateCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-certificate';

  /**
   * The ID of the certificate to update.
   * @example "cert123"
   */
  certificateId: string;

  /**
   * The content of the command, including updated certificate details.
   */
  commandContent: CertificateCommandDTO;
}

/**
 * Command DTO for deleting a certificate.
 */
export interface OIBusDeleteCertificateCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'delete-certificate';

  /**
   * The ID of the certificate to delete.
   * @example "cert123"
   */
  certificateId: string;
}

/**
 * Command DTO for revoking a certificate: it stays in the store, but is never presented nor trusted any more.
 */
export interface OIBusRevokeCertificateCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'revoke-certificate';

  /**
   * The ID of the certificate to revoke.
   * @example "cert123"
   */
  certificateId: string;

  /**
   * Why the certificate is revoked.
   */
  commandContent: CertificateRevokeCommandDTO;
}

/**
 * Command DTO for reinstating a certificate revoked by mistake: it is active again.
 */
export interface OIBusReinstateCertificateCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'reinstate-certificate';

  /**
   * The ID of the certificate to reinstate.
   * @example "cert123"
   */
  certificateId: string;
}

/**
 * Command DTO for revoking a certification authority of Node.js or of the operating system: an entry of the certificate
 * store revokes it, so that OIBus refuses the servers it issued. Reinstating this entry (`reinstate-certificate`, with the
 * `revokedCertificateId` of the authority) trusts it again.
 */
export interface OIBusRevokeCertificateAuthorityCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'revoke-certificate-authority';

  /**
   * The certification authority to revoke, and why.
   */
  commandContent: OIBusRevokeCertificateAuthorityCommandContent;
}

/**
 * The certification authority a `revoke-certificate-authority` command revokes, and why.
 */
export interface OIBusRevokeCertificateAuthorityCommandContent extends CertificateRevokeCommandDTO {
  /**
   * The SHA-256 fingerprint of the certification authority, as the interactive sessions list it.
   * @example "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"
   */
  fingerprint: string;
}

/**
 * Command DTO for creating a south connector.
 */
export interface OIBusCreateSouthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-south';

  /**
   * The ID of the south connector this one is duplicated from, used to retrieve its secrets. `null` if it is not a duplicate.
   * @example "south123"
   */
  southConnectorId: string | null;

  /**
   * The file holding the south connector.
   */
  commandContent: OIBusCommandContentFile;
}

/**
 * Command DTO for updating a south connector.
 */
export interface OIBusUpdateSouthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-south';

  /**
   * The ID of the south connector to update.
   * @example "south123"
   */
  southConnectorId: string;

  /**
   * The file holding the updated south connector.
   */
  commandContent: OIBusCommandContentFile;
}

/**
 * Command DTO for deleting a south connector.
 */
export interface OIBusDeleteSouthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'delete-south';

  /**
   * The ID of the south connector to delete.
   * @example "south123"
   */
  southConnectorId: string;
}

/**
 * Command DTO for starting or stopping a south connector.
 */
export interface OIBusUpdateSouthConnectorStatusCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-south-status';

  /**
   * The ID of the south connector to start or stop.
   * @example "south123"
   */
  southConnectorId: string;

  /**
   * The content of the command, including the new status of the south connector.
   */
  commandContent: {
    /**
     * Whether the south connector must run (true) or be stopped (false).
     * @example true
     */
    enabled: boolean;
  };
}

/**
 * Command DTO for testing a south connector connection.
 */
export interface OIBusTestSouthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-south-connection';

  /**
   * The ID of the south connector to test.
   * @example "south123"
   */
  southConnectorId: string;

  /**
   * The content of the command, including the south connector details to test.
   */
  commandContent: SouthConnectorCommandDTO;
}

/**
 * Command DTO for testing a south connector item.
 */
export interface OIBusTestSouthConnectorItemCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-south-item';

  /**
   * The ID of the south connector.
   * @example "south123"
   */
  southConnectorId: string;

  /**
   * The ID of the item to test.
   * @example "item456"
   */
  itemId: string;

  /**
   * The content of the command, including south connector, item, and testing settings.
   */
  commandContent: {
    /**
     * The south connector details.
     */
    southCommand: SouthConnectorCommandDTO;

    /**
     * The item details.
     */
    itemCommand: SouthConnectorItemCommandDTO;

    /**
     * The testing settings.
     */
    testingSettings: SouthConnectorItemTestingSettings;
  };
}

/**
 * Command DTO for creating a north connector.
 */
export interface OIBusCreateNorthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-north';

  /**
   * The ID of the north connector this one is duplicated from, used to retrieve its secrets. `null` if it is not a duplicate.
   * @example "north123"
   */
  northConnectorId: string | null;

  /**
   * The file holding the north connector.
   */
  commandContent: OIBusCommandContentFile;
}

/**
 * Command DTO for updating a north connector.
 */
export interface OIBusUpdateNorthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-north';

  /**
   * The ID of the north connector to update.
   * @example "north123"
   */
  northConnectorId: string;

  /**
   * The file holding the updated north connector.
   */
  commandContent: OIBusCommandContentFile;
}

/**
 * Command DTO for deleting a north connector.
 */
export interface OIBusDeleteNorthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'delete-north';

  /**
   * The ID of the north connector to delete.
   * @example "north123"
   */
  northConnectorId: string;
}

/**
 * Command DTO for starting or stopping a north connector.
 */
export interface OIBusUpdateNorthConnectorStatusCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-north-status';

  /**
   * The ID of the north connector to start or stop.
   * @example "north123"
   */
  northConnectorId: string;

  /**
   * The content of the command, including the new status of the north connector.
   */
  commandContent: {
    /**
     * Whether the north connector must run (true) or be stopped (false).
     * @example true
     */
    enabled: boolean;
  };
}

/**
 * Command DTO for testing a north connector connection.
 */
export interface OIBusTestNorthConnectorCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-north-connection';

  /**
   * The ID of the north connector to test.
   * @example "north123"
   */
  northConnectorId: string;

  /**
   * The content of the command, including the north connector details to test.
   */
  commandContent: NorthConnectorCommandDTO;
}

/**
 * Command DTO for creating or updating south connector items from CSV.
 */
export interface OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-or-update-south-items-from-csv';

  /**
   * The ID of the south connector.
   * @example "south123"
   */
  southConnectorId: string;

  /**
   * The file holding the CSV, and its options.
   */
  commandContent: OIBusCommandContentFile & {
    /**
     * Whether to delete items not present in the CSV.
     * @example false
     */
    deleteItemsNotPresent: boolean;

    /**
     * The delimiter used in the CSV.
     * @example ","
     */
    delimiter: string;
  };
}

/**
 * Command DTO for creating a history query.
 */
export interface OIBusCreateHistoryQueryCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-history-query';

  /**
   * The ID of the north connector the history query is created from, used to retrieve its secrets.
   * @example "north123"
   */
  northConnectorId: string | undefined;

  /**
   * The ID of the south connector the history query is created from, used to retrieve its secrets.
   * @example "south123"
   */
  southConnectorId: string | undefined;

  /**
   * The ID of the history query this one is duplicated from, used to retrieve its secrets.
   * @example "history123"
   */
  historyQueryId: string | undefined;

  /**
   * The file holding the history query.
   */
  commandContent: OIBusCommandContentFile;
}

/**
 * Command DTO for updating a history query.
 */
export interface OIBusUpdateHistoryQueryCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-history-query';

  /**
   * The ID of the history query to update.
   * @example "history123"
   */
  historyQueryId: string;

  /**
   * The file holding the updated history query, and whether to reset its cache.
   */
  commandContent: OIBusCommandContentFile;
}

/**
 * Command DTO for deleting a history query.
 */
export interface OIBusDeleteHistoryQueryCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'delete-history-query';

  /**
   * The ID of the history query to delete.
   * @example "history123"
   */
  historyQueryId: string;
}

/**
 * Command DTO for testing a history query north connection.
 */
export interface OIBusTestHistoryQueryNorthConnectionCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-history-query-north-connection';

  /**
   * The ID of the history query.
   * @example "history123"
   */
  historyQueryId: string;

  /**
   * The ID of the north connector to test. Can be `null` to use the default north connector.
   * @example "north123"
   */
  northConnectorId: string | undefined;

  /**
   * The content of the command, including history query details.
   */
  commandContent: HistoryQueryCommandDTO;
}

/**
 * Command DTO for testing a history query south connection.
 */
export interface OIBusTestHistoryQuerySouthConnectionCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-history-query-south-connection';

  /**
   * The ID of the history query.
   * @example "history123"
   */
  historyQueryId: string;

  /**
   * The ID of the south connector to test. Can be `null` to use the default south connector.
   * @example "south123"
   */
  southConnectorId: string | undefined;

  /**
   * The content of the command, including history query details.
   */
  commandContent: HistoryQueryCommandDTO;
}

/**
 * Command DTO for testing a history query south item.
 */
export interface OIBusTestHistoryQuerySouthItemCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-history-query-south-item';

  /**
   * The ID of the history query.
   * @example "history123"
   */
  historyQueryId: string;

  /**
   * The ID of the south connector. Can be `null` to use the default south connector.
   * @example "south123"
   */
  southConnectorId: string | undefined;

  /**
   * The ID of the item to test.
   * @example "item456"
   */
  itemId: string;

  /**
   * The content of the command, including history query, item, and testing settings.
   */
  commandContent: {
    /**
     * The history query details.
     */
    historyCommand: HistoryQueryCommandDTO;

    /**
     * The item details.
     */
    itemCommand: HistoryQueryItemCommandDTO;

    /**
     * The testing settings.
     */
    testingSettings: SouthConnectorItemTestingSettings;
  };
}

/**
 * Command DTO for creating or updating history query south items from CSV.
 */
export interface OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-or-update-history-query-south-items-from-csv';

  /**
   * The ID of the history query.
   * @example "history123"
   */
  historyQueryId: string;

  /**
   * The file holding the CSV, and its options.
   */
  commandContent: OIBusCommandContentFile & {
    /**
     * Whether to delete items not present in the CSV.
     * @example false
     */
    deleteItemsNotPresent: boolean;

    /**
     * The delimiter used in the CSV.
     * @example ","
     */
    delimiter: string;
  };
}

/**
 * Command DTO for updating a history query status.
 */
export interface OIBusUpdateHistoryQueryStatusCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-history-query-status';

  /**
   * The ID of the history query.
   * @example "history123"
   */
  historyQueryId: string;

  /**
   * The content of the command, including the new history query status.
   */
  commandContent: {
    /**
     * The new status of the history query.
     * @example "RUNNING"
     */
    historyQueryStatus: HistoryQueryStatus;
  };
}

/**
 * Command DTO for sending setpoints.
 */
export interface OIBusSetpointCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'setpoint';

  /**
   * The ID of the north connector.
   * @example "north123"
   */
  northConnectorId: string;

  /**
   * The content of the command, including setpoint details.
   */
  commandContent: Array<{
    /**
     * The reference of the setpoint.
     * @example "setpoint1"
     */
    reference: string;

    /**
     * The value of the setpoint.
     * @example "100"
     */
    value: string;
  }>;
}

export interface OIBusSearchNorthCacheContentCommandDTO extends BaseOIBusCommandDTO {
  type: 'search-north-cache-content';
  northConnectorId: string;
  commandContent: CacheSearchParam;
}

export interface OIBusSearchHistoryCacheContentCommandDTO extends BaseOIBusCommandDTO {
  type: 'search-history-cache-content';
  historyQueryId: string;
  commandContent: CacheSearchParam;
}

export interface OIBusGetNorthCacheFileContentCommandDTO extends BaseOIBusCommandDTO {
  type: 'get-north-cache-file-content';
  northConnectorId: string;
  commandContent: {
    folder: DataFolderType;
    filename: string;
  };
}

export interface OIBusGetHistoryCacheFileContentCommandDTO extends BaseOIBusCommandDTO {
  type: 'get-history-cache-file-content';
  historyQueryId: string;
  commandContent: {
    folder: DataFolderType;
    filename: string;
  };
}

export interface OIBusUpdateNorthCacheContentCommandDTO extends BaseOIBusCommandDTO {
  type: 'update-north-cache-content';
  northConnectorId: string;
  commandContent: CacheContentUpdateCommand;
}

export interface OIBusUpdateHistoryCacheContentCommandDTO extends BaseOIBusCommandDTO {
  type: 'update-history-cache-content';
  historyQueryId: string;
  commandContent: CacheContentUpdateCommand;
}

/**
 * Command DTO for creating a custom transformer.
 */
export interface OIBusCreateCustomTransformerCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'create-custom-transformer';

  /**
   * The content of the command, including custom transformer details.
   */
  commandContent: CustomTransformerCommandDTO;
}

/**
 * Command DTO for updating a custom transformer.
 */
export interface OIBusUpdateCustomTransformerCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'update-custom-transformer';

  /**
   * The ID of the custom transformer to update.
   * @example "transformer123"
   */
  transformerId: string;

  /**
   * The content of the command, including updated custom transformer details.
   */
  commandContent: CustomTransformerCommandDTO;
}

/**
 * Command DTO for deleting a custom transformer.
 */
export interface OIBusDeleteCustomTransformerCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'delete-custom-transformer';

  /**
   * The ID of the custom transformer to delete.
   * @example "transformer123"
   */
  transformerId: string;
}

/**
 * Command DTO for testing a custom transformer connection.
 */
export interface OIBusTestCustomTransformerCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-custom-transformer';

  /**
   * The content of the command, including the custom transformer and the test request.
   */
  commandContent: {
    /**
     * The custom transformer details.
     */
    command: CustomTransformerCommandDTO;

    /**
     * The test request to run against the transformer.
     */
    testRequest: TransformerTestRequest;
  };
}

/**
 * Test content for testing a transformer against an existing (or not-yet-saved) south item read,
 * mirroring the query params (southType, itemName) and body (southSettings, itemSettings,
 * testingSettings) used by the south item test REST endpoint.
 */
export interface OIBusTestTransformerItemCommandContent {
  /**
   * The ID of the south connector the item belongs to.
   * @example "south123"
   */
  southId: string;

  /**
   * The type of the south connector.
   * @example "folder-scanner"
   */
  southType: OIBusSouthType;

  /**
   * The name of the item to read.
   * @example "item1"
   */
  itemName: string;

  /**
   * The south connector settings.
   */
  southSettings: SouthSettings;

  /**
   * The item settings.
   */
  itemSettings: SouthItemSettings;

  /**
   * The testing settings.
   */
  testingSettings: SouthConnectorItemTestingSettings;
}

/**
 * Command DTO for testing an existing transformer with pasted input data or an item.
 */
export interface OIBusTestTransformerCommandDTO extends BaseOIBusCommandDTO {
  /**
   * The type of the command.
   */
  type: 'test-transformer';

  /**
   * The ID of the transformer to test.
   * @example "transformer123"
   */
  transformerId: string;

  /**
   * The content of the command: either pasted input data, or an existing (or not-yet-saved) south item to read from.
   */
  commandContent: TransformerTestRequest | OIBusTestTransformerItemCommandContent;
}

/**
 * Union type representing all possible OIBus command DTOs.
 */
export type OIBusCommandDTO =
  | OIBusUpdateVersionCommandDTO
  | OIBusRestartEngineCommandDTO
  | OIBusUpdateEngineGeneralCommandDTO
  | OIBusUpdateEngineWebServerCommandDTO
  | OIBusUpdateEngineProxyCommandDTO
  | OIBusUpdateEngineLoggerCommandDTO
  | OIBusUpdateEngineTransformationCommandDTO
  | OIBusImportConfigurationCommandDTO
  | OIBusOpenInteractiveSessionCommandDTO
  | OIBusDumpMemoryCommandDTO
  | OIBusRetrieveLogsDatabaseCommandDTO
  | OIBusUpdateRegistrationSettingsCommandDTO
  | OIBusCreateScanModeCommandDTO
  | OIBusUpdateScanModeCommandDTO
  | OIBusDeleteScanModeCommandDTO
  | OIBusCreateCertificateCommandDTO
  | OIBusImportCertificateCommandDTO
  | OIBusUpdateCertificateCommandDTO
  | OIBusDeleteCertificateCommandDTO
  | OIBusRevokeCertificateCommandDTO
  | OIBusReinstateCertificateCommandDTO
  | OIBusRevokeCertificateAuthorityCommandDTO
  | OIBusCreateSouthConnectorCommandDTO
  | OIBusUpdateSouthConnectorCommandDTO
  | OIBusDeleteSouthConnectorCommandDTO
  | OIBusTestSouthConnectorCommandDTO
  | OIBusTestSouthConnectorItemCommandDTO
  | OIBusUpdateSouthConnectorStatusCommandDTO
  | OIBusCreateNorthConnectorCommandDTO
  | OIBusUpdateNorthConnectorCommandDTO
  | OIBusDeleteNorthConnectorCommandDTO
  | OIBusTestNorthConnectorCommandDTO
  | OIBusUpdateNorthConnectorStatusCommandDTO
  | OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommandDTO
  | OIBusCreateHistoryQueryCommandDTO
  | OIBusUpdateHistoryQueryCommandDTO
  | OIBusDeleteHistoryQueryCommandDTO
  | OIBusTestHistoryQueryNorthConnectionCommandDTO
  | OIBusTestHistoryQuerySouthConnectionCommandDTO
  | OIBusTestHistoryQuerySouthItemCommandDTO
  | OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommandDTO
  | OIBusUpdateHistoryQueryStatusCommandDTO
  | OIBusSetpointCommandDTO
  | OIBusSearchNorthCacheContentCommandDTO
  | OIBusSearchHistoryCacheContentCommandDTO
  | OIBusGetNorthCacheFileContentCommandDTO
  | OIBusGetHistoryCacheFileContentCommandDTO
  | OIBusUpdateNorthCacheContentCommandDTO
  | OIBusUpdateHistoryCacheContentCommandDTO
  | OIBusCreateCustomTransformerCommandDTO
  | OIBusUpdateCustomTransformerCommandDTO
  | OIBusDeleteCustomTransformerCommandDTO
  | OIBusTestCustomTransformerCommandDTO
  | OIBusTestTransformerCommandDTO;

/**
 * Parameters for searching commands.
 */
export interface CommandSearchParam {
  /**
   * The page number for paginated results.
   * @example 1
   */
  page: number;

  /**
   * The types of commands to filter by.
   * @example ["update-version", "restart-engine"]
   */
  types: Array<OIBusCommandType>;

  /**
   * The statuses of commands to filter by.
   * @example ["RETRIEVED", "RUNNING"]
   */
  status: Array<OIBusCommandStatus>;

  /**
   * Whether to filter by acknowledged commands.
   * @example true
   */
  ack: boolean | undefined;

  /**
   * The start date and time for the search.
   * @example "2023-10-31T00:00:00Z"
   */
  start: Instant | undefined;

  /**
   * The end date and time for the search.
   * @example "2023-10-31T23:59:59Z"
   */
  end: Instant | undefined;
}

/* eslint-disable @typescript-eslint/no-empty-object-type */
import type { BaseEntity } from '../common/types';
import type { OIBusNorthType } from '../connector/north-manifest.model';
import type {
  NorthAmazonS3Settings,
  NorthAzureBlobSettings,
  NorthAzureDataExplorerSettings,
  NorthConsoleSettings,
  NorthFileWriterSettings,
  NorthFTPSettings,
  NorthInfluxDBSettings,
  NorthModbusSettings,
  NorthMQTTSettings,
  NorthMSSQLSettings,
  NorthMySQLSettings,
  NorthOIAnalyticsSettings,
  NorthOPCUASettings,
  NorthOracleSettings,
  NorthPostgreSQLSettings,
  NorthRESTSettings,
  NorthSFTPSettings,
  NorthSQLiteSettings
} from '../connector/north-settings.model';
import type { ScanModeDTO } from './scan-mode.model';
import type { ServerTrustCommandDTO, ServerTrustDTO } from './server-identity.model';
import type { TransformerCommandDTOWithOptions, TransformerDTOWithOptions } from './transformer.model';

/**
 * Lightweight Data Transfer Object for a North connector.
 * Contains only essential information about a North connector.
 */
export interface NorthConnectorLightDTO extends BaseEntity {
  /**
   * The name of the North connector.
   *
   * @example "Debug Console Output"
   */
  name: string;
  /**
   * The type of the North connector.
   *
   * @example "console"
   */
  type: OIBusNorthType;
  /**
   * The description of the North connector.
   *
   * @example "Outputs data to console for debugging purposes"
   */
  description: string;
  /**
   * Whether the North connector is enabled.
   *
   * @example true
   */
  enabled: boolean;
}

export interface NorthConnectorTypedDTO<T extends OIBusNorthType, S> extends BaseEntity {
  /**
   * The name of the North connector.
   *
   * @example "Debug Console Output"
   */
  name: string;
  /**
   * The type of the North connector.
   *
   * @example "console"
   */
  type: T;
  /**
   * The description of the North connector.
   *
   * @example "Outputs data to console for debugging purposes"
   */
  description: string;
  /**
   * Whether the North connector is enabled.
   *
   * @example true
   */
  enabled: boolean;
  /**
   * The settings specific to the North connector type.
   */
  settings: S;
  /**
   * The caching configuration for the North connector.
   */
  caching: {
    /**
     * The trigger configuration for caching.
     */
    trigger: {
      /**
       * The scan mode configuration.
       */
      scanMode: ScanModeDTO;
      /**
       * The number of elements to trigger a send.
       *
       * @example 1
       */
      numberOfElements: number;
      /**
       * The number of files to trigger a send.
       *
       * @example 1
       */
      numberOfFiles: number;
    };
    /**
     * The throttling configuration for caching.
     */
    throttling: {
      /**
       * The minimum delay (in ms) between runs.
       *
       * @example 100
       */
      runMinDelay: number;
      /**
       * The maximum size (in MB) of the cache folder. When reached, new content is discarded. 0 means no limit.
       *
       * @example 1048576
       */
      maxSize: number;
      /**
       * The maximum number of elements in the cache before sending.
       *
       * @example 100
       */
      maxNumberOfElements: number;
      /**
       * The most contents waiting in the queue of the north to be cached: the content received while the queue is full is
       * written to disk, transformed once the queue is empty.
       *
       * @example 100
       */
      maxQueuedContents: number;
      /**
       * The most memory (in MiB) held by the contents waiting in the queue of the north to be cached: the content received
       * while the queue is full is written to disk, transformed once the queue is empty.
       *
       * @example 64
       */
      maxQueuedContentSize: number;
    };
    /**
     * The error handling configuration for caching.
     */
    error: {
      /**
       * The interval (in ms) between retry attempts.
       *
       * @example 1000
       */
      retryInterval: number;
      /**
       * The maximum number of retry attempts.
       *
       * @example 0
       */
      retryCount: number;
      /**
       * The duration (in ms) to retain error files.
       *
       * @example 86400000
       */
      retentionDuration: number;
      /**
       * The maximum size (in MB) of the error folder. When reached, the oldest error files are removed. 0 means no limit.
       *
       * @example 0
       */
      maxSize: number;
    };
    /**
     * The archive configuration for caching.
     */
    archive: {
      /**
       * Whether archiving is enabled.
       *
       * @example false
       */
      enabled: boolean;
      /**
       * The duration (in ms) to retain archived files.
       *
       * @example 0
       */
      retentionDuration: number;
      /**
       * The maximum size (in MB) of the archive folder. When reached, the oldest archive files are removed. 0 means no limit.
       *
       * @example 0
       */
      maxSize: number;
    };
  };
  /**
   * The list of transformers applied to the data.
   */
  transformers: Array<TransformerDTOWithOptions>;
  /**
   * The trust of the connector in the identity of its server, for the connectors which check it: the entry of the
   * certificate store its settings select.
   */
  serverTrust: ServerTrustDTO;
}

// ── Named variants (tsoa uses these as schema names) ─────────────────────
/** North connector configuration for Amazon S3. */
export interface NorthConnectorAmazonS3DTO extends NorthConnectorTypedDTO<'aws-s3', NorthAmazonS3Settings> {}
/** North connector configuration for Azure Blob Storage. */
export interface NorthConnectorAzureBlobDTO extends NorthConnectorTypedDTO<'azure-blob', NorthAzureBlobSettings> {}
/** North connector configuration for Azure Data Explorer. */
export interface NorthConnectorAzureDataExplorerDTO extends NorthConnectorTypedDTO<'azure-data-explorer', NorthAzureDataExplorerSettings> {}
/** North connector configuration for the Console debug output. */
export interface NorthConnectorConsoleDTO extends NorthConnectorTypedDTO<'console', NorthConsoleSettings> {}
/** North connector configuration for the File Writer. */
export interface NorthConnectorFileWriterDTO extends NorthConnectorTypedDTO<'file-writer', NorthFileWriterSettings> {}
/** North connector configuration for Modbus. */
export interface NorthConnectorModbusDTO extends NorthConnectorTypedDTO<'modbus', NorthModbusSettings> {}
/** North connector configuration for MQTT. */
export interface NorthConnectorMQTTDTO extends NorthConnectorTypedDTO<'mqtt', NorthMQTTSettings> {}
/** North connector configuration for OIAnalytics. */
export interface NorthConnectorOIAnalyticsDTO extends NorthConnectorTypedDTO<'oianalytics', NorthOIAnalyticsSettings> {}
/** North connector configuration for OPC UA. */
export interface NorthConnectorOPCUADTO extends NorthConnectorTypedDTO<'opcua', NorthOPCUASettings> {}
/** North connector configuration for SQL Server. */
export interface NorthConnectorMSSQLDTO extends NorthConnectorTypedDTO<'mssql', NorthMSSQLSettings> {}
/** North connector configuration for MySQL and MariaDB. */
export interface NorthConnectorMySQLDTO extends NorthConnectorTypedDTO<'mysql', NorthMySQLSettings> {}
/** North connector configuration for SQLite. */
export interface NorthConnectorSQLiteDTO extends NorthConnectorTypedDTO<'sqlite', NorthSQLiteSettings> {}
/** North connector configuration for Oracle. */
export interface NorthConnectorOracleDTO extends NorthConnectorTypedDTO<'oracle', NorthOracleSettings> {}
/** North connector configuration for PostgreSQL. */
export interface NorthConnectorPostgreSQLDTO extends NorthConnectorTypedDTO<'postgresql', NorthPostgreSQLSettings> {}
/** North connector configuration for the REST API. */
export interface NorthConnectorRESTDTO extends NorthConnectorTypedDTO<'rest', NorthRESTSettings> {}
/** North connector configuration for InfluxDB. */
export interface NorthConnectorInfluxDBDTO extends NorthConnectorTypedDTO<'influxdb', NorthInfluxDBSettings> {}
/** North connector configuration for FTP file transfer. */
export interface NorthConnectorFTPDTO extends NorthConnectorTypedDTO<'ftp', NorthFTPSettings> {}
/** North connector configuration for SFTP file transfer. */
export interface NorthConnectorSFTPDTO extends NorthConnectorTypedDTO<'sftp', NorthSFTPSettings> {}

/**
 * Data Transfer Object for a North connector.
 * Contains all configuration details of a North connector.
 */
export type NorthConnectorDTO =
  | NorthConnectorAmazonS3DTO
  | NorthConnectorAzureBlobDTO
  | NorthConnectorAzureDataExplorerDTO
  | NorthConnectorConsoleDTO
  | NorthConnectorFileWriterDTO
  | NorthConnectorModbusDTO
  | NorthConnectorMQTTDTO
  | NorthConnectorOIAnalyticsDTO
  | NorthConnectorOPCUADTO
  | NorthConnectorMSSQLDTO
  | NorthConnectorMySQLDTO
  | NorthConnectorSQLiteDTO
  | NorthConnectorOracleDTO
  | NorthConnectorPostgreSQLDTO
  | NorthConnectorRESTDTO
  | NorthConnectorInfluxDBDTO
  | NorthConnectorFTPDTO
  | NorthConnectorSFTPDTO;

export interface NorthConnectorCommandTypedDTO<T extends OIBusNorthType, S> {
  /**
   * The name of the North connector.
   *
   * @example "Debug Console Output"
   */
  name: string;
  /**
   * The type of the North connector.
   *
   * @example "console"
   */
  type: T;
  /**
   * The description of the North connector.
   *
   * @example "Outputs data to console for debugging purposes"
   */
  description: string;
  /**
   * Whether the North connector is enabled.
   *
   * @example true
   */
  enabled: boolean;
  /**
   * The settings specific to the North connector type.
   */
  settings: S;
  /**
   * The caching configuration for the North connector.
   */
  caching: {
    /**
     * The trigger configuration for caching.
     */
    trigger: {
      /**
       * The ID of the scan mode.
       *
       * @example "scanModeId1"
       */
      scanModeId: string;
      /**
       * The name of the scan mode. Used to select a scan mode when its ID is unavailable
       *
       * @example null
       */
      scanModeName: string | null;
      /**
       * The number of elements to trigger a send.
       *
       * @example 1
       */
      numberOfElements: number;
      /**
       * The number of files to trigger a send.
       *
       * @example 1
       */
      numberOfFiles: number;
    };
    /**
     * The throttling configuration for caching.
     */
    throttling: {
      /**
       * The minimum delay (in ms) between runs.
       *
       * @example 100
       */
      runMinDelay: number;
      /**
       * The maximum size (in MB) of the cache folder. When reached, new content is discarded. 0 means no limit.
       *
       * @example 1048576
       */
      maxSize: number;
      /**
       * The maximum number of elements in the cache before sending.
       *
       * @example 100
       */
      maxNumberOfElements: number;
      /**
       * The most contents waiting in the queue of the north to be cached: the content received while the queue is full is
       * written to disk, transformed once the queue is empty.
       *
       * @example 100
       */
      maxQueuedContents: number;
      /**
       * The most memory (in MiB) held by the contents waiting in the queue of the north to be cached: the content received
       * while the queue is full is written to disk, transformed once the queue is empty.
       *
       * @example 64
       */
      maxQueuedContentSize: number;
    };
    /**
     * The error handling configuration for caching.
     */
    error: {
      /**
       * The interval (in ms) between retry attempts.
       *
       * @example 1000
       */
      retryInterval: number;
      /**
       * The maximum number of retry attempts.
       *
       * @example 0
       */
      retryCount: number;
      /**
       * The duration (in ms) to retain error files.
       *
       * @example 86400000
       */
      retentionDuration: number;
      /**
       * The maximum size (in MB) of the error folder. When reached, the oldest error files are removed. 0 means no limit.
       *
       * @example 0
       */
      maxSize: number;
    };
    /**
     * The archive configuration for caching.
     */
    archive: {
      /**
       * Whether archiving is enabled.
       *
       * @example false
       */
      enabled: boolean;
      /**
       * The duration (in ms) to retain archived files.
       *
       * @example 0
       */
      retentionDuration: number;
      /**
       * The maximum size (in MB) of the archive folder. When reached, the oldest archive files are removed. 0 means no limit.
       *
       * @example 0
       */
      maxSize: number;
    };
  };
  /**
   * The list of transformers to apply to the data.
   *
   * @example []
   */
  transformers: Array<TransformerCommandDTOWithOptions>;
  /**
   * The identity of its server trusted in the form of the connector, after a connection test: added to the certificate
   * store and selected in the settings. Omitted, the settings select the entry of the store trusted.
   */
  serverTrust?: ServerTrustCommandDTO;
}

// ── Named command variants (tsoa uses these as schema names) ──────────────
/** North connector command for Amazon S3. */
export interface NorthConnectorAmazonS3CommandDTO extends NorthConnectorCommandTypedDTO<'aws-s3', NorthAmazonS3Settings> {}
/** North connector command for Azure Blob Storage. */
export interface NorthConnectorAzureBlobCommandDTO extends NorthConnectorCommandTypedDTO<'azure-blob', NorthAzureBlobSettings> {}
/** North connector command for Azure Data Explorer. */
export interface NorthConnectorAzureDataExplorerCommandDTO extends NorthConnectorCommandTypedDTO<
  'azure-data-explorer',
  NorthAzureDataExplorerSettings
> {}
/** North connector command for the Console debug output. */
export interface NorthConnectorConsoleCommandDTO extends NorthConnectorCommandTypedDTO<'console', NorthConsoleSettings> {}
/** North connector command for the File Writer. */
export interface NorthConnectorFileWriterCommandDTO extends NorthConnectorCommandTypedDTO<'file-writer', NorthFileWriterSettings> {}
/** North connector command for Modbus. */
export interface NorthConnectorModbusCommandDTO extends NorthConnectorCommandTypedDTO<'modbus', NorthModbusSettings> {}
/** North connector command for MQTT. */
export interface NorthConnectorMQTTCommandDTO extends NorthConnectorCommandTypedDTO<'mqtt', NorthMQTTSettings> {}
/** North connector command for OIAnalytics. */
export interface NorthConnectorOIAnalyticsCommandDTO extends NorthConnectorCommandTypedDTO<'oianalytics', NorthOIAnalyticsSettings> {}
/** North connector command for OPC UA. */
export interface NorthConnectorOPCUACommandDTO extends NorthConnectorCommandTypedDTO<'opcua', NorthOPCUASettings> {}
/** North connector command for SQL Server. */
export interface NorthConnectorMSSQLCommandDTO extends NorthConnectorCommandTypedDTO<'mssql', NorthMSSQLSettings> {}
/** North connector command for MySQL and MariaDB. */
export interface NorthConnectorMySQLCommandDTO extends NorthConnectorCommandTypedDTO<'mysql', NorthMySQLSettings> {}
/** North connector command for SQLite. */
export interface NorthConnectorSQLiteCommandDTO extends NorthConnectorCommandTypedDTO<'sqlite', NorthSQLiteSettings> {}
/** North connector command for Oracle. */
export interface NorthConnectorOracleCommandDTO extends NorthConnectorCommandTypedDTO<'oracle', NorthOracleSettings> {}
/** North connector command for PostgreSQL. */
export interface NorthConnectorPostgreSQLCommandDTO extends NorthConnectorCommandTypedDTO<'postgresql', NorthPostgreSQLSettings> {}
/** North connector command for the REST API. */
export interface NorthConnectorRESTCommandDTO extends NorthConnectorCommandTypedDTO<'rest', NorthRESTSettings> {}
/** North connector command for InfluxDB. */
export interface NorthConnectorInfluxDBCommandDTO extends NorthConnectorCommandTypedDTO<'influxdb', NorthInfluxDBSettings> {}
/** North connector command for FTP file transfer. */
export interface NorthConnectorFTPCommandDTO extends NorthConnectorCommandTypedDTO<'ftp', NorthFTPSettings> {}
/** North connector command for SFTP file transfer. */
export interface NorthConnectorSFTPCommandDTO extends NorthConnectorCommandTypedDTO<'sftp', NorthSFTPSettings> {}

/**
 * Command Data Transfer Object for creating or updating a North connector.
 * Used as the request body for North connector creation/update endpoints.
 */
export type NorthConnectorCommandDTO =
  | NorthConnectorAmazonS3CommandDTO
  | NorthConnectorAzureBlobCommandDTO
  | NorthConnectorAzureDataExplorerCommandDTO
  | NorthConnectorConsoleCommandDTO
  | NorthConnectorFileWriterCommandDTO
  | NorthConnectorModbusCommandDTO
  | NorthConnectorMQTTCommandDTO
  | NorthConnectorOIAnalyticsCommandDTO
  | NorthConnectorOPCUACommandDTO
  | NorthConnectorMSSQLCommandDTO
  | NorthConnectorMySQLCommandDTO
  | NorthConnectorSQLiteCommandDTO
  | NorthConnectorOracleCommandDTO
  | NorthConnectorPostgreSQLCommandDTO
  | NorthConnectorRESTCommandDTO
  | NorthConnectorInfluxDBCommandDTO
  | NorthConnectorFTPCommandDTO
  | NorthConnectorSFTPCommandDTO;

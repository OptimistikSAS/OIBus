import type { Instant } from '../common/types';
import type { WebServerProtocol } from '../domain/engine.model';
import type { OIBusFullConfigurationCommandDTO, OIBusHistoryQueriesCommandDTO } from './oianalytics-configuration.model';

/**
 * The configuration itself: every section of the `full-config` message OIBus sends to OIAnalytics,
 * plus the `historyQueries` of its `history-queries` message, side by side. Using the OIAnalytics
 * DTOs as-is means a file produced by OIAnalytics (from the messages it received) and a file exported
 * by OIBus share one format.
 */
export type OIBusConfigurationDTO = OIBusFullConfigurationCommandDTO & OIBusHistoryQueriesCommandDTO;

/**
 * A full, secret-free, portable snapshot of an OIBus instance's configuration, produced by the config
 * export endpoint (or by OIAnalytics) and consumed by the config import endpoint.
 */
export interface ConfigExportDTO {
  /**
   * Version of the OIBus the configuration comes from (for a file produced by OIAnalytics, the
   * version of the OIBus that sent the messages, not of OIAnalytics). Drives which config upgrades
   * an import applies, and an import is rejected when it is newer than the importing instance.
   */
  oibusVersion: string;
  /** Informational only — never read by the import. */
  exportedAt: Instant;
  config: OIBusConfigurationDTO;
}

export interface ConfigImportResponseDTO {
  /** `oibusVersion` of the imported file. */
  fromVersion: string;
  /** Version of the OIBus instance the configuration was upgraded to and imported into. */
  toVersion: string;
  appliedUpgrades: Array<{ version: string; description: string }>;
  warnings: Array<string>;
  /** The web server port OIBus listens on once restarted, when the import changed its port or protocol; null otherwise. */
  newPort: number | null;
  /** The web server protocol OIBus serves once restarted, when the import changed its port or protocol; null otherwise. */
  newProtocol: WebServerProtocol | null;
}

/**
 * What a config import would write, returned by the import preview endpoint without writing anything:
 * the file's configuration once brought to the current shape by the config upgrade chain and
 * validated, so the caller can review every entity before confirming the actual import.
 */
export interface ConfigImportPreviewDTO {
  /** `oibusVersion` of the previewed file. */
  fromVersion: string;
  /** Version of the OIBus instance the configuration was upgraded to. */
  toVersion: string;
  appliedUpgrades: Array<{ version: string; description: string }>;
  config: OIBusConfigurationDTO;
}

/**
 * One entity/field that failed post-upgrade validation during a config import. Shared between the
 * backend (which builds these inside `ConfigImportError`) and the frontend (which renders them so a
 * rejected import is actionable instead of a single opaque message).
 */
export interface ConfigImportEntityValidationError {
  scope: string;
  entityId?: string;
  entityName?: string;
  message: string;
}

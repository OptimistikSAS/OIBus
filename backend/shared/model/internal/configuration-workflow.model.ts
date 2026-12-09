import type { ScanModeDTO } from '../api/scan-mode.model';
import type { BaseEntity } from '../common/types';
import type { RecordAddedField, RecordFieldProcess, RecordFilterCondition } from '../domain/configuration-workflow.model';

/**
 * A Configuration Workflow: discovers a data source, decides which of what it found actually
 * warrants a configuration change, and either creates/updates south items from it or forwards the raw
 * eligible records to OIAnalytics — run once by hand or recurringly on a scan mode.
 *
 * Exactly one of `itemFieldMapping`/`pushToOIAnalytics` applies — a workflow is either local
 * (`itemFieldMapping` set, `pushToOIAnalytics` false) or remote (`itemFieldMapping` null,
 * `pushToOIAnalytics` true), enforced at the service layer. Remote additionally requires OIBus to be
 * registered with OIAnalytics.
 */
export interface ConfigurationWorkflowDTO extends BaseEntity {
  /**
   * Unique per south connector.
   * @example "Reactor OPC UA discovery"
   */
  name: string;

  /**
   * An optional free-text description of the workflow.
   * @example "Creates an item for each variable of the reactor"
   */
  description: string | null;

  /**
   * The south connector this workflow discovers from.
   * @example "b7f8e6d2-1c3a-4b5d-9e0f-2a3b4c5d6e7f"
   */
  southId: string;

  /**
   * What to (re-)discover — connector-specific (e.g. `{ rootNodeId: "ns=1;s=Root" }` for OPC UA,
   * `{ query: "SELECT ..." }` for SQL).
   */
  discoveryScope: Record<string, unknown>;

  /**
   * Local mode only: discovered-record field(s) — possibly composite — that uniquely identify a record
   * across re-runs. Always empty for a remote workflow (`pushToOIAnalytics` true), which never diffs
   * against a previous run.
   * @example ["nodeId"]
   */
  identityKeyFields: Array<string>;

  /**
   * How fields of every discovered record are processed (upper case, substring, date time conversion...) before the
   * eligibility filter - empty means the records are kept as discovered.
   */
  fieldProcesses: Array<RecordFieldProcess>;

  /**
   * The fields added to every discovered record, in order, after the processing of the discovered fields and before
   * their own processing (see `fieldProcesses`) and the eligibility filter - empty adds none.
   */
  addedFields: Array<RecordAddedField>;

  /** Conditions a discovered record must all satisfy to be eligible for action — empty means every record is eligible. */
  eligibilityFilter: Array<RecordFilterCondition>;

  /**
   * Local mode: discovered record → item name/settings, as a key → expression bag. Null when this
   * workflow is remote (`pushToOIAnalytics` true) instead.
   * @example { "name": "{{name}}", "settings.nodeId": "{{nodeId}}" }
   */
  itemFieldMapping: Record<string, string> | null;

  /**
   * Remote mode: forward every run's raw eligible records to OIAnalytics as-is (no mapping, no local
   * item, no per-record diffing) instead of creating/updating items locally. Requires OIBus to be
   * registered with OIAnalytics.
   */
  pushToOIAnalytics: boolean;

  /**
   * Remote mode: the fields of the eligible records sent to OIAnalytics, in this order - empty sends every field. Always
   * empty for a local workflow.
   * @example ["nodeId", "path", "unit"]
   */
  pushedFields: Array<string>;

  /** Null means manual-only — the workflow only ever runs when explicitly triggered. */
  scanMode: ScanModeDTO | null;

  enabled: boolean;
}

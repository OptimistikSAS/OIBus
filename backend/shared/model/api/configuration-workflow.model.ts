import type { OIBusRecord } from '../common/content.model';
import type {
  RecordAddedField,
  RecordFieldProcess,
  RecordFieldValues,
  RecordFilterCondition,
  WorkflowPreviewEntryStatus
} from '../domain/configuration-workflow.model';

export interface ConfigurationWorkflowCommandDTO {
  /**
   * The ID of the workflow - null (or a `temp_`-prefixed id minted client-side) when creating a new one.
   * Only meaningful when the workflow is sent as part of a south connector command; ignored by the
   * standalone workflow endpoints, which take the id from the path.
   * @example null
   */
  id: string | null;

  name: string;
  /**
   * An optional free-text description of the workflow.
   * @example "Creates an item for each variable of the reactor"
   */
  description: string | null;
  discoveryScope: Record<string, unknown>;

  /**
   * Local mode: at least one field is required. Remote mode (`pushToOIAnalytics` true): ignored, and
   * stored empty — send `[]`.
   * @example ["nodeId"]
   */
  identityKeyFields: Array<string>;
  fieldProcesses: Array<RecordFieldProcess>;
  addedFields: Array<RecordAddedField>;
  eligibilityFilter: Array<RecordFilterCondition>;
  itemFieldMapping: Record<string, string> | null;
  pushToOIAnalytics: boolean;

  /**
   * Remote mode: the fields of the eligible records sent to OIAnalytics, in this order - empty sends every field. Local
   * mode: ignored, and stored empty — send `[]`.
   * @example ["nodeId", "path", "unit"]
   */
  pushedFields: Array<string>;

  /**
   * The ID of the scan mode to use for this workflow, or null for manual-only.
   * @example null
   */
  scanModeId: string | null;

  enabled: boolean;
}

/**
 * One entry of a workflow preview - a discovered record classified against what the previous run last
 * saw for the same identity key, without writing anything.
 */
export interface WorkflowPreviewEntryDTO {
  /** The identity key computed from the workflow's `identityKeyFields`. */
  key: string;
  status: WorkflowPreviewEntryStatus;
  /** The freshly discovered record - null for `missing` entries, which weren't found this time. */
  record: OIBusRecord | null;
  /** The previous run's snapshot for this key - null for a brand new (`new`) entry. */
  previousMetadata: Record<string, unknown> | null;
}

/**
 * A dry run of a Configuration Workflow: identical discovery as a real run, but nothing is written - no
 * items, no point metadata, no `workflow_runs` record, no OIAnalytics push. Discovery itself is a real
 * round-trip to the data source, so a preview costs what a run costs minus the writes.
 */
export interface WorkflowPreviewResultDTO {
  discoveredCount: number;
  eligibleCount: number;
  /** Local (item-creating) workflow only - the per-entry new/changed/unchanged/missing classification
   *  against the previous run. Empty for a remote workflow. */
  entries: Array<WorkflowPreviewEntryDTO>;
  /** Remote (push-to-OIAnalytics) workflow only - the eligible records that would be sent, as processed by the
   *  field processes, with no mapping or diffing applied. Empty for a local workflow. */
  records: Array<OIBusRecord>;
  /**
   * The first values of each field of the discovered records, as discovered - before the field processes and the
   * eligibility filter: what a field process is tested on. The values of an added field are the ones it is added with,
   * before its own processing.
   * @example { "path": ["Plant/Reactor/Temperature", "Plant/Reactor/Pressure"] }
   */
  samples: Record<string, RecordFieldValues>;
}

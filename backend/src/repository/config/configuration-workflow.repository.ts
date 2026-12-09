import type { Database } from 'better-sqlite3';

import type {
  ConfigurationWorkflowCommand,
  ConfigurationWorkflowEntity,
  ConfigurationWorkflowSouthCommand
} from '../../model/configuration-workflow.model';
import type AuditService from '../../service/audit.service';
import { generateRandomId } from '../../service/utils';
import { scanModeAliasedColumns, toScanModeFromPrefixedRow } from './scan-mode.repository';

const CONFIGURATION_WORKFLOWS_TABLE = 'configuration_workflows';
const SCAN_MODE_TABLE = 'scan_modes';

const SELECT_COLUMNS =
  'w.id, w.created_at, w.updated_at, w.created_by, w.updated_by, w.name, w.description, w.south_id, ' +
  'w.discovery_scope, w.identity_key_fields, w.field_processes, w.added_fields, w.eligibility_filter, w.item_field_mapping, ' +
  'w.push_to_oi_analytics, w.pushed_fields, ' +
  'w.scan_mode_id, w.enabled';

/**
 * Repository used for Configuration Workflows
 */
export default class ConfigurationWorkflowRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
  }

  findById(id: string): ConfigurationWorkflowEntity | null {
    const query =
      `SELECT ${SELECT_COLUMNS}, ${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${CONFIGURATION_WORKFLOWS_TABLE} w LEFT JOIN ${SCAN_MODE_TABLE} s ON w.scan_mode_id = s.id WHERE w.id = ?;`;
    const result = this.database.prepare(query).get(id) as Record<string, unknown> | undefined;
    return result ? toConfigurationWorkflow(result) : null;
  }

  findAll(): Array<ConfigurationWorkflowEntity> {
    const query =
      `SELECT ${SELECT_COLUMNS}, ${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${CONFIGURATION_WORKFLOWS_TABLE} w LEFT JOIN ${SCAN_MODE_TABLE} s ON w.scan_mode_id = s.id ` +
      `ORDER BY w.south_id, w.created_at;`;
    return this.database
      .prepare(query)
      .all()
      .map(result => toConfigurationWorkflow(result as Record<string, unknown>));
  }

  findBySouthId(southId: string): Array<ConfigurationWorkflowEntity> {
    const query =
      `SELECT ${SELECT_COLUMNS}, ${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${CONFIGURATION_WORKFLOWS_TABLE} w LEFT JOIN ${SCAN_MODE_TABLE} s ON w.scan_mode_id = s.id ` +
      `WHERE w.south_id = ? ORDER BY w.created_at;`;
    return this.database
      .prepare(query)
      .all(southId)
      .map(result => toConfigurationWorkflow(result as Record<string, unknown>));
  }

  findByNameAndSouthId(name: string, southId: string): ConfigurationWorkflowEntity | null {
    const query =
      `SELECT ${SELECT_COLUMNS}, ${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${CONFIGURATION_WORKFLOWS_TABLE} w LEFT JOIN ${SCAN_MODE_TABLE} s ON w.scan_mode_id = s.id ` +
      `WHERE w.name = ? AND w.south_id = ?;`;
    const result = this.database.prepare(query).get(name, southId) as Record<string, unknown> | undefined;
    return result ? toConfigurationWorkflow(result) : null;
  }

  create(command: ConfigurationWorkflowCommand, createdBy: string, id = generateRandomId(6)): ConfigurationWorkflowEntity {
    const insertQuery =
      `INSERT INTO ${CONFIGURATION_WORKFLOWS_TABLE} ` +
      `(id, name, description, south_id, discovery_scope, identity_key_fields, field_processes, added_fields, eligibility_filter, ` +
      `item_field_mapping, ` +
      `push_to_oi_analytics, pushed_fields, scan_mode_id, enabled, created_by, updated_by, created_at, updated_at) ` +
      `VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;
    this.database
      .prepare(insertQuery)
      .run(
        id,
        command.name,
        command.description ?? null,
        command.southId,
        JSON.stringify(command.discoveryScope),
        JSON.stringify(command.identityKeyFields),
        JSON.stringify(command.fieldProcesses),
        JSON.stringify(command.addedFields),
        JSON.stringify(command.eligibilityFilter),
        command.itemFieldMapping !== null ? JSON.stringify(command.itemFieldMapping) : null,
        +command.pushToOIAnalytics,
        JSON.stringify(command.pushedFields),
        command.scanMode?.id ?? null,
        +command.enabled,
        createdBy,
        createdBy
      );
    const created = this.findById(id);
    if (!created) {
      throw new Error(`Failed to create configuration workflow with id ${id}`);
    }
    this.auditService.record(
      'configuration_workflow',
      created.id,
      'CREATE',
      null,
      created as unknown as Record<string, unknown>,
      createdBy
    );
    return created;
  }

  update(id: string, command: Omit<ConfigurationWorkflowCommand, 'southId'>, updatedBy: string): void {
    const before = this.findById(id);
    const query =
      `UPDATE ${CONFIGURATION_WORKFLOWS_TABLE} ` +
      `SET name = ?, description = ?, discovery_scope = ?, identity_key_fields = ?, field_processes = ?, added_fields = ?, ` +
      `eligibility_filter = ?, ` +
      `item_field_mapping = ?, ` +
      `push_to_oi_analytics = ?, pushed_fields = ?, scan_mode_id = ?, enabled = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE id = ?;`;
    this.database
      .prepare(query)
      .run(
        command.name,
        command.description ?? null,
        JSON.stringify(command.discoveryScope),
        JSON.stringify(command.identityKeyFields),
        JSON.stringify(command.fieldProcesses),
        JSON.stringify(command.addedFields),
        JSON.stringify(command.eligibilityFilter),
        command.itemFieldMapping !== null ? JSON.stringify(command.itemFieldMapping) : null,
        +command.pushToOIAnalytics,
        JSON.stringify(command.pushedFields),
        command.scanMode?.id ?? null,
        +command.enabled,
        updatedBy,
        id
      );
    const after = this.findById(id);
    this.auditService.record(
      'configuration_workflow',
      id,
      'UPDATE',
      before as unknown as Record<string, unknown> | null,
      after as unknown as Record<string, unknown>,
      updatedBy
    );
  }

  /**
   * Makes a south connector's workflows match `workflows`: existing workflows missing from it are deleted,
   * those it references by id are updated, and the others are created with a fresh id. Deletions run
   * first, so a workflow can take the name of one removed in the same call. Not wrapped in its own
   * transaction - called from within `SouthConnectorRepository.saveSouth`'s.
   */
  syncForSouth(southId: string, workflows: Array<ConfigurationWorkflowSouthCommand>, updatedBy: string): void {
    const existingIds = new Set(this.findBySouthId(southId).map(workflow => workflow.id));
    const incomingIds = new Set(workflows.map(workflow => workflow.id).filter(id => id !== null && existingIds.has(id)));
    for (const existingId of existingIds) {
      if (!incomingIds.has(existingId)) {
        this.delete(existingId, updatedBy);
      }
    }
    for (const { id, ...command } of workflows) {
      if (id !== null && incomingIds.has(id)) {
        this.update(id, command, updatedBy);
      } else {
        this.create({ ...command, southId }, updatedBy);
      }
    }
  }

  delete(id: string, deletedBy: string): void {
    const before = this.findById(id);
    // Cascades to workflow_runs/item_point_metadata (added in a later migration) via foreign key.
    this.database.prepare(`DELETE FROM ${CONFIGURATION_WORKFLOWS_TABLE} WHERE id = ?;`).run(id);
    if (before) {
      this.auditService.record('configuration_workflow', id, 'DELETE', before as unknown as Record<string, unknown>, null, deletedBy);
    }
  }
}

export const toConfigurationWorkflow = (result: Record<string, unknown>): ConfigurationWorkflowEntity => ({
  id: result.id as string,
  name: result.name as string,
  description: (result.description as string | null) ?? null,
  southId: result.south_id as string,
  discoveryScope: JSON.parse(result.discovery_scope as string),
  identityKeyFields: JSON.parse(result.identity_key_fields as string),
  fieldProcesses: JSON.parse(result.field_processes as string),
  addedFields: JSON.parse(result.added_fields as string),
  eligibilityFilter: JSON.parse(result.eligibility_filter as string),
  itemFieldMapping: result.item_field_mapping !== null ? JSON.parse(result.item_field_mapping as string) : null,
  pushToOIAnalytics: Boolean(result.push_to_oi_analytics),
  pushedFields: JSON.parse(result.pushed_fields as string),
  scanMode: result.scan_mode_id != null ? toScanModeFromPrefixedRow(result, 'sm_') : null,
  enabled: Boolean(result.enabled),
  createdBy: result.created_by as string,
  updatedBy: result.updated_by as string,
  createdAt: result.created_at as string,
  updatedAt: result.updated_at as string
});

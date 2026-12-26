import type { Database } from 'better-sqlite3';

import type { OIBusNorthType } from '../../../shared/model/connector/north-manifest.model';
import type { NorthSettings } from '../../../shared/model/connector/north-settings.model';
import type { OIBusSouthType } from '../../../shared/model/connector/south-manifest.model';

import type { NorthConnectorEntity, NorthConnectorEntityLight } from '../../model/north-connector.model';
import type { ScanMode } from '../../model/scan-mode.model';
import type { SouthConnectorEntityLight, SouthConnectorItemEntityLight, SouthItemGroupEntity } from '../../model/south-connector.model';
import type { NorthTransformerWithOptions, TransformerSource } from '../../model/transformer.model';
import { NotFoundError } from '../../model/types';
import type AuditService from '../../service/audit.service';
import { redactAuditSnapshots } from '../../service/audit.service';
import { encryptionService } from '../../service/encryption.service';
import { northManifestList } from '../../service/north-manifests';
import { toTrustSettingsUpdate } from '../../service/server-trust.utils';
import { withoutSecretOptions } from '../../service/transformer-options.utils';
import { generateRandomId } from '../../service/utils';
import { scanModeAliasedColumns, scanModeColumns, toScanMode } from './scan-mode.repository';
import { toSouthItemGroup } from './south-item-group.repository';
import { toTransformer } from './transformer.repository';

const NORTH_CONNECTORS_TABLE = 'north_connectors';
const USER_IGNORED_WARNINGS_TABLE = 'user_ignored_warnings';
const SOUTH_CONNECTORS_TABLE = 'south_connectors';
const SOUTH_ITEMS_TABLE = 'south_items';
const TRANSFORMERS_TABLE = 'transformers';
const NORTH_TRANSFORMERS_TABLE = 'north_transformers';
const NORTH_TRANSFORMERS_ITEMS_TABLE = 'north_transformers_items';
const SOUTH_ITEM_GROUPS_TABLE = 'south_item_groups';
const GROUP_ITEMS_TABLE = 'group_items';
const SCAN_MODE_TABLE = 'scan_modes';

export default class NorthConnectorRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
  }

  findAllNorth(): Array<NorthConnectorEntityLight> {
    const query = `SELECT id, name, type, description, enabled, created_by, updated_by, created_at, updated_at FROM ${NORTH_CONNECTORS_TABLE};`;
    return this.database
      .prepare(query)
      .all()
      .map(result => this.toNorthConnectorLight(result as Record<string, string>));
  }

  findAllNorthFull(): Array<NorthConnectorEntity<NorthSettings>> {
    const query =
      `SELECT id, name, type, description, enabled, settings, ` +
      `caching_trigger_schedule, caching_trigger_number_of_elements, caching_trigger_number_of_files, ` +
      `caching_throttling_run_min_delay, caching_throttling_cache_max_size, caching_throttling_max_number_of_elements, ` +
      `caching_throttling_max_queued_contents, caching_throttling_max_queued_content_size, ` +
      `caching_error_retry_interval, caching_error_retry_count, caching_error_retention_duration, caching_error_max_size, ` +
      `caching_archive_enabled, caching_archive_retention_duration, caching_archive_max_size, created_by, updated_by, created_at, updated_at ` +
      `FROM ${NORTH_CONNECTORS_TABLE};`;
    return this.database
      .prepare(query)
      .all()
      .map(result => this.toNorthConnector(result as Record<string, string | number>));
  }

  /** The settings of a North connector, without loading its transformers: null when there is no such connector */
  findNorthSettings(id: string): NorthSettings | null {
    const result = this.database
      .prepare<[string], { settings: string }>(`SELECT settings FROM ${NORTH_CONNECTORS_TABLE} WHERE id = ?;`)
      .get(id);
    return result ? (JSON.parse(result.settings) as NorthSettings) : null;
  }

  findNorthById(id: string): NorthConnectorEntity<NorthSettings> | null {
    const query =
      `SELECT id, name, type, description, enabled, settings, ` +
      `caching_trigger_schedule, caching_trigger_number_of_elements, caching_trigger_number_of_files, ` +
      `caching_throttling_run_min_delay, caching_throttling_cache_max_size, caching_throttling_max_number_of_elements, ` +
      `caching_throttling_max_queued_contents, caching_throttling_max_queued_content_size, ` +
      `caching_error_retry_interval, caching_error_retry_count, caching_error_retention_duration, caching_error_max_size, ` +
      `caching_archive_enabled, caching_archive_retention_duration, caching_archive_max_size, created_by, updated_by, created_at, updated_at ` +
      `FROM ${NORTH_CONNECTORS_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(id);
    if (!result) return null;
    return this.toNorthConnector(result as Record<string, string | number>);
  }

  /**
   * Inserts or updates a north connector. Whether a given `north.id` is treated as "create" or
   * "update" is decided by whether a row for that id already exists — not merely by whether `id` is
   * set — so a caller (e.g. config import) can preserve a specific id for a brand-new row instead of
   * always getting a freshly generated one. Every normal caller only ever passes either no id (new
   * connector from the UI) or the id of a connector it just read back from this repository, so this
   * is not a behavior change for them.
   */
  saveNorth(north: NorthConnectorEntity<NorthSettings>, isNewConnector: boolean): void {
    const beforeConnector = isNewConnector ? null : this.findNorthById(north.id);
    if (!isNewConnector && !beforeConnector) {
      // See the identical guard in SouthConnectorRepository.saveSouth: an update whose target was
      // deleted by another request in the meantime must fail loudly, not silently resurrect it.
      throw new NotFoundError(`North connector "${north.id}" not found`);
    }
    const transaction = this.database.transaction(() => {
      if (isNewConnector) {
        if (!north.id) {
          north.id = generateRandomId(6);
        }
        const insertQuery =
          `INSERT INTO ${NORTH_CONNECTORS_TABLE} (id, name, type, description, enabled, settings, ` +
          `caching_trigger_schedule, caching_trigger_number_of_elements, caching_trigger_number_of_files, ` +
          `caching_throttling_run_min_delay, caching_throttling_cache_max_size, caching_throttling_max_number_of_elements, ` +
          `caching_throttling_max_queued_contents, caching_throttling_max_queued_content_size, ` +
          `caching_error_retry_interval, caching_error_retry_count, caching_error_retention_duration, caching_error_max_size, ` +
          `caching_archive_enabled, caching_archive_retention_duration, caching_archive_max_size, created_by, updated_by, created_at, updated_at) ` +
          `VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;
        this.database
          .prepare(insertQuery)
          .run(
            north.id,
            north.name,
            north.type,
            north.description,
            +north.enabled,
            JSON.stringify(north.settings),
            north.caching.trigger.scanMode.id,
            north.caching.trigger.numberOfElements,
            north.caching.trigger.numberOfFiles,
            north.caching.throttling.runMinDelay,
            north.caching.throttling.maxSize,
            north.caching.throttling.maxNumberOfElements,
            north.caching.throttling.maxQueuedContents,
            north.caching.throttling.maxQueuedContentSize,
            north.caching.error.retryInterval,
            north.caching.error.retryCount,
            north.caching.error.retentionDuration,
            north.caching.error.maxSize,
            +north.caching.archive.enabled,
            north.caching.archive.retentionDuration,
            north.caching.archive.maxSize,
            north.createdBy,
            north.updatedBy
          );
      } else {
        const query =
          `UPDATE ${NORTH_CONNECTORS_TABLE} SET name = ?, description = ?, enabled = ?, settings = ?, ` +
          `caching_trigger_schedule = ?, caching_trigger_number_of_elements = ?, caching_trigger_number_of_files = ?, ` +
          `caching_throttling_run_min_delay = ?, caching_throttling_cache_max_size = ?, caching_throttling_max_number_of_elements = ?, ` +
          `caching_throttling_max_queued_contents = ?, caching_throttling_max_queued_content_size = ?, ` +
          `caching_error_retry_interval = ?, caching_error_retry_count = ?, caching_error_retention_duration = ?, caching_error_max_size = ?, ` +
          `caching_archive_enabled = ?, caching_archive_retention_duration = ?, caching_archive_max_size = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
          `WHERE id = ?;`;
        this.database
          .prepare(query)
          .run(
            north.name,
            north.description,
            +north.enabled,
            JSON.stringify(north.settings),
            north.caching.trigger.scanMode.id,
            north.caching.trigger.numberOfElements,
            north.caching.trigger.numberOfFiles,
            north.caching.throttling.runMinDelay,
            north.caching.throttling.maxSize,
            north.caching.throttling.maxNumberOfElements,
            north.caching.throttling.maxQueuedContents,
            north.caching.throttling.maxQueuedContentSize,
            north.caching.error.retryInterval,
            north.caching.error.retryCount,
            north.caching.error.retentionDuration,
            north.caching.error.maxSize,
            +north.caching.archive.enabled,
            north.caching.archive.retentionDuration,
            north.caching.archive.maxSize,
            north.updatedBy,
            north.id
          );
      }

      const keepIds = north.transformers.filter(t => t.id).map(t => t.id);
      const removedTransformerIds = (beforeConnector?.transformers ?? []).filter(t => !keepIds.includes(t.id)).map(t => t.id);
      for (const removedId of removedTransformerIds) {
        this.auditService.record(
          'north_transformer',
          removedId,
          'DELETE',
          withoutSecretOptions(beforeConnector!.transformers.find(t => t.id === removedId)!) as unknown as Record<string, unknown>,
          null,
          north.updatedBy
        );
      }

      if (keepIds.length === 0) {
        this.database
          .prepare(
            `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE}
             WHERE id IN (
               SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE north_id = ?
             );`
          )
          .run(north.id);
        // The list is empty, so we delete EVERYTHING for this north_id
        this.database.prepare(`DELETE FROM ${NORTH_TRANSFORMERS_TABLE} WHERE north_id = ?`).run(north.id);
      } else {
        this.database
          .prepare(
            `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE}
             WHERE id IN (
               SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE north_id = ?
             ) AND id NOT IN (${keepIds.map(() => '?').join(', ')});`
          )
          .run(north.id, ...keepIds);

        // The list has items, so we delete only those NOT in the list
        const placeholders = keepIds.map(() => '?').join(',');

        const sql = `DELETE FROM ${NORTH_TRANSFORMERS_TABLE} WHERE north_id = ? AND id NOT IN (${placeholders})`;
        // We spread (...keepIds) so they fill the placeholders after history.id
        this.database.prepare(sql).run(north.id, ...keepIds);
      }

      for (const transformerWithOptions of north.transformers) {
        if (transformerWithOptions.id.startsWith('temp_')) {
          transformerWithOptions.id = '';
        }
        this.addOrEditTransformer(north.id, transformerWithOptions, north.updatedBy);
      }

      const afterConnector = this.findNorthById(north.id);
      this.auditService.record(
        'north_connector',
        north.id,
        isNewConnector ? 'CREATE' : 'UPDATE',
        ...redactAuditSnapshots(beforeConnector, afterConnector, connector => this.redactConnector(connector)),
        north.updatedBy
      );
    });
    transaction();
  }

  /**
   * Selects the entry of the certificate store trusting the server of the connector in its settings (see
   * `toTrustedEntrySettings`): a user trusting the identity its server presented
   */
  trustCertificate(id: string, values: Record<string, string>, updatedBy: string, settingsKey?: string): void {
    const before = this.findNorthById(id);
    if (!before) {
      throw new NotFoundError(`North connector "${id}" not found`);
    }
    const { expression, parameters } = toTrustSettingsUpdate('settings', settingsKey, values);
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE ${NORTH_CONNECTORS_TABLE} SET settings = ${expression}, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`
        )
        .run(...parameters, updatedBy, id);

      this.auditService.record(
        'north_connector',
        id,
        'UPDATE',
        ...redactAuditSnapshots(before, this.findNorthById(id), connector => this.redactConnector(connector)),
        updatedBy
      );
    });
    transaction();
  }

  startNorth(id: string, updatedBy: string): void {
    this.updateEnabled(id, true, updatedBy);
  }

  stopNorth(id: string, updatedBy: string): void {
    this.updateEnabled(id, false, updatedBy);
  }

  private updateEnabled(id: string, enabled: boolean, updatedBy: string): void {
    const before = this.findNorthById(id);
    if (!before || before.enabled === enabled) {
      return;
    }
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE ${NORTH_CONNECTORS_TABLE} SET enabled = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`
        )
        .run(+enabled, updatedBy, id);

      this.auditService.record(
        'north_connector',
        id,
        'UPDATE',
        ...redactAuditSnapshots(before, this.findNorthById(id), connector => this.redactConnector(connector)),
        updatedBy
      );
    });
    transaction();
  }

  deleteNorth(id: string, deletedBy: string): void {
    const before = this.findNorthById(id);
    const transaction = this.database.transaction(() => {
      // 1. Delete items
      this.database
        .prepare(
          `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE}
         WHERE id IN (
           SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE north_id = ?
         );`
        )
        .run(id);

      // 2. Delete transformers
      this.database.prepare(`DELETE FROM ${NORTH_TRANSFORMERS_TABLE} WHERE north_id = ?;`).run(id);

      // 3. Delete the connector itself
      this.database.prepare(`DELETE FROM ${NORTH_CONNECTORS_TABLE} WHERE id = ?;`).run(id);

      // 4. Delete the security warnings the users ignore for it (see `IgnoredWarning`)
      this.database.prepare(`DELETE FROM ${USER_IGNORED_WARNINGS_TABLE} WHERE reference = ?;`).run(id);

      if (before) {
        for (const transformer of before.transformers) {
          this.auditService.record(
            'north_transformer',
            transformer.id,
            'DELETE',
            withoutSecretOptions(transformer) as unknown as Record<string, unknown>,
            null,
            deletedBy
          );
        }
        this.auditService.record('north_connector', id, 'DELETE', this.redactConnector(before), null, deletedBy);
      }
    });

    transaction();
  }

  /**
   * Returns a shallow copy of the north connector with its settings' secret fields redacted, using the
   * same manifest-driven filtering applied before exposing the connector to the frontend (see
   * toNorthConnectorDTO in north.service.ts), so real secrets never end up persisted in the audit trail.
   */
  private redactConnector(entity: NorthConnectorEntity<NorthSettings> | null): Record<string, unknown> | null {
    if (!entity) return null;
    const manifest = northManifestList.find(element => element.id === entity.type);
    const transformers = entity.transformers.map(withoutSecretOptions);
    if (!manifest) return { ...entity, transformers };
    return { ...entity, settings: encryptionService.filterSecrets(entity.settings, manifest.settings), transformers };
  }

  /**
   * Inserts or updates a north connector's link to a transformer. As with `saveNorth`, whether a
   * given `transformerWithOptions.id` is treated as "create" or "update" is decided by whether a row
   * for that id already exists, so config import can preserve the original link id.
   */
  addOrEditTransformer(northId: string, transformerWithOptions: NorthTransformerWithOptions, updatedBy: string): void {
    const before = transformerWithOptions.id
      ? (this.findTransformersForNorth(northId).find(t => t.id === transformerWithOptions.id) ?? null)
      : null;
    const wasNew = !before;
    if (wasNew) {
      if (!transformerWithOptions.id) {
        transformerWithOptions.id = generateRandomId(6);
      }
      const query = `INSERT INTO ${NORTH_TRANSFORMERS_TABLE} (id, north_id, transformer_id, options, source_type, source_api_data_source_id, source_south_south_id, source_south_group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`;
      this.database
        .prepare(query)
        .run(
          transformerWithOptions.id,
          northId,
          transformerWithOptions.transformer.id,
          JSON.stringify(transformerWithOptions.options),
          transformerWithOptions.source.type,
          transformerWithOptions.source.type === 'oibus-api' ? (transformerWithOptions.source.dataSourceId ?? null) : null,
          transformerWithOptions.source.type === 'south' ? transformerWithOptions.source.south.id : null,
          transformerWithOptions.source.type === 'south' && transformerWithOptions.source.group
            ? transformerWithOptions.source.group.id
            : null
        );
    } else {
      const query = `UPDATE ${NORTH_TRANSFORMERS_TABLE} SET transformer_id = ?, options = ?, source_api_data_source_id = ?, source_south_south_id = ?, source_south_group_id = ? WHERE id = ?;`;
      this.database
        .prepare(query)
        .run(
          transformerWithOptions.transformer.id,
          JSON.stringify(transformerWithOptions.options),
          transformerWithOptions.source.type === 'oibus-api' ? (transformerWithOptions.source.dataSourceId ?? null) : null,
          transformerWithOptions.source.type === 'south' ? transformerWithOptions.source.south.id : null,
          transformerWithOptions.source.type === 'south' && transformerWithOptions.source.group
            ? transformerWithOptions.source.group.id
            : null,
          transformerWithOptions.id
        );
    }
    this.database.prepare(`DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE} WHERE id = ?;`).run(transformerWithOptions.id);
    if (transformerWithOptions.source.type === 'south') {
      if (transformerWithOptions.source.group?.id) {
        this.database
          .prepare(`INSERT INTO ${NORTH_TRANSFORMERS_ITEMS_TABLE} (id, group_id) VALUES (?, ?);`)
          .run(transformerWithOptions.id, transformerWithOptions.source.group.id);
      } else {
        const items = transformerWithOptions.source.items.filter(item => item.id);
        for (const item of items) {
          this.database
            .prepare(`INSERT INTO ${NORTH_TRANSFORMERS_ITEMS_TABLE} (id, item_id) VALUES (?, ?);`)
            .run(transformerWithOptions.id, item.id);
        }
      }
      for (const item of (transformerWithOptions.source.excludedItems ?? []).filter(item => item.id)) {
        this.database
          .prepare(`INSERT INTO ${NORTH_TRANSFORMERS_ITEMS_TABLE} (id, item_id, excluded) VALUES (?, ?, 1);`)
          .run(transformerWithOptions.id, item.id);
      }
    }

    const after = this.findTransformersForNorth(northId).find(t => t.id === transformerWithOptions.id) ?? null;
    // Saving a north connector re-saves all its transformers: only record the ones that actually changed
    if (!wasNew && JSON.stringify(before) === JSON.stringify(after)) return;
    this.auditService.record(
      'north_transformer',
      transformerWithOptions.id,
      wasNew ? 'CREATE' : 'UPDATE',
      ...redactAuditSnapshots(before, after, element => withoutSecretOptions(element) as unknown as Record<string, unknown>),
      updatedBy
    );
  }

  removeTransformer(id: string, deletedBy: string): void {
    const northId = this.database.prepare(`SELECT north_id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE id = ?;`).get(id) as
      { north_id: string } | undefined;
    const before = northId ? (this.findTransformersForNorth(northId.north_id).find(t => t.id === id) ?? null) : null;
    const transaction = this.database.transaction(() => {
      this.database.prepare(`DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE} WHERE id = ?;`).run(id);
      this.database.prepare(`DELETE FROM ${NORTH_TRANSFORMERS_TABLE} WHERE id = ?;`).run(id);
      if (before) {
        this.auditService.record(
          'north_transformer',
          id,
          'DELETE',
          withoutSecretOptions(before) as unknown as Record<string, unknown>,
          null,
          deletedBy
        );
      }
    });
    transaction();
  }

  removeTransformersByTransformerId(transformerId: string, deletedBy: string): void {
    const affected = this.database
      .prepare(`SELECT id, north_id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE transformer_id = ?;`)
      .all(transformerId) as Array<{ id: string; north_id: string }>;
    const beforeById = new Map(
      affected.map(row => [row.id, this.findTransformersForNorth(row.north_id).find(t => t.id === row.id) ?? null])
    );
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE} WHERE id IN (SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE transformer_id = ?);`
        )
        .run(transformerId);
      this.database.prepare(`DELETE FROM ${NORTH_TRANSFORMERS_TABLE} WHERE transformer_id = ?;`).run(transformerId);
      for (const row of affected) {
        const before = beforeById.get(row.id);
        if (before) {
          this.auditService.record(
            'north_transformer',
            row.id,
            'DELETE',
            withoutSecretOptions(before) as unknown as Record<string, unknown>,
            null,
            deletedBy
          );
        }
      }
    });
    transaction();
  }

  private findTransformersForNorth(northId: string): Array<NorthTransformerWithOptions> {
    const query =
      `SELECT t.id, t.type, t.input_type, t.output_type, t.function_name, t.name, t.description, t.custom_manifest, ` +
      `t.custom_code, t.language, t.timeout, t.max_input_size, t.created_by, t.updated_by, t.created_at, t.updated_at, nt.options, nt.source_type, ` +
      `nt.source_api_data_source_id, nt.source_south_south_id, nt.source_south_group_id, nt.id as ntId ` +
      `FROM ${NORTH_TRANSFORMERS_TABLE} nt ` +
      `JOIN ${TRANSFORMERS_TABLE} t ON nt.transformer_id = t.id ` +
      `WHERE nt.north_id = ?;`;
    const result = this.database.prepare(query).all(northId) as Array<Record<string, string>>;
    return result.map(element => ({
      id: element.ntId,
      transformer: toTransformer(element),
      options: JSON.parse(element.options),
      source: this.transformerSourceFromCommand(element)
    }));
  }

  private transformerSourceFromCommand(sourceCommand: Record<string, string>): TransformerSource {
    switch (sourceCommand.source_type) {
      case 'oibus-api':
        return {
          type: 'oibus-api',
          dataSourceId: sourceCommand.source_api_data_source_id ?? undefined
        };
      case 'south':
        return {
          type: 'south',
          south: this.findSouth(sourceCommand.source_south_south_id),
          group: sourceCommand.source_south_group_id ? this.findGroup(sourceCommand.source_south_group_id) : undefined,
          items: !sourceCommand.source_south_group_id ? this.findSouthItemsByNorthTransformer(sourceCommand.ntId, false) : [],
          excludedItems: this.findSouthItemsByNorthTransformer(sourceCommand.ntId, true)
        };
      default:
        return {
          type: 'oianalytics-setpoint'
        };
    }
  }

  private findGroup(groupId: string): SouthItemGroupEntity {
    const query =
      `SELECT g.id, g.created_at, g.updated_at, g.created_by, g.updated_by, g.name, g.south_id, ` +
      `g.scan_mode_id, g.start_time_offset, g.end_time_offset, g.max_read_interval, g.read_delay, g.recovery_strategy, g.empty_interval_strategy, g.caching_strategy, ` +
      `g.threshold_type, g.threshold, g.range_low, g.range_high, g.max_caching_interval, ` +
      `${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${SOUTH_ITEM_GROUPS_TABLE} g JOIN ${SCAN_MODE_TABLE} s ON g.scan_mode_id = s.id WHERE g.id = ?;`;
    const result = this.database.prepare<[string], Record<string, string | number>>(query).get(groupId)!;
    return toSouthItemGroup(result, this.findAllItemsForGroup(result.id as string));
  }

  findAllItemsForGroup(groupId: string): Array<Record<string, string>> {
    const query = `SELECT si.id, si.name, si.enabled, si.created_by, si.updated_by, si.created_at, si.updated_at FROM ${GROUP_ITEMS_TABLE} gi JOIN ${SOUTH_ITEMS_TABLE} si ON si.id = gi.item_id  WHERE gi.group_id = ?;`;
    return this.database.prepare<[string], Record<string, string>>(query).all(groupId);
  }

  private findScanModeForNorth(scanModeId: string): ScanMode {
    const query = `SELECT ${scanModeColumns()} FROM ${SCAN_MODE_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(scanModeId) as Record<string, string>;
    return toScanMode(result);
  }

  private findSouth(southId: string): SouthConnectorEntityLight {
    const query = `SELECT id, name, type, description, enabled, created_by, updated_by, created_at, updated_at FROM ${SOUTH_CONNECTORS_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(southId) as Record<string, string>;
    return {
      id: result.id,
      name: result.name,
      type: result.type as OIBusSouthType,
      description: result.description,
      enabled: Boolean(result.enabled),
      createdBy: result.created_by,
      updatedBy: result.updated_by,
      createdAt: result.created_at,
      updatedAt: result.updated_at
    };
  }

  /** The items a North transformer applies to, or the ones it leaves out when `excluded` */
  private findSouthItemsByNorthTransformer(northTransformerId: string, excluded: boolean): Array<SouthConnectorItemEntityLight> {
    const query = `SELECT nt.id, nt.item_id, si.name, si.enabled, si.created_by, si.updated_by, si.created_at, si.updated_at FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE} nt JOIN ${SOUTH_ITEMS_TABLE} si ON nt.item_id = si.id WHERE nt.id = ? AND nt.excluded = ?;`;
    const results = this.database.prepare(query).all(northTransformerId, excluded ? 1 : 0) as Array<Record<string, string>>;
    return results.map(result => ({
      id: result.item_id as string,
      name: result.name as string,
      enabled: Boolean(result.enabled),
      createdBy: result.created_by,
      updatedBy: result.updated_by,
      createdAt: result.created_at,
      updatedAt: result.updated_at
    }));
  }

  private toNorthConnectorLight(result: Record<string, string>): NorthConnectorEntityLight {
    return {
      id: result.id,
      name: result.name,
      type: result.type as OIBusNorthType,
      description: result.description,
      enabled: Boolean(result.enabled),
      createdBy: result.created_by,
      updatedBy: result.updated_by,
      createdAt: result.created_at,
      updatedAt: result.updated_at
    };
  }

  private toNorthConnector(result: Record<string, string | number>): NorthConnectorEntity<NorthSettings> {
    return {
      id: result.id as string,
      name: result.name as string,
      type: result.type as OIBusNorthType,
      description: result.description as string,
      enabled: Boolean(result.enabled),
      settings: JSON.parse(result.settings as string) as NorthSettings,
      caching: {
        trigger: {
          scanMode: this.findScanModeForNorth(result.caching_trigger_schedule as string),
          numberOfElements: result.caching_trigger_number_of_elements as number,
          numberOfFiles: result.caching_trigger_number_of_files as number
        },
        throttling: {
          runMinDelay: result.caching_throttling_run_min_delay as number,
          maxSize: result.caching_throttling_cache_max_size as number,
          maxNumberOfElements: result.caching_throttling_max_number_of_elements as number,
          maxQueuedContents: result.caching_throttling_max_queued_contents as number,
          maxQueuedContentSize: result.caching_throttling_max_queued_content_size as number
        },
        error: {
          retryInterval: result.caching_error_retry_interval as number,
          retryCount: result.caching_error_retry_count as number,
          retentionDuration: result.caching_error_retention_duration as number,
          maxSize: result.caching_error_max_size as number
        },
        archive: {
          enabled: Boolean(result.caching_archive_enabled),
          retentionDuration: result.caching_archive_retention_duration as number,
          maxSize: result.caching_archive_max_size as number
        }
      },
      transformers: this.findTransformersForNorth(result.id as string),
      createdBy: result.created_by as string,
      updatedBy: result.updated_by as string,
      createdAt: result.created_at as string,
      updatedAt: result.updated_at as string
    };
  }
}

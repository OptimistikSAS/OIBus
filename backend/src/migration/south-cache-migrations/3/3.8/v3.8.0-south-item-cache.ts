import path from 'node:path';

import Database from 'better-sqlite3';
import type { Knex } from 'knex';

const SOUTH_CACHE_TABLE = 'cache_history';
const MIGRATION_HINTS_TABLE = '_migration_v380_file_connector_hints';

export async function up(knex: Knex): Promise<void> {
  // 1. Discover connector IDs from existing cache_history entries
  const connectorIds = new Set<string>();
  if (await knex.schema.hasTable(SOUTH_CACHE_TABLE)) {
    const cacheEntries = await knex(SOUTH_CACHE_TABLE).distinct('south_id');
    for (const entry of cacheEntries) {
      connectorIds.add(entry.south_id);
    }
  }

  // 2. Read old per-connector file tables BEFORE dropping them — they hold the preserved file lists
  const oldFileTables: Array<{ name: string }> = await knex.raw(
    `SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'folder_scanner_%' OR name LIKE 'south_ftp_%' OR name LIKE 'south_sftp_%')`
  );

  const preservedFilesByConnector = new Map<string, Array<{ filename: string; modifiedTime: number }>>();
  for (const table of oldFileTables) {
    const connectorId = table.name.replace(/^(folder_scanner_|south_ftp_|south_sftp_)/, '');
    connectorIds.add(connectorId);

    const rows: Array<{ filename: string; mtime_ms: number }> = await knex.raw(`SELECT filename, mtime_ms FROM "${table.name}"`);
    preservedFilesByConnector.set(
      connectorId,
      rows.map(r => ({ filename: r.filename, modifiedTime: r.mtime_ms }))
    );
  }

  // 3. Create per-connector item cache tables and migrate tracked_instant from cache_history.
  //
  // IMPORTANT: item_id must be the PRIMARY KEY, matching SouthCacheRepository.createItemValueTable
  // (the runtime schema). The repository upserts with `INSERT OR REPLACE ... WHERE item_id = ?`, which
  // only replaces an existing row when a UNIQUE/PRIMARY KEY constraint is hit. A composite
  // `UNIQUE(item_id, group_id)` does NOT work for non-grouped connectors because group_id is NULL and
  // SQLite treats NULLs as distinct in a unique constraint — so every save would append a new row
  // instead of replacing, and the connector would keep reading a stale tracked_instant (i.e. its
  // history window would never advance). Keying on item_id alone matches the repository exactly.
  for (const connectorId of connectorIds) {
    const tableName = `south_item_cache_${connectorId}`;
    await knex.schema.createTable(tableName, table => {
      table.string('item_id').primary();
      table.string('group_id');
      table.datetime('query_time');
      table.text('value');
      table.datetime('tracked_instant');
    });

    if (await knex.schema.hasTable(SOUTH_CACHE_TABLE)) {
      const entries = await knex(SOUTH_CACHE_TABLE).where('south_id', connectorId).select('item_id', 'scan_mode_id', 'max_instant');

      // Collapse to one row per item_id (item_id is now the PK). If several cache_history rows map to
      // the same item_id, keep the latest tracked_instant.
      const byItemId = new Map<string, { item_id: string; query_time: null; value: null; tracked_instant: string | null }>();
      for (const entry of entries) {
        const itemId = entry.item_id === 'all' ? entry.scan_mode_id : entry.item_id;
        const existing = byItemId.get(itemId);
        if (!existing || (entry.max_instant && (!existing.tracked_instant || entry.max_instant > existing.tracked_instant))) {
          byItemId.set(itemId, { item_id: itemId, query_time: null, value: null, tracked_instant: entry.max_instant });
        }
      }
      const rowsToInsert = [...byItemId.values()];
      if (rowsToInsert.length > 0) {
        await knex.batchInsert(tableName, rowsToInsert, 100);
      }
    }
  }

  // 4. Drop old tables now that their data has been collected
  for (const table of oldFileTables) {
    await knex.schema.dropTableIfExists(table.name);
  }
  await knex.schema.dropTableIfExists(SOUTH_CACHE_TABLE);

  // 5. Populate filesPreserved for file-connector items using the hints table written by the entity migration.
  //    Using better-sqlite3 directly with fileMustExist:true so that oibus.db is never created as a side effect
  //    (e.g. in tests). By the time this cache migration runs, the entity migration has already committed and
  //    closed its connection, so there is no concurrency risk.
  const entityDbPath = path.resolve('oibus.db');
  let entityDb: Database.Database | null = null;
  try {
    entityDb = new Database(entityDbPath, { fileMustExist: true });

    const hintsExist = entityDb.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(MIGRATION_HINTS_TABLE);
    if (!hintsExist) return;

    const hints = entityDb.prepare(`SELECT connector_id, item_id, preserve_files, regex FROM "${MIGRATION_HINTS_TABLE}"`).all() as Array<{
      connector_id: string;
      item_id: string;
      preserve_files: number;
      regex: string;
    }>;

    // Drop the hints table — it has served its purpose
    entityDb.prepare(`DROP TABLE "${MIGRATION_HINTS_TABLE}"`).run();

    for (const hint of hints) {
      if (!hint.preserve_files) continue;

      const connectorFiles = preservedFilesByConnector.get(hint.connector_id);
      if (!connectorFiles || connectorFiles.length === 0) continue;

      // Filter the connector-level file list down to files matching this item's regex
      const filesPreserved = connectorFiles.filter(f => f.filename.match(hint.regex));
      if (filesPreserved.length === 0) continue;

      const tableName = `south_item_cache_${hint.connector_id}`;
      if (!(await knex.schema.hasTable(tableName))) continue;

      const existing = await knex(tableName).where('item_id', hint.item_id).whereNull('group_id').first();
      if (existing) {
        await knex(tableName)
          .where('item_id', hint.item_id)
          .whereNull('group_id')
          .update({ value: JSON.stringify(filesPreserved) });
      } else {
        await knex(tableName).insert({
          item_id: hint.item_id,
          group_id: null,
          query_time: null,
          value: JSON.stringify(filesPreserved),
          tracked_instant: null
        });
      }
    }
  } catch {
    // oibus.db not accessible or hints table absent — file connectors will rebuild their cache on first scan
  } finally {
    entityDb?.close();
  }
}

export async function down(_knex: Knex): Promise<void> {
  return;
}

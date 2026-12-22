import { setImmediate } from 'node:timers/promises';

import type { Database } from 'better-sqlite3';
import { DateTime } from 'luxon';

import type { Page } from '../../../shared/model/common/types';
import type { Group, Item, LogLevel, LogSearchParam, Scope, ScopeType } from '../../../shared/model/domain/logs.model';

import type { OIBusLog, PinoLog } from '../../model/logs.model';

export const LOG_TABLE = 'logs';
const PAGE_SIZE = 50;
// Logs deleted by statement when removing those of a connector: its logs may be a large part of the database
const DELETE_CHUNK_SIZE = 10_000;
const MAX_SUGGESTIONS = 500;

const LEVEL_FORMAT: Record<string, LogLevel> = {
  '10': 'trace',
  '20': 'debug',
  '30': 'info',
  '40': 'warn',
  '50': 'error'
};

/**
 * Repository used for logs
 */
export default class LogRepository {
  private readonly database: Database;

  /**
   * The database is initialized by the SqliteTransport Pino Logger.
   * @param database
   */
  constructor(database: Database) {
    this.database = database;
  }

  search(searchParams: LogSearchParam): Page<OIBusLog> {
    const queryParams = [];
    let whereClause = `WHERE timestamp BETWEEN ? AND ?`;
    queryParams.push(DateTime.fromISO(searchParams.start!).toUTC().toISO(), DateTime.fromISO(searchParams.end!).toUTC().toISO());
    if (searchParams.levels.length > 0) {
      whereClause += ` AND level IN (${searchParams.levels.map(() => '?')})`;
      queryParams.push(...searchParams.levels);
    }
    if (searchParams.scopeIds.length > 0) {
      whereClause += ` AND scope_id IN (${searchParams.scopeIds.map(() => '?')})`;
      queryParams.push(...searchParams.scopeIds);
    }
    if (searchParams.scopeTypes.length > 0) {
      whereClause += ` AND scope_type IN (${searchParams.scopeTypes.map(() => '?')})`;
      queryParams.push(...searchParams.scopeTypes);
    }
    // A given log row is tagged with either an item or a group, never both, so requiring both
    // an item filter and a group filter to match on the same row would exclude everything. Combine
    // them with OR instead: match logs for the selected items, or for the selected groups.
    if (searchParams.itemIds.length > 0 && searchParams.groupIds.length > 0) {
      whereClause += ` AND (item_id IN (${searchParams.itemIds.map(() => '?')}) OR group_id IN (${searchParams.groupIds.map(() => '?')}))`;
      queryParams.push(...searchParams.itemIds, ...searchParams.groupIds);
    } else if (searchParams.itemIds.length > 0) {
      whereClause += ` AND item_id IN (${searchParams.itemIds.map(() => '?')})`;
      queryParams.push(...searchParams.itemIds);
    } else if (searchParams.groupIds.length > 0) {
      whereClause += ` AND group_id IN (${searchParams.groupIds.map(() => '?')})`;
      queryParams.push(...searchParams.groupIds);
    }
    if (searchParams.messageContent) {
      whereClause += ` AND message LIKE '%' || ? || '%'`;
      queryParams.push(searchParams.messageContent);
    }

    const query =
      `SELECT timestamp, level, scope_id, scope_type, scope_name, item_id, item_name, group_id, group_name, message FROM ${LOG_TABLE} ${whereClause}` +
      ` ORDER BY timestamp DESC LIMIT ${PAGE_SIZE}` +
      ` OFFSET ?;`;
    const results = this.database
      .prepare(query)
      .all(...queryParams, PAGE_SIZE * searchParams.page)
      .map(result => this.toLog(result as Record<string, string>));
    // A page which is not full is the last one, so the total is known without counting: this avoids a second scan of the
    // table when few logs match. An empty page after the first one says nothing about the total.
    const isLastPage = results.length < PAGE_SIZE && (results.length > 0 || searchParams.page === 0);
    const totalElements = isLastPage
      ? PAGE_SIZE * searchParams.page + results.length
      : (this.database.prepare(`SELECT COUNT(*) as count FROM ${LOG_TABLE} ${whereClause}`).get(...queryParams) as { count: number }).count;
    const totalPages = Math.ceil(totalElements / PAGE_SIZE);

    return {
      content: results,
      size: PAGE_SIZE,
      number: searchParams.page,
      totalElements,
      totalPages
    };
  }

  suggestScopes(name: string): Array<Scope> {
    const query =
      `${this.selectDistinctFromIndex(['scope_id', 'scope_type'], 'scope_id AS scopeId, scope_name AS scopeName')}` +
      ` WHERE scope_name LIKE '%' || ? || '%' OR (scope_type = 'internal' AND scope_id LIKE '%' || ? || '%')` +
      ` ${this.limitSuggestions('COALESCE(scope_name, scope_id)')};`;
    return this.database.prepare(query).all(name, name) as Array<Scope>;
  }

  getScopeById(id: string): Scope | null {
    const query = `SELECT scope_id, scope_name FROM ${LOG_TABLE} WHERE scope_id = ?;`;
    const result = this.database.prepare(query).get(id);
    if (!result) return null;
    return { scopeId: (result as Record<string, string>).scope_id, scopeName: (result as Record<string, string>).scope_name };
  }

  // scopeId narrows suggestions to a single connector/history query (e.g. when the search is embedded
  // on that connector's own page), instead of suggesting items from every connector.
  suggestItems(name: string, scopeId?: string): Array<Item> {
    const params: Array<string> = [name];
    let query =
      `${this.selectDistinctFromIndex(['item_id'], 'item_id AS itemId, item_name AS itemName, scope_id AS scopeId, scope_name AS scopeName')}` +
      ` WHERE item_name LIKE '%' || ? || '%'`;
    if (scopeId) {
      query += ` AND scope_id = ?`;
      params.push(scopeId);
    }
    return this.database.prepare(`${query} ${this.limitSuggestions('item_name')};`).all(...params) as Array<Item>;
  }

  getItemById(id: string): Item | null {
    const query = `SELECT item_id, item_name, scope_id, scope_name FROM ${LOG_TABLE} WHERE item_id = ? LIMIT 1;`;
    const result = this.database.prepare(query).get(id) as Record<string, string> | undefined;
    if (!result) return null;
    return { itemId: result.item_id, itemName: result.item_name, scopeId: result.scope_id, scopeName: result.scope_name };
  }

  // scopeId narrows suggestions to a single connector (e.g. when the search is embedded on that
  // connector's own page), instead of suggesting groups from every connector.
  suggestGroups(name: string, scopeId?: string): Array<Group> {
    const params: Array<string> = [name];
    let query =
      `${this.selectDistinctFromIndex(['group_id'], 'group_id AS groupId, group_name AS groupName, scope_id AS scopeId, scope_name AS scopeName')}` +
      ` WHERE group_name LIKE '%' || ? || '%'`;
    if (scopeId) {
      query += ` AND scope_id = ?`;
      params.push(scopeId);
    }
    return this.database.prepare(`${query} ${this.limitSuggestions('group_name')};`).all(...params) as Array<Group>;
  }

  getGroupById(id: string): Group | null {
    const query = `SELECT group_id, group_name, scope_id, scope_name FROM ${LOG_TABLE} WHERE group_id = ? LIMIT 1;`;
    const result = this.database.prepare(query).get(id) as Record<string, string> | undefined;
    if (!result) return null;
    return { groupId: result.group_id, groupName: result.group_name, scopeId: result.scope_id, scopeName: result.scope_name };
  }

  saveAll = (logsToStore: Array<PinoLog>): void => {
    if (logsToStore.length === 0) return;

    const stmt = this.database.prepare(
      `INSERT INTO ${LOG_TABLE} (timestamp, level, scope_type, scope_id, scope_name, item_id, item_name, group_id, group_name, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertMany = this.database.transaction((logs: Array<PinoLog>) => {
      for (const log of logs) {
        stmt.run(
          log.time,
          LEVEL_FORMAT[log.level],
          log.scopeType,
          log.scopeId,
          log.scopeName,
          log.itemId ?? null,
          log.itemName ?? null,
          log.groupId ?? null,
          log.groupName ?? null,
          log.msg
        );
      }
    });

    insertMany(logsToStore);
  };

  count = (): number => {
    const query = `SELECT COUNT(*) AS count FROM ${LOG_TABLE}`;
    return (this.database.prepare(query).get() as { count: number }).count;
  };

  /**
   * Delete the OLDEST `numberOfLogsToDelete` rows.
   *
   * Returns the number of rows actually deleted (may be < requested if the
   * table has fewer rows), so the caller can update its own counters without
   * issuing a follow-up `SELECT COUNT(*)`.
   */
  delete = (numberOfLogsToDelete: number): number => {
    const query = `DELETE FROM ${LOG_TABLE} WHERE ROWID IN (SELECT ROWID FROM ${LOG_TABLE} ORDER BY ROWID ASC LIMIT ?);`;
    const result = this.database.prepare(query).run(numberOfLogsToDelete);
    return result.changes;
  };

  /**
   * Deletes at most `limit` logs of the given levels logged before a date (an ISO instant), the oldest first. Returns the
   * number of logs deleted: fewer than `limit` when none is left to delete.
   */
  deleteOlderThan = (levels: Array<LogLevel>, before: string, limit: number): number => {
    const query =
      `DELETE FROM ${LOG_TABLE} WHERE rowid IN (SELECT rowid FROM ${LOG_TABLE} ` +
      `WHERE timestamp < ? AND level IN (${levels.map(() => '?')}) ORDER BY timestamp LIMIT ?);`;
    return this.database.prepare(query).run(before, ...levels, limit).changes;
  };

  /**
   * Deletes the logs of a connector or history query, by chunks: called from the main thread, a single statement deleting
   * hundreds of thousands of logs would block OIBus for seconds.
   */
  deleteLogsByScopeId = async (scopeType: ScopeType, scopeId: string): Promise<void> => {
    const statement = this.database.prepare(
      `DELETE FROM ${LOG_TABLE} WHERE rowid IN (SELECT rowid FROM ${LOG_TABLE} WHERE scope_type = ? AND scope_id = ? LIMIT ?);`
    );
    while (statement.run(scopeType, scopeId, DELETE_CHUNK_SIZE).changes === DELETE_CHUNK_SIZE) {
      await setImmediate();
    }
  };

  // Note: no vacuum methods here. The v3.8.0 migration enables
  // `auto_vacuum = FULL` on the logs DB, so SQLite reclaims free pages itself
  // on any transaction that frees them. The previous full-VACUUM-on-startup
  // and periodic-VACUUM-after-deletion paths are both gone.

  /**
   * Start of a `SELECT DISTINCT` over the names attached to each id of an indexed column, without reading the whole table
   * (better-sqlite3 is synchronous: on millions of logs, a full scan blocks the process for seconds).
   *
   * It jumps from one id to the next through the index, and reads only the oldest and the latest log of each id: a renamed
   * connector or item is found by its first and by its current name. The cost depends on the number of ids, not of logs.
   *
   * `indexColumns` are all the columns of an index: the id, then an optional type. The logs of an id are only sorted by age
   * within a type, so the oldest and the latest ones are read for each type (a history query logs under several of them).
   */
  private selectDistinctFromIndex(indexColumns: [string] | [string, string], columns: string): string {
    const [idColumn, typeColumn] = indexColumns;
    const nextId = `SELECT MIN(${idColumn}) FROM ${LOG_TABLE} WHERE ${idColumn}`;
    let cte =
      `WITH RECURSIVE ids(id) AS (` + `${nextId} IS NOT NULL UNION ALL SELECT (${nextId} > ids.id) FROM ids WHERE ids.id IS NOT NULL` + `)`;
    let keys = 'ids';
    let condition = `${idColumn} = ids.id`;
    if (typeColumn) {
      const nextType = (key: string) => `SELECT MIN(${typeColumn}) FROM ${LOG_TABLE} WHERE ${idColumn} = ${key}.id`;
      cte +=
        `, types(id, type) AS (` +
        `SELECT ids.id, (${nextType('ids')}) FROM ids WHERE ids.id IS NOT NULL` +
        ` UNION ALL` +
        ` SELECT types.id, (${nextType('types')} AND ${typeColumn} > types.type) FROM types WHERE types.type IS NOT NULL` +
        `)`;
      keys = 'types';
      condition = `${idColumn} = types.id AND ${typeColumn} = types.type`;
    }
    const edgeRow = (direction: 'ASC' | 'DESC') =>
      `(SELECT ROWID FROM ${LOG_TABLE} WHERE ${condition} ORDER BY ROWID ${direction} LIMIT 1)`;
    return (
      `${cte} SELECT DISTINCT ${columns}` +
      ` FROM ${keys} CROSS JOIN ${LOG_TABLE} ON ${LOG_TABLE}.ROWID IN (${edgeRow('ASC')}, ${edgeRow('DESC')})`
    );
  }

  /**
   * The shortest names come first: a name typed in full is always suggested, even when many longer names contain it.
   */
  private limitSuggestions(nameColumn: string): string {
    return `ORDER BY LENGTH(${nameColumn}), ${nameColumn} LIMIT ${MAX_SUGGESTIONS}`;
  }

  private toLog(result: Record<string, string>): OIBusLog {
    return {
      timestamp: result.timestamp,
      level: result.level as LogLevel,
      scopeType: result.scope_type as ScopeType,
      scopeId: result.scope_id || null,
      scopeName: result.scope_name || null,
      itemId: result.item_id || null,
      itemName: result.item_name || null,
      groupId: result.group_id || null,
      groupName: result.group_name || null,
      message: result.message
    };
  }
}

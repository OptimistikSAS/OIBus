import type { Database } from 'better-sqlite3';

import type { Instant, Page } from '../../../shared/model/common/types';
import type {
  OIAnalyticsMessageSearchParam,
  OIAnalyticsMessageStatus,
  OIAnalyticsMessageType
} from '../../../shared/model/oia/oianalytics-message.model';

import type { OIAnalyticsMessage, OIAnalyticsMessageSyncMetadata } from '../../model/oianalytics-message.model';
import { generateRandomId } from '../../service/utils';

const OIANALYTICS_MESSAGE_TABLE = 'oianalytics_messages';
const WORKFLOW_RUNS_TABLE = 'workflow_runs';
const PAGE_SIZE = 50;

/**
 * Repository used for managing actions that need to be managed for OIAnalytics communication
 */
export default class OIAnalyticsMessageRepository {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  search(searchParams: OIAnalyticsMessageSearchParam, page: number): Page<OIAnalyticsMessage> {
    const queryParams = [];
    let whereClause = 'WHERE id IS NOT NULL';
    if (searchParams.types.length > 0) {
      whereClause += ` AND type IN (${searchParams.types.map(() => '?')})`;
      queryParams.push(...searchParams.types);
    }
    if (searchParams.status.length > 0) {
      whereClause += ` AND status IN (${searchParams.status.map(() => '?')})`;
      queryParams.push(...searchParams.status);
    }
    if (searchParams.start) {
      whereClause += ` AND created_at >= ?`;
      queryParams.push(searchParams.start);
    }
    if (searchParams.end) {
      whereClause += ` AND created_at <= ?`;
      queryParams.push(searchParams.end);
    }

    const query = `SELECT * FROM ${OIANALYTICS_MESSAGE_TABLE} ${whereClause} ORDER BY created_at DESC, id ASC LIMIT ${PAGE_SIZE} OFFSET ?;`;
    const results: Array<OIAnalyticsMessage> = this.database
      .prepare(query)
      .all(...queryParams, PAGE_SIZE * page)
      .map(result => this.toMessage(result as Record<string, string>));
    const totalElements = (
      this.database.prepare(`SELECT COUNT(*) as count FROM ${OIANALYTICS_MESSAGE_TABLE} ${whereClause};`).get(...queryParams) as {
        count: number;
      }
    ).count;
    const totalPages = Math.ceil(totalElements / PAGE_SIZE);

    return {
      content: results,
      size: PAGE_SIZE,
      number: page,
      totalElements,
      totalPages
    };
  }

  list(searchParams: OIAnalyticsMessageSearchParam): Array<OIAnalyticsMessage> {
    const queryParams = [];
    let whereClause = 'WHERE id IS NOT NULL';
    if (searchParams.types.length > 0) {
      whereClause += ` AND type IN (${searchParams.types.map(() => '?')})`;
      queryParams.push(...searchParams.types);
    }
    if (searchParams.status.length > 0) {
      whereClause += ` AND status IN (${searchParams.status.map(() => '?')})`;
      queryParams.push(...searchParams.status);
    }
    if (searchParams.start) {
      whereClause += ` AND created_at >= ?`;
      queryParams.push(searchParams.start);
    }
    if (searchParams.end) {
      whereClause += ` AND created_at <= ?`;
      queryParams.push(searchParams.end);
    }

    const query = `SELECT * FROM ${OIANALYTICS_MESSAGE_TABLE} ${whereClause} ORDER BY created_at DESC, id ASC;`;
    return this.database
      .prepare(query)
      .all(...queryParams)
      .map(result => this.toMessage(result as Record<string, string>));
  }

  /** The number of messages still to send */
  countPending(): number {
    const query = `SELECT COUNT(*) AS count FROM ${OIANALYTICS_MESSAGE_TABLE} WHERE status = 'PENDING';`;
    return (this.database.prepare(query).get() as { count: number }).count;
  }

  /** The messages still to send, oldest first: the order they are sent in. */
  listPending(): Array<OIAnalyticsMessage> {
    const query = `SELECT * FROM ${OIANALYTICS_MESSAGE_TABLE} WHERE status = 'PENDING' ORDER BY created_at ASC, ROWID ASC;`;
    return this.database
      .prepare(query)
      .all()
      .map(result => this.toMessage(result as Record<string, string>));
  }

  /** The ids of the sync-metadata messages still to send that carry a run of the given workflow. */
  findPendingSyncMetadataIds(workflowId: string): Array<string> {
    const query = `SELECT m.id FROM ${OIANALYTICS_MESSAGE_TABLE} m
                   JOIN ${WORKFLOW_RUNS_TABLE} r ON r.id = m.workflow_run_id
                   WHERE m.type = 'sync-metadata' AND m.status = 'PENDING' AND r.workflow_id = ?
                   ORDER BY m.created_at ASC, m.ROWID ASC;`;
    return (this.database.prepare(query).all(workflowId) as Array<{ id: string }>).map(result => result.id);
  }

  findById(id: string): OIAnalyticsMessage | null {
    const query = `SELECT *
                   FROM ${OIANALYTICS_MESSAGE_TABLE}
                   WHERE id = ?;`;
    const result = this.database.prepare(query).get(id);
    return result ? this.toMessage(result as Record<string, string>) : null;
  }

  create(
    message: Pick<OIAnalyticsMessage, 'type'> & Partial<Pick<OIAnalyticsMessageSyncMetadata, 'workflowRunId' | 'payload'>>
  ): OIAnalyticsMessage {
    const id = generateRandomId();
    const insertQuery = `INSERT INTO ${OIANALYTICS_MESSAGE_TABLE}
                         (id, type, status, created_by, updated_by, created_at, updated_at, workflow_run_id, payload)
                         VALUES (?, ?, 'PENDING', 'system', 'system', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), ?, ?);`;
    const result = this.database.prepare(insertQuery).run(id, message.type, message.workflowRunId ?? null, message.payload ?? null);
    const query = `SELECT * FROM ${OIANALYTICS_MESSAGE_TABLE} WHERE ROWID = ?;`;
    return this.toMessage(this.database.prepare(query).get(result.lastInsertRowid) as Record<string, string>);
  }

  markAsCompleted(id: string, completedDate: Instant): void {
    const query = `UPDATE ${OIANALYTICS_MESSAGE_TABLE}
                   SET status = 'COMPLETED', completed_date = ?,
                       updated_by = 'system', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                   WHERE id = ?;`;
    this.database.prepare(query).run(completedDate, id);
  }

  markAsErrored(id: string, completedDate: Instant, result: string): void {
    const query = `UPDATE ${OIANALYTICS_MESSAGE_TABLE}
                   SET status = 'ERRORED', completed_date = ?, error = ?,
                       updated_by = 'system', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                   WHERE id = ?;`;
    this.database.prepare(query).run(completedDate, result, id);
  }

  delete(id: string): void {
    const query = `DELETE
                   FROM ${OIANALYTICS_MESSAGE_TABLE}
                   WHERE id = ?;`;
    this.database.prepare(query).run(id);
  }

  private toMessage(message: Record<string, string>): OIAnalyticsMessage {
    switch (message.type as OIAnalyticsMessageType) {
      case 'full-config':
        return {
          id: message.id,
          createdBy: message.created_by,
          updatedBy: message.updated_by,
          createdAt: message.created_at,
          updatedAt: message.updated_at,
          type: 'full-config',
          status: message.status as OIAnalyticsMessageStatus,
          error: message.error,
          completedDate: message.completed_date
        };
      case 'history-queries':
        return {
          id: message.id,
          createdBy: message.created_by,
          updatedBy: message.updated_by,
          createdAt: message.created_at,
          updatedAt: message.updated_at,
          type: 'history-queries',
          status: message.status as OIAnalyticsMessageStatus,
          error: message.error,
          completedDate: message.completed_date
        };
      case 'sync-metadata':
        return {
          id: message.id,
          createdBy: message.created_by,
          updatedBy: message.updated_by,
          createdAt: message.created_at,
          updatedAt: message.updated_at,
          type: 'sync-metadata',
          status: message.status as OIAnalyticsMessageStatus,
          error: message.error,
          completedDate: message.completed_date,
          workflowRunId: message.workflow_run_id,
          payload: message.payload
        };
    }
  }
}

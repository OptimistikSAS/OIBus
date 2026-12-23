import type { Database } from 'better-sqlite3';

import type { Page } from '../../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../../shared/model/connector/form.model';
import type { InputType, OutputType } from '../../../shared/model/connector/transformer-manifest.model';
import { DEFAULT_CUSTOM_TRANSFORMER_MAX_INPUT_SIZE } from '../../../shared/model/domain/engine.model';
import type { TransformerLanguage, TransformerSearchParam, TransformerUsage } from '../../../shared/model/domain/transformer.model';

import type { CustomTransformer, StandardTransformer, Transformer } from '../../model/transformer.model';
import { NotFoundError } from '../../model/types';
import type AuditService from '../../service/audit.service';
import { generateRandomId } from '../../service/utils';
import FileToFileTransformer from '../../transformers/file/file-to-file/file-to-file-transformer';
import FileToInfluxDBTransformer from '../../transformers/file/file-to-influxdb/file-to-influxdb-transformer';
import FileToModbusTransformer from '../../transformers/file/file-to-modbus/file-to-modbus-transformer';
import FileToMQTTTransformer from '../../transformers/file/file-to-mqtt/file-to-mqtt-transformer';
import FileToOIAnalyticsTransformer from '../../transformers/file/file-to-oianalytics/file-to-oianalytics-transformer';
import FileToOPCUATransformer from '../../transformers/file/file-to-opcua/file-to-opcua-transformer';
import FileToRecordListTransformer from '../../transformers/file/file-to-record-list/file-to-record-list-transformer';
import FileToSQLTransformer from '../../transformers/file/file-to-sql/file-to-sql-transformer';
import RecordListToFileTransformer from '../../transformers/record-list/record-list-to-file/record-list-to-file-transformer';
import RecordListToInfluxDBTransformer from '../../transformers/record-list/record-list-to-influxdb/record-list-to-influxdb-transformer';
import RecordListToModbusTransformer from '../../transformers/record-list/record-list-to-modbus/record-list-to-modbus-transformer';
import RecordListToMQTTTransformer from '../../transformers/record-list/record-list-to-mqtt/record-list-to-mqtt-transformer';
import RecordListToOIAnalyticsTransformer from '../../transformers/record-list/record-list-to-oianalytics/record-list-to-oianalytics-transformer';
import RecordListToOPCUATransformer from '../../transformers/record-list/record-list-to-opcua/record-list-to-opcua-transformer';
import RecordListToSQLTransformer from '../../transformers/record-list/record-list-to-sql/record-list-to-sql-transformer';

const TRANSFORMERS_TABLE = 'transformers';
const NORTH_TRANSFORMERS_TABLE = 'north_transformers';
const HISTORY_TRANSFORMERS_TABLE = 'history_query_transformers';
const PAGE_SIZE = 10;

export default class TransformerRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
    this.createStandardTransformers();
  }

  list(): Array<Transformer> {
    const query = `SELECT id, type, input_type, output_type, function_name, name, description, custom_manifest, custom_code, language, timeout, max_input_size, created_by, updated_by, created_at, updated_at FROM ${TRANSFORMERS_TABLE};`;
    const result = this.database.prepare(query).all();
    return result.map(element => toTransformer(element as Record<string, string>));
  }

  /**
   * What uses the transformers: the norths and history queries transforming their data with them, with the number of
   * their transformations (one per source of data) using each. The transformers unused are absent.
   */
  findAllUsages(): Array<TransformerUsage> {
    const query =
      `SELECT nt.transformer_id AS transformerId, 'north' AS type, n.id, n.name, COUNT(*) AS count ` +
      `FROM north_transformers nt JOIN north_connectors n ON n.id = nt.north_id GROUP BY nt.transformer_id, n.id ` +
      `UNION ALL SELECT ht.transformer_id, 'history-query', h.id, h.name, COUNT(*) ` +
      `FROM history_query_transformers ht JOIN history_queries h ON h.id = ht.history_id GROUP BY ht.transformer_id, h.id ` +
      `ORDER BY type, name COLLATE NOCASE;`;
    return this.database.prepare(query).all() as Array<TransformerUsage>;
  }

  /**
   * Inserts or updates a custom transformer. Whether `transformer.id` is treated as "create" or
   * "update" is decided by the explicit `isNew` the caller passes — never inferred from whether a
   * row for that id happens to exist. This matters in two directions: an update whose target was
   * deleted by another request in the meantime fails loudly (`NotFoundError`) instead of being
   * silently reinterpreted as a create that resurrects it; and a create under a preserved id (config
   * import) always INSERTs rather than falling into the UPDATE branch on a collision — standard and
   * custom transformers share one id space (see `createStandardTransformers`), so treating a
   * collision as "must be an update" would silently overwrite an unrelated standard transformer's
   * columns instead of failing with a constraint error the caller can react to.
   */
  save(transformer: CustomTransformer, isNew: boolean): void {
    if (isNew) {
      if (!transformer.id) {
        transformer.id = generateRandomId(6);
      }
      this.database
        .prepare(
          `INSERT INTO ${TRANSFORMERS_TABLE} (id, type, input_type, output_type, name, description, custom_manifest, custom_code, language, timeout, max_input_size, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
        )
        .run(
          transformer.id,
          transformer.type,
          transformer.inputType,
          transformer.outputType,
          transformer.name,
          transformer.description,
          JSON.stringify(transformer.customManifest),
          transformer.customCode,
          transformer.language,
          transformer.timeout,
          transformer.maxInputSize,
          transformer.createdBy,
          transformer.updatedBy
        );
      const created = this.findById(transformer.id);
      this.auditService.record(
        'transformer',
        transformer.id,
        'CREATE',
        null,
        created as unknown as Record<string, unknown>,
        transformer.createdBy
      );
    } else {
      const before = this.findById(transformer.id);
      if (!before) {
        // The caller believes this is an update of an existing transformer, but it's gone —
        // most likely deleted by another request during this request's own (awaited) validation.
        throw new NotFoundError(`Transformer "${transformer.id}" not found`);
      }
      this.database
        .prepare(
          `UPDATE ${TRANSFORMERS_TABLE} SET name = ?, description = ?, custom_manifest = ?, custom_code = ?, language = ?, timeout = ?, max_input_size = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`
        )
        .run(
          transformer.name,
          transformer.description,
          JSON.stringify(transformer.customManifest),
          transformer.customCode,
          transformer.language,
          transformer.timeout,
          transformer.maxInputSize,
          transformer.updatedBy,
          transformer.id
        );
      const after = this.findById(transformer.id);
      this.auditService.record(
        'transformer',
        transformer.id,
        'UPDATE',
        before as unknown as Record<string, unknown>,
        after as unknown as Record<string, unknown>,
        transformer.updatedBy
      );
    }
  }

  delete(id: string, deletedBy: string): void {
    const before = this.findById(id);
    this.database.prepare(`DELETE FROM ${TRANSFORMERS_TABLE} WHERE id = ?`).run(id);
    if (before) {
      this.auditService.record('transformer', id, 'DELETE', before as unknown as Record<string, unknown>, null, deletedBy);
    }
  }

  findById(id: string): Transformer | null {
    const query = `SELECT id, type, input_type, output_type, function_name, name, description, custom_manifest, custom_code, language, timeout, max_input_size, created_by, updated_by, created_at, updated_at FROM ${TRANSFORMERS_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(id);
    if (!result) return null;

    return toTransformer(result as Record<string, string>);
  }

  /** A transformer of a North connector or of a history query with its options, given the id it has there */
  findConfiguredById(id: string): { id: string; transformer: Transformer; options: Record<string, unknown> } | null {
    const result = this.database
      .prepare(
        `SELECT transformer_id, options FROM ${NORTH_TRANSFORMERS_TABLE} WHERE id = ?
         UNION ALL SELECT transformer_id, options FROM ${HISTORY_TRANSFORMERS_TABLE} WHERE id = ?;`
      )
      .get(id, id) as { transformer_id: string; options: string } | undefined;
    if (!result) return null;
    return {
      id,
      transformer: this.findById(result.transformer_id)!,
      options: JSON.parse(result.options) as Record<string, unknown>
    };
  }

  findByFunctionName(functionName: string): StandardTransformer | null {
    const query = `SELECT id, type, input_type, output_type, function_name, custom_manifest, custom_code, language, timeout, max_input_size FROM ${TRANSFORMERS_TABLE} WHERE function_name = ?;`;
    const result = this.database.prepare(query).get(functionName);
    if (!result) return null;

    return toTransformer(result as Record<string, string>) as StandardTransformer;
  }

  createStandardTransformer(transformer: StandardTransformer): void {
    this.database
      .prepare(`INSERT INTO ${TRANSFORMERS_TABLE} (id, type, input_type, output_type, function_name) VALUES (?, ?, ?, ?, ?)`)
      .run(transformer.id, transformer.type, transformer.inputType, transformer.outputType, transformer.functionName);
  }

  search(searchParams: TransformerSearchParam): Page<Transformer> {
    let whereClause = `WHERE id IS NOT NULL`;
    const queryParams = [];

    const page = searchParams.page;

    if (searchParams.type !== undefined) {
      queryParams.push(searchParams.type);
      whereClause += ` AND type = ?`;
    }
    if (searchParams.inputType !== undefined) {
      queryParams.push(searchParams.inputType);
      whereClause += ` AND input_type = ?`;
    }
    if (searchParams.outputType !== undefined) {
      queryParams.push(searchParams.outputType);
      whereClause += ` AND output_type = ?`;
    }

    const query =
      `SELECT id, type, input_type, output_type, function_name, name, description, custom_manifest, custom_code, language, timeout, max_input_size, created_by, updated_by, created_at, updated_at FROM ${TRANSFORMERS_TABLE} ${whereClause}` +
      ` LIMIT ${PAGE_SIZE} OFFSET ${PAGE_SIZE * page};`;

    const results = this.database
      .prepare(query)
      .all(...queryParams)
      .map(result => toTransformer(result as Record<string, string>));
    const totalElements = (
      this.database.prepare(`SELECT COUNT(*) as count FROM ${TRANSFORMERS_TABLE} ${whereClause}`).get(...queryParams) as { count: number }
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

  protected createStandardTransformers() {
    const standardTransformers: Array<Pick<StandardTransformer, 'functionName' | 'inputType' | 'outputType'>> = [
      { functionName: FileToMQTTTransformer.transformerName, inputType: 'file', outputType: 'mqtt' },
      { functionName: FileToRecordListTransformer.transformerName, inputType: 'file', outputType: 'record-list' },
      { functionName: FileToFileTransformer.transformerName, inputType: 'file', outputType: 'file' },
      { functionName: FileToModbusTransformer.transformerName, inputType: 'file', outputType: 'modbus' },
      { functionName: FileToOPCUATransformer.transformerName, inputType: 'file', outputType: 'opcua' },
      { functionName: FileToInfluxDBTransformer.transformerName, inputType: 'file', outputType: 'influxdb' },
      { functionName: FileToSQLTransformer.transformerName, inputType: 'file', outputType: 'sql' },
      { functionName: FileToOIAnalyticsTransformer.transformerName, inputType: 'file', outputType: 'oianalytics' },
      { functionName: RecordListToFileTransformer.transformerName, inputType: 'record-list', outputType: 'file' },
      { functionName: RecordListToModbusTransformer.transformerName, inputType: 'record-list', outputType: 'modbus' },
      { functionName: RecordListToMQTTTransformer.transformerName, inputType: 'record-list', outputType: 'mqtt' },
      { functionName: RecordListToOIAnalyticsTransformer.transformerName, inputType: 'record-list', outputType: 'oianalytics' },
      { functionName: RecordListToOPCUATransformer.transformerName, inputType: 'record-list', outputType: 'opcua' },
      { functionName: RecordListToInfluxDBTransformer.transformerName, inputType: 'record-list', outputType: 'influxdb' },
      { functionName: RecordListToSQLTransformer.transformerName, inputType: 'record-list', outputType: 'sql' }
    ];
    for (const { functionName, inputType, outputType } of standardTransformers) {
      if (!this.findByFunctionName(functionName)) {
        this.createStandardTransformer({ id: generateRandomId(6), type: 'standard', functionName, inputType, outputType });
      }
    }
  }
}

export const toTransformer = (result: Record<string, string>): Transformer => {
  if (result.type === 'standard') {
    return {
      id: result.id as string,
      type: 'standard',
      inputType: result.input_type as InputType,
      outputType: result.output_type as OutputType,
      functionName: result.function_name as string
    };
  } else {
    return {
      id: result.id as string,
      type: 'custom',
      inputType: result.input_type as InputType,
      outputType: result.output_type as OutputType,
      name: result.name as string,
      description: result.description as string,
      customCode: result.custom_code as string,
      language: result.language as TransformerLanguage,
      customManifest: JSON.parse(result.custom_manifest as string) as OIBusObjectAttribute,
      timeout: Number(result.timeout),
      // Never null for a custom transformer saved by OIBus: the default rather than a limit of 0 otherwise
      maxInputSize: result.max_input_size == null ? DEFAULT_CUSTOM_TRANSFORMER_MAX_INPUT_SIZE : Number(result.max_input_size),
      createdBy: result.created_by,
      updatedBy: result.updated_by,
      createdAt: result.created_at,
      updatedAt: result.updated_at
    };
  }
};

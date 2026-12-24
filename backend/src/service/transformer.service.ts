import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import { DateTime } from 'luxon';

import type { SouthConnectorItemTestResult } from '../../shared/model/api/south-connector.model';
import type { CustomTransformerCommandDTO, TransformerDTO, TransformerTestRequest } from '../../shared/model/api/transformer.model';
import type { OIBusContent, OIBusPointRecord } from '../../shared/model/common/content.model';
import type { GetUserInfo, Page } from '../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { InputType, TransformerManifest } from '../../shared/model/connector/transformer-manifest.model';
import type { CacheMetadata, EngineTransformationSettings } from '../../shared/model/domain/engine.model';
import { DEFAULT_TRANSFORMATION_SETTINGS, maxCustomTransformerInputSize } from '../../shared/model/domain/engine.model';
import type { TransformerSearchParam, TransformerUsage } from '../../shared/model/domain/transformer.model';
import type { InputTemplate, TransformerTestResponse } from '../../shared/model/internal/transformer.model';

import type { CacheMetadataSource } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import type { NorthConnectorEntity } from '../model/north-connector.model';
import type { CustomTransformer, NorthTransformerWithOptions, Transformer } from '../model/transformer.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type TransformerRepository from '../repository/config/transformer.repository';
import FileToFileTransformer from '../transformers/file/file-to-file/file-to-file-transformer';
import fileToFileManifest from '../transformers/file/file-to-file/manifest';
import FileToInfluxDBTransformer from '../transformers/file/file-to-influxdb/file-to-influxdb-transformer';
import fileToInfluxdbManifest from '../transformers/file/file-to-influxdb/manifest';
import FileToModbusTransformer from '../transformers/file/file-to-modbus/file-to-modbus-transformer';
import fileToModbusManifest from '../transformers/file/file-to-modbus/manifest';
import FileToMQTTTransformer from '../transformers/file/file-to-mqtt/file-to-mqtt-transformer';
import fileToMqttManifest from '../transformers/file/file-to-mqtt/manifest';
import FileToOIAnalyticsTransformer from '../transformers/file/file-to-oianalytics/file-to-oianalytics-transformer';
import fileToOianalyticsManifest from '../transformers/file/file-to-oianalytics/manifest';
import FileToOPCUATransformer from '../transformers/file/file-to-opcua/file-to-opcua-transformer';
import fileToOpcuaManifest from '../transformers/file/file-to-opcua/manifest';
import FileToRecordListTransformer from '../transformers/file/file-to-record-list/file-to-record-list-transformer';
import fileToRecordListManifest from '../transformers/file/file-to-record-list/manifest';
import FileToSQLTransformer from '../transformers/file/file-to-sql/file-to-sql-transformer';
import fileToSqlManifest from '../transformers/file/file-to-sql/manifest';
import OIBusCustomTransformer from '../transformers/oibus-custom-transformer';
import type OibusTransformer from '../transformers/oibus-transformer';
import recordListToFileManifest from '../transformers/record-list/record-list-to-file/manifest';
import RecordListToFileTransformer from '../transformers/record-list/record-list-to-file/record-list-to-file-transformer';
import recordListToInfluxdbManifest from '../transformers/record-list/record-list-to-influxdb/manifest';
import RecordListToInfluxDBTransformer from '../transformers/record-list/record-list-to-influxdb/record-list-to-influxdb-transformer';
import recordListToModbusManifest from '../transformers/record-list/record-list-to-modbus/manifest';
import RecordListToModbusTransformer from '../transformers/record-list/record-list-to-modbus/record-list-to-modbus-transformer';
import recordListToMqttManifest from '../transformers/record-list/record-list-to-mqtt/manifest';
import RecordListToMQTTTransformer from '../transformers/record-list/record-list-to-mqtt/record-list-to-mqtt-transformer';
import recordListToOianalyticsManifest from '../transformers/record-list/record-list-to-oianalytics/manifest';
import RecordListToOIAnalyticsTransformer from '../transformers/record-list/record-list-to-oianalytics/record-list-to-oianalytics-transformer';
import recordListToOpcuaManifest from '../transformers/record-list/record-list-to-opcua/manifest';
import RecordListToOPCUATransformer from '../transformers/record-list/record-list-to-opcua/record-list-to-opcua-transformer';
import recordListToSqlManifest from '../transformers/record-list/record-list-to-sql/manifest';
import RecordListToSQLTransformer from '../transformers/record-list/record-list-to-sql/record-list-to-sql-transformer';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import { transformerSchema } from '../web-server/controllers/validators/oibus-validation-schema';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import { sandboxService } from './sandbox.service';
import Semaphore from './semaphore';
import {
  type ConfiguredTransformer,
  decryptTransformerOptions,
  encryptTransformerOptions,
  hasSecretOptions
} from './transformer-options.utils';
import { generateRandomId } from './utils';

interface TransformerReloadEngine {
  reloadTransformer(transformerId: string): Promise<void>;
  removeAndReloadTransformer(transformerId: string, updatedBy: string): Promise<void>;
  logger: ILogger;
}

export const transformerManifestList: Array<TransformerManifest> = [
  fileToMqttManifest,
  fileToRecordListManifest,
  fileToFileManifest,
  fileToModbusManifest,
  fileToOpcuaManifest,
  fileToInfluxdbManifest,
  fileToSqlManifest,
  fileToOianalyticsManifest,
  recordListToFileManifest,
  recordListToModbusManifest,
  recordListToMqttManifest,
  recordListToOianalyticsManifest,
  recordListToOpcuaManifest,
  recordListToInfluxdbManifest,
  recordListToSqlManifest
];

/**
 * Wrap a copy-pasted input string into the OIBusContent shape matching a transformer input type.
 * `record-list` inputs are JSON arrays; everything else is treated as raw file content.
 */
const buildContentFromInput = (inputType: string, inputData: string): OIBusContent => {
  switch (inputType) {
    case 'record-list':
      return { type: 'record-list', content: JSON.parse(inputData) };
    default:
      return { type: 'file', content: inputData };
  }
};

/**
 * Wrap a transformer's raw output string into an OIBusContent using the content type it produced,
 * so the UI renders records as a table, file/CSV output as a table, and anything else as text.
 */
export const toTransformedContent = (output: string, contentType: string | undefined, contentFile: string | undefined): OIBusContent => {
  if (contentType === 'record-list') {
    try {
      return { type: 'record-list', content: JSON.parse(output) };
    } catch {
      return { type: 'file', content: output };
    }
  }
  if (contentType === 'file') {
    return { type: 'file', filePath: contentFile || 'output', content: output };
  }
  return contentFile ? { type: 'file', filename: contentFile, content: output } : { type: 'file', content: output };
};

export default class TransformerService {
  protected readonly validator: JoiValidator;
  private transformerRepository: TransformerRepository;
  private oIAnalyticsMessageService: OIAnalyticsMessageService;
  private engine: TransformerReloadEngine;

  constructor(
    validator: JoiValidator,
    transformerRepository: TransformerRepository,
    oIAnalyticsMessageService: OIAnalyticsMessageService,
    engine: TransformerReloadEngine
  ) {
    this.validator = validator;
    this.transformerRepository = transformerRepository;
    this.oIAnalyticsMessageService = oIAnalyticsMessageService;
    this.engine = engine;
  }

  /** What uses the transformers: the norths and history queries (the unused transformers are absent) */
  findAllUsages(): Array<TransformerUsage> {
    return this.transformerRepository.findAllUsages();
  }

  listManifest(): Array<TransformerManifest> {
    return transformerManifestList;
  }

  getManifest(type: string): TransformerManifest {
    const manifest = transformerManifestList.find(element => element.id === type);
    if (!manifest) {
      throw new NotFoundError(`Transformer manifest "${type}" not found`);
    }
    return manifest;
  }

  findAll(): Array<Transformer> {
    return this.transformerRepository.list();
  }

  search(searchParams: TransformerSearchParam): Page<Transformer> {
    return this.transformerRepository.search(searchParams);
  }

  findById(transformerId: string): Transformer {
    const transformer = this.transformerRepository.findById(transformerId);
    if (!transformer) {
      throw new NotFoundError(`Transformer "${transformerId}" not found`);
    }
    return transformer;
  }

  /**
   * The configured transformer (of a North connector or of a history query) whose secrets replace the secret options left
   * empty of a transformer copied from it, or tested: `null` when none is given, or when the options have no secret.
   */
  findSecretsSource(transformer: Transformer, configuredId: string | null | undefined): ConfiguredTransformer | null {
    if (!configuredId || !hasSecretOptions(transformer)) return null;
    const configured = this.transformerRepository.findConfiguredById(configuredId);
    if (!configured) {
      throw new NotFoundError(`The transformer "${configuredId}" to retrieve the secret options from was not found`);
    }
    return configured;
  }

  async create(command: CustomTransformerCommandDTO, createdBy: string): Promise<CustomTransformer> {
    await this.validator.validate(transformerSchema, command);

    const existingTransformers = this.transformerRepository.list();
    if (existingTransformers.some(t => t.type === 'custom' && (t as CustomTransformer).name === command.name)) {
      throw new OIBusValidationError(`Transformer name "${command.name}" already exists`);
    }

    const transformer = { type: 'custom', createdBy, updatedBy: createdBy } as CustomTransformer;
    copyTransformerCommandToTransformerEntity(transformer, command);
    this.assertInputSizeFits(transformer.maxInputSize, sandboxService.memoryLimit);
    this.transformerRepository.save(transformer, true);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    return transformer;
  }

  async update(transformerId: string, command: CustomTransformerCommandDTO, updatedBy: string): Promise<void> {
    await this.validator.validate(transformerSchema, command);
    const transformer = this.findById(transformerId);
    if (transformer.type === 'standard') {
      throw new OIBusValidationError(`Cannot edit standard transformer "${transformerId}"`);
    }

    // Check for unique name (excluding current entity, only custom transformers have names)
    const customTransformer = transformer as CustomTransformer;
    if (command.name !== customTransformer.name) {
      const existingTransformers = this.transformerRepository.list();
      if (existingTransformers.some(t => t.type === 'custom' && t.id !== transformerId && (t as CustomTransformer).name === command.name)) {
        throw new OIBusValidationError(`Transformer name "${command.name}" already exists`);
      }
    }

    const { maxInputSize } = command;
    if (maxInputSize !== customTransformer.maxInputSize) {
      this.assertInputSizeFits(maxInputSize, sandboxService.memoryLimit);
    }
    const manifestChanged = JSON.stringify(command.customManifest) !== JSON.stringify(customTransformer.customManifest);
    // The north connectors and history queries keep their transformers: reload them to run the new code with its limits
    const codeChanged =
      command.customCode !== customTransformer.customCode ||
      command.timeout !== customTransformer.timeout ||
      maxInputSize !== customTransformer.maxInputSize;
    customTransformer.updatedBy = updatedBy;
    copyTransformerCommandToTransformerEntity(customTransformer, command);
    this.transformerRepository.save(customTransformer, false);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();

    if (manifestChanged) {
      await this.engine.removeAndReloadTransformer(transformerId, updatedBy);
    } else if (codeChanged) {
      await this.engine.reloadTransformer(transformerId);
    }
  }

  /**
   * Throws an OIBusValidationError when a custom transformer would accept contents too large for the memory of its sandbox
   * (in MiB): with the memory given, when the transformation settings of the engine change.
   */
  assertCustomTransformersFit(customTransformerMemory: number): void {
    const tooLarge = this.transformerRepository
      .list()
      .filter((transformer): transformer is CustomTransformer => transformer.type === 'custom')
      .filter(transformer => transformer.maxInputSize > maxCustomTransformerInputSize(customTransformerMemory));
    if (tooLarge.length > 0) {
      throw new OIBusValidationError(
        `A custom transformer memory of ${customTransformerMemory} MiB accepts contents of ${maxCustomTransformerInputSize(customTransformerMemory)} MiB at most: ` +
          `lower the maximum input size of the custom transformers ${tooLarge.map(transformer => `"${transformer.name}" (${transformer.maxInputSize} MiB)`).join(', ')} first`
      );
    }
  }

  private assertInputSizeFits(maxInputSize: number, customTransformerMemory: number): void {
    const limit = maxCustomTransformerInputSize(customTransformerMemory);
    if (maxInputSize > limit) {
      throw new OIBusValidationError(
        `The maximum input size (${maxInputSize} MiB) can not exceed half the custom transformer memory set in the engine ` +
          `settings: ${limit} MiB for ${customTransformerMemory} MiB`
      );
    }
  }

  async delete(transformerId: string, userId: string): Promise<void> {
    const transformer = this.findById(transformerId);
    if (transformer.type === 'standard') {
      throw new OIBusValidationError(`Cannot delete standard transformer "${transformerId}"`);
    }
    await this.engine.removeAndReloadTransformer(transformerId, userId);
    this.transformerRepository.delete(transformerId, userId);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
  }

  async test(command: CustomTransformerCommandDTO, testRequest: TransformerTestRequest): Promise<TransformerTestResponse> {
    // Create the custom transformer instance
    const transformer: CustomTransformer = {
      id: 'test',
      name: command.name,
      inputType: command.inputType,
      outputType: command.outputType,
      customCode: command.customCode,
      customManifest: command.customManifest,
      language: command.language,
      timeout: command.timeout,
      maxInputSize: command.maxInputSize
    } as CustomTransformer;
    this.assertInputSizeFits(transformer.maxInputSize, sandboxService.memoryLimit);
    const transformerInstance = new OIBusCustomTransformer(this.engine.logger, transformer, testRequest.options || {});

    // Execute the transformer
    const result = await transformerInstance.transform(
      Readable.from(testRequest.inputData),
      {
        source: 'test'
      },
      'test-input.json'
    );
    return { ...result, output: result.output.toString('utf-8') };
  }

  /**
   * Run an existing transformer (custom or standard, resolved by catalog id) with the given options
   * over an OIBusContent payload, returning the transformed output wrapped as OIBusContent so the UI
   * can render it (records → table, file/CSV → table, otherwise raw text). Shared by the
   * south/history item test (#4773) and the transformer test-with-input feature (#4774).
   */
  async runTransformer(
    transformerId: string,
    options: Record<string, unknown>,
    content: OIBusContent,
    // The origin of the content, which the transformers use in their filename variables (@ItemName, @ConnectorName, …)
    source: CacheMetadataSource = { source: 'test' },
    // The transformer of a north or a history query being tested, whose secrets are not in the form
    retrieveSecretsFromTransformer?: string
  ): Promise<OIBusContent> {
    const transformer = this.findById(transformerId);
    const transformerToRun: NorthTransformerWithOptions = {
      id: 'test',
      transformer,
      // Entered in a form: encrypted as the saved ones, which running the transformer decrypts
      options: encryptTransformerOptions(transformer, options, this.findSecretsSource(transformer, retrieveSecretsFromTransformer)),
      // `source` drives north-side routing only; it is unused when the transformer is run directly.
      source: { type: 'oianalytics-setpoint' }
    };
    const results: Array<{ output: Buffer; metadata: CacheMetadata }> = [];
    for await (const result of runTransformerOnContent(createTransformer(transformerToRun, null, this.engine.logger), content, source)) {
      results.push(result);
    }
    const output = Buffer.concat(results.map(result => result.output)).toString('utf-8');
    const metadata = results[0]?.metadata;
    return toTransformedContent(output, metadata?.contentType, metadata?.contentFile);
  }

  /**
   * Test a configured transformer with copy-pasted input. The pasted string is wrapped into the
   * OIBusContent shape matching the transformer's input type, then run through {@link runTransformer}.
   * Returns both the wrapped input (`raw`) and the produced output (`transformed`) so the UI can show
   * the same Raw → transformer → output pipeline as the south/history item test.
   */
  async testTransformer(
    transformerId: string,
    options: Record<string, unknown>,
    inputData: string,
    retrieveSecretsFromTransformer?: string
  ): Promise<SouthConnectorItemTestResult> {
    const raw = buildContentFromInput(this.findById(transformerId).inputType, inputData);
    return {
      raw,
      transformed: await this.runTransformer(transformerId, options, raw, { source: 'test' }, retrieveSecretsFromTransformer),
      // Pasted input, not a south connector query — there's no connection or query to time.
      connectionDuration: 0,
      queryDuration: 0
    };
  }

  generateTemplate(inputType: InputType): InputTemplate {
    switch (inputType) {
      case 'record-list':
        return this.generateRecordListTemplate();
      case 'file':
      default:
        return this.generateFileTemplate();
    }
  }

  /**
   * Generate input template for record-list input type: point records, as sent by point-based sources (OPC UA,
   * Modbus...), with the columns the record-list transformers read by default
   */
  private generateRecordListTemplate(): InputTemplate {
    const now = DateTime.now().toUTC().toISO()!;
    const records: Array<OIBusPointRecord> = [
      { pointId: 'temperature_sensor_01', timestamp: now, value: 23.5, quality: 'good' },
      { pointId: 'pressure_sensor_01', timestamp: now, value: 1013.25, quality: 'good' },
      { pointId: 'humidity_sensor_01', timestamp: now, value: 65.2, quality: 'good' }
    ];

    return {
      type: 'record-list',
      data: JSON.stringify(records, null, 2),
      description: 'Sample records with a point ID, a timestamp and a value, as sent by point-based sources (OPC UA, Modbus...)'
    };
  }

  /**
   * Generate input template for any (file) input type
   */
  private generateFileTemplate(): InputTemplate {
    const fileContent = {
      timestamp: DateTime.now().toUTC().toISO(),
      source: 'test_device',
      measurements: {
        temperature: 23.5,
        humidity: 65.2,
        pressure: 1013.25
      },
      metadata: {
        device_id: 'sensor_001',
        location: 'building_a_floor_2',
        firmware_version: '1.2.3'
      }
    };

    return {
      type: 'file',
      data: JSON.stringify(fileContent, null, 2),
      description: 'Sample file content with structured data'
    };
  }
}

export const copyTransformerCommandToTransformerEntity = (transformer: CustomTransformer, command: CustomTransformerCommandDTO): void => {
  transformer.name = command.name;
  transformer.description = command.description;
  transformer.inputType = command.inputType;
  transformer.outputType = command.outputType;
  transformer.customCode = command.customCode;
  transformer.language = command.language;
  transformer.customManifest = command.customManifest;
  transformer.timeout = command.timeout;
  transformer.maxInputSize = command.maxInputSize;
};

export const toTransformerDTO = (transformer: Transformer, getUserInfo: GetUserInfo): TransformerDTO => {
  switch (transformer.type) {
    case 'standard':
      return {
        id: transformer.id,
        type: transformer.type,
        inputType: transformer.inputType,
        outputType: transformer.outputType,
        functionName: transformer.functionName,
        manifest: getStandardManifest(transformer.functionName)
      };
    case 'custom':
      return {
        id: transformer.id,
        type: transformer.type,
        name: transformer.name,
        description: transformer.description,
        inputType: transformer.inputType,
        outputType: transformer.outputType,
        customCode: transformer.customCode,
        language: transformer.language,
        manifest: transformer.customManifest,
        timeout: transformer.timeout,
        maxInputSize: transformer.maxInputSize,
        createdBy: getUserInfo(transformer.createdBy),
        updatedBy: getUserInfo(transformer.updatedBy),
        createdAt: transformer.createdAt,
        updatedAt: transformer.updatedAt
      };
  }
};

export const createTransformer = (
  transformerWithOptions: NorthTransformerWithOptions,
  _northConnector: NorthConnectorEntity<NorthSettings> | null,
  logger: ILogger
): OibusTransformer => {
  if (transformerWithOptions.transformer.type === 'standard') {
    switch (transformerWithOptions.transformer.functionName) {
      case FileToMQTTTransformer.transformerName: {
        return new FileToMQTTTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case FileToRecordListTransformer.transformerName: {
        return new FileToRecordListTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case FileToFileTransformer.transformerName: {
        return new FileToFileTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case FileToModbusTransformer.transformerName: {
        return new FileToModbusTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case FileToOPCUATransformer.transformerName: {
        return new FileToOPCUATransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case FileToInfluxDBTransformer.transformerName: {
        return new FileToInfluxDBTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case FileToSQLTransformer.transformerName: {
        return new FileToSQLTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case FileToOIAnalyticsTransformer.transformerName: {
        return new FileToOIAnalyticsTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case RecordListToFileTransformer.transformerName: {
        return new RecordListToFileTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case RecordListToModbusTransformer.transformerName: {
        return new RecordListToModbusTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case RecordListToMQTTTransformer.transformerName: {
        return new RecordListToMQTTTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case RecordListToOIAnalyticsTransformer.transformerName: {
        return new RecordListToOIAnalyticsTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case RecordListToOPCUATransformer.transformerName: {
        return new RecordListToOPCUATransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case RecordListToInfluxDBTransformer.transformerName: {
        return new RecordListToInfluxDBTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }
      case RecordListToSQLTransformer.transformerName: {
        return new RecordListToSQLTransformer(logger, transformerWithOptions.transformer, transformerWithOptions.options);
      }

      default:
        throw new Error(
          `Transformer ${transformerWithOptions.transformer.id} (${transformerWithOptions.transformer.type}) not implemented`
        );
    }
  } else {
    return new OIBusCustomTransformer(
      logger,
      transformerWithOptions.transformer,
      decryptTransformerOptions(transformerWithOptions.transformer, transformerWithOptions.options)
    );
  }
};

const MB = 1024 * 1024;
/**
 * A file on disk from this size on, in bytes, is a large file for the custom transformers: see `largeFileTransformations` and
 * `applyTransformationSettings`
 */
let largeFileSize = DEFAULT_TRANSFORMATION_SETTINGS.largeFileSize * MB;
/**
 * Shared by every north and history query: a large file sent to several norths is transformed by at most `limit` custom
 * transformers at once (each reading the whole file in memory), its output being written to the cache before the next one
 * starts. The standard transformers do not wait for it.
 */
export const largeFileTransformations = new Semaphore(DEFAULT_TRANSFORMATION_SETTINGS.maxConcurrentLargeFiles);

/** The size from which a file on disk is a large file, in bytes */
export const getLargeFileSize = (): number => largeFileSize;

/**
 * Applies the transformation settings of the engine to the transformations starting next, without restart: the ones going
 * on finish with the previous settings.
 */
export const applyTransformationSettings = (settings: EngineTransformationSettings): void => {
  largeFileSize = settings.largeFileSize * MB;
  largeFileTransformations.limit = settings.maxConcurrentLargeFiles;
  sandboxService.setLimits(settings.maxConcurrentCustomTransformers, settings.customTransformerMemory);
};

/**
 * Run a transformer instance over an OIBusContent payload and yield the produced output(s), one at a time: the caller
 * writes an output before the next one is produced, so that only one is held in memory.
 * In-memory payloads (record-list / files held in memory) go through `transformInMemory`;
 * true file-on-disk payloads (`any`) stay on the stream API to avoid slurping the file. A large file on disk (see
 * `getLargeFileSize`) sent to a custom transformer waits for a permit of `largeFileTransformations`, kept until its output
 * is written.
 * When `maxElements > 0`, record batches larger than that are split into several outputs.
 */
export async function* runTransformerOnContent(
  transformer: OibusTransformer,
  data: OIBusContent,
  source: CacheMetadataSource,
  maxElements = 0,
  // Ends the wait for a permit of `largeFileTransformations` (a history query being stopped)
  signal?: AbortSignal
): AsyncGenerator<{ output: Buffer; metadata: CacheMetadata }> {
  switch (data.type) {
    case 'record-list': {
      const content = data.content;
      if (maxElements > 0 && content.length > maxElements) {
        for (let i = 0; i < content.length; i += maxElements) {
          yield await transformer.transformInMemory(content.slice(i, i + maxElements), source, null);
        }
      } else {
        yield await transformer.transformInMemory(content, source, null);
      }
      break;
    }
    case 'file': {
      // Use the logical filename when provided, otherwise fall back to the basename of the disk path.
      const logicalName = data.filename ?? (data.filePath ? path.basename(data.filePath) : null);
      const { name, ext, base } = path.parse(logicalName ?? '');
      // A custom transformer may name its output after its input: it gets a unique name. A standard one names it with the
      // filename variables of its settings, `@SourceFilename` being the name of the source file.
      const sourceFilename = logicalName ? (transformer.isCustom ? `${name}-${generateRandomId(10)}${ext}` : base) : null;
      if (data.content !== undefined) {
        // A file held in memory (MQTT messages, OIBus API payloads, south item / north transformer test runs):
        // no file on disk to stream from.
        yield await transformer.transformInMemory(data.content, source, sourceFilename);
      } else {
        // True file-on-disk path stays on the stream API.
        const release =
          transformer.isCustom && (await fs.stat(data.filePath!)).size >= largeFileSize
            ? await largeFileTransformations.acquire(signal)
            : null;
        try {
          yield await transformer.transform(createReadStream(data.filePath!), source, sourceFilename);
        } finally {
          release?.();
        }
      }
      break;
    }
  }
}

export const getStandardManifest = (functionName: string): OIBusObjectAttribute => {
  switch (functionName) {
    case fileToMqttManifest.id: {
      return fileToMqttManifest.settings;
    }
    case fileToRecordListManifest.id: {
      return fileToRecordListManifest.settings;
    }
    case fileToFileManifest.id: {
      return fileToFileManifest.settings;
    }
    case fileToModbusManifest.id: {
      return fileToModbusManifest.settings;
    }
    case fileToOpcuaManifest.id: {
      return fileToOpcuaManifest.settings;
    }
    case fileToInfluxdbManifest.id: {
      return fileToInfluxdbManifest.settings;
    }
    case fileToSqlManifest.id: {
      return fileToSqlManifest.settings;
    }
    case fileToOianalyticsManifest.id: {
      return fileToOianalyticsManifest.settings;
    }
    case recordListToFileManifest.id: {
      return recordListToFileManifest.settings;
    }
    case recordListToModbusManifest.id: {
      return recordListToModbusManifest.settings;
    }
    case recordListToMqttManifest.id: {
      return recordListToMqttManifest.settings;
    }
    case recordListToOianalyticsManifest.id: {
      return recordListToOianalyticsManifest.settings;
    }
    case recordListToOpcuaManifest.id: {
      return recordListToOpcuaManifest.settings;
    }
    case recordListToInfluxdbManifest.id: {
      return recordListToInfluxdbManifest.settings;
    }
    case recordListToSqlManifest.id: {
      return recordListToSqlManifest.settings;
    }
    default:
      throw new Error(`Could not find manifest for "${functionName}" transformer`);
  }
};

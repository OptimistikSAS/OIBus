import type { ReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import type { TransformerFileToMqttSettings } from '../../../../shared/model/connector/transformer-settings.model';
import type { CacheMetadata } from '../../../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../../../model/engine.model';
import { generateRandomId, streamToString } from '../../../service/utils';
import type { OIBusMQTTValue } from '../../connector-types.model';
import { createFieldProcess } from '../../field-process';
import OIBusTransformer from '../../oibus-transformer';
import type { Row } from '../../record-list/point-record';
import { readFileRows } from '../file-input';

export default class FileToMQTTTransformer extends OIBusTransformer {
  public static transformerName = 'file-to-mqtt';

  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    return this.transformInMemory(await streamToString(data), source, filename);
  }

  /**
   * Publish a MQTT message per row with a topic: its payload is the value field, or an object of the configured fields, each
   * processed by its operations (a value they fail on is left empty, with a warning).
   */
  override transformInMemory(
    data: unknown,
    source: CacheMetadataSource,
    _filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    const objectFields = this.options.payloadType === 'object' ? (this.options.objectFields ?? []) : [];
    const { rows, errors } = readFileRows(data, this.options.input, [
      this.options.topicField,
      this.options.valueField,
      ...objectFields.map(field => field.field)
    ]);
    if (errors > 0) {
      this.logger.warn(`[FileToMQTT] ${errors} parsing error(s) in the file of "${JSON.stringify(source)}"`);
    }

    const processValue = createFieldProcess(this.options.valueProcess, `value "${this.options.valueField}"`, this.logger);
    const fieldProcesses = objectFields.map(field => createFieldProcess(field.fieldProcess, `field "${field.field}"`, this.logger));
    const content: Array<OIBusMQTTValue> = [];
    for (const row of rows) {
      const topic = row[this.options.topicField];
      if (topic === null || topic === undefined || topic === '') continue;
      const payload = this.payloadOf(row, objectFields, processValue, fieldProcesses);
      if (payload !== null) {
        content.push({ topic: String(topic), payload });
      }
    }

    const metadata: CacheMetadata = {
      contentFile: `${generateRandomId(10)}.json`,
      contentSize: 0, // It will be set outside the transformer, once the file is written
      createdAt: '', // It will be set outside the transformer, once the file is written
      numberOfElement: content.length,
      contentType: 'mqtt'
    };
    return Promise.resolve({ output: Buffer.from(JSON.stringify(content)), metadata });
  }

  private payloadOf(
    row: Row,
    objectFields: NonNullable<TransformerFileToMqttSettings['objectFields']>,
    processValue: (value: unknown) => unknown,
    fieldProcesses: Array<(value: unknown) => unknown>
  ): string | null {
    if (this.options.payloadType === 'object') {
      if (!objectFields.length) return null;
      return JSON.stringify(
        Object.fromEntries(objectFields.map((field, index) => [field.key, valueOf(row[field.field], fieldProcesses[index])]))
      );
    }
    if (!this.options.valueField) return null;
    const value = valueOf(row[this.options.valueField], processValue);
    if (value === null) return null;
    // A date with an offset, in a CSV file
    if (value instanceof Date) return value.toISOString();
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }

  get options(): TransformerFileToMqttSettings {
    return this._options as TransformerFileToMqttSettings;
  }
}

/** A field processed by its operations, null when missing or when they fail on it */
function valueOf(raw: unknown, process: (value: unknown) => unknown): unknown {
  if (raw === undefined || raw === null) return null;
  return process(raw) ?? null;
}

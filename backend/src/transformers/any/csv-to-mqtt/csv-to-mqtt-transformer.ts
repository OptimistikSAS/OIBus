import OIBusTransformer from '../../oibus-transformer';
import { ReadStream } from 'node:fs';
import { pipeline, Readable, Transform } from 'node:stream';
import { CacheMetadata } from '../../../../shared/model/engine.model';
import { CacheMetadataSource } from '../../../model/engine.model';
import { promisify } from 'node:util';
import { convertDateTime, convertDelimiter, generateRandomId, stringToBoolean } from '../../../service/utils';
import { OIBusMQTTValue } from '../../connector-types.model';
import { JsonArrayBuilder, parseCsv, toCsvDate } from '../../large-content';
import {
  TransformerCsvToMqttSettings,
  TransformerCsvToMqttSettingsDatetimeSettings
} from '../../../../shared/model/transformer-settings.model';

const pipelineAsync = promisify(pipeline);

export default class CSVToMQTTTransformer extends OIBusTransformer {
  public static transformerName = 'csv-to-mqtt';

  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    _filename: string
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    // 1. Read Stream
    const chunks: Array<Buffer> = [];
    await pipelineAsync(
      data,
      new Transform({
        transform(chunk, encoding, callback) {
          chunks.push(chunk);
          callback();
        }
      })
    );
    const stringContent = Buffer.concat(chunks).toString('utf-8');

    // 2. Parse CSV Content and extract the messages of its rows
    const output = new JsonArrayBuilder();
    await parseCsv<Record<string, string | number>>(
      stringContent,
      {
        header: this.options.hasHeader,
        delimiter: convertDelimiter(this.options.delimiter),
        skipEmptyLines: true,
        dynamicTyping: true
      },
      rows => output.add(this.toMqttMessages(rows)),
      errors => {
        this.logger.warn(
          `[CSVToMQTT] Encountered ${errors.length} errors while parsing data from "${JSON.stringify(source)}". First error: ${errors[0].message}`
        );
      }
    );

    const metadata: CacheMetadata = {
      contentFile: `${generateRandomId(10)}.json`,
      contentSize: 0,
      createdAt: '',
      numberOfElement: output.length,
      contentType: 'mqtt'
    };

    return {
      output: output.toBuffer(),
      metadata
    };
  }

  private toMqttMessages(rows: Array<Record<string, string | number>>): Array<OIBusMQTTValue> {
    const mqttMessages: Array<OIBusMQTTValue> = [];
    for (const row of rows) {
      // Extract Topic
      const topic = this.extractValue(row, this.options.topicColumn, this.options.hasHeader);

      if (!topic) continue; // Topic is mandatory

      let payload: string | null = null;

      // Construct Payload based on Type
      if (this.options.payloadType === 'object' && this.options.objectFields) {
        // --- CASE A: OBJECT ---
        const payloadObj: Record<string, unknown> = {};
        for (const field of this.options.objectFields) {
          const rawVal = this.extractValue(row, field.column, this.options.hasHeader);
          payloadObj[field.key] = this.formatValue(rawVal, field.dataType, field.datetimeSettings);
        }
        // Validate object is not empty
        if (Object.keys(payloadObj).length > 0) {
          payload = JSON.stringify(payloadObj);
        }
      } else if (this.options.valueColumn) {
        // --- CASE B: SIMPLE TYPE ---
        const rawVal = this.extractValue(row, this.options.valueColumn, this.options.hasHeader);

        // Format and cast
        const formatted = this.formatValue(rawVal, this.options.payloadType, this.options.datetimeSettings);

        if (formatted !== null && formatted !== undefined) {
          payload = String(formatted);
        }
      }

      // Add to output if valid
      if (payload !== null) {
        mqttMessages.push({
          topic: String(topic),
          payload: payload
        });
      }
    }

    return mqttMessages;
  }

  /**
   * Helper: Extracts a single value from a CSV Row (Object or Array).
   */
  private extractValue(row: Record<string, string | number>, column: string, hasHeader: boolean): string | number | undefined {
    if (hasHeader) {
      // Access by property name (e.g. row["SensorID"])
      return row[column];
    } else {
      // Access by index (e.g. row[0])
      const index = parseInt(column, 10);
      if (isNaN(index)) return undefined;
      return row[index];
    }
  }

  /**
   * Helper: Formats a raw value into the target type
   */
  private formatValue(raw: unknown, type: string, dtSettings?: TransformerCsvToMqttSettingsDatetimeSettings | null) {
    if (raw === undefined || raw === null) return null;

    switch (type) {
      case 'string':
        return String(raw);
      case 'number':
        return Number(raw);
      case 'boolean':
        return stringToBoolean(String(raw));
      case 'datetime':
        return convertDateTime(
          toCsvDate(raw as string | number | Date, dtSettings!.inputType),
          {
            type: dtSettings!.inputType,
            timezone: dtSettings!.inputTimezone,
            format: dtSettings!.inputFormat,
            locale: dtSettings!.inputLocale
          },
          {
            type: dtSettings!.outputType,
            timezone: dtSettings!.outputTimezone,
            format: dtSettings!.outputFormat,
            locale: dtSettings!.outputLocale
          }
        );
      default:
        return raw;
    }
  }

  get options(): TransformerCsvToMqttSettings {
    return this._options as TransformerCsvToMqttSettings;
  }
}

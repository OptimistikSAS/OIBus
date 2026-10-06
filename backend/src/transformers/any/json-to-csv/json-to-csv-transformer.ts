import OIBusTransformer from '../../oibus-transformer';
import { ReadStream } from 'node:fs';
import { pipeline, Readable, Transform } from 'node:stream';
import { CacheMetadata } from '../../../../shared/model/engine.model';
import { CacheMetadataSource } from '../../../model/engine.model';
import { promisify } from 'node:util';
import {
  applyFilenameVariables,
  convertDateTime,
  convertDelimiter,
  convertEscapeChar,
  convertNewline,
  convertQuoteChar,
  sanitizeFilename,
  stringToBoolean
} from '../../../service/utils';
import csv from 'papaparse';
import { TransformerJsonToCsvSettings } from '../../../../shared/model/transformer-settings.model';
import { applyFieldProcess } from '../../field-process';
import { createRowPathResolver, resolveJsonPathRows } from '../../json-path';
import { ROWS_PER_BATCH, yieldToEventLoop } from '../../large-content';

const pipelineAsync = promisify(pipeline);

export default class JSONToCSVTransformer extends OIBusTransformer {
  public static transformerName = 'json-to-csv';

  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    _filename: string
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    // 1. Read stream into buffer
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
    const content: object = JSON.parse(stringContent);

    // 2. Identify rows using the iterator path (handles JSON-stringified intermediate nodes, e.g. an MQTT payload)
    const rows = resolveJsonPathRows(this.options.rowIteratorPath, content);

    // 3. Iterate over rows and extract fields
    const fields = this.options.fields.map(field => ({ field, getValue: createRowPathResolver(field.jsonPath) }));
    const toCsvRow = (row: { indices: Array<number> }) => {
      const csvRow: Record<string, unknown> = {};
      fields.forEach(({ field, getValue }) => {
        // Query the single specific value, parsing any JSON-stringified intermediate node
        const result = getValue(row.indices, content);

        let typedValue: unknown;
        if (result === undefined || result === null) {
          typedValue = this.options.nullValue ?? '';
        } else {
          switch (field.dataType) {
            case 'datetime':
              typedValue = convertDateTime(
                result,
                {
                  type: field.datetimeSettings!.inputType,
                  timezone: field.datetimeSettings!.inputTimezone,
                  format: field.datetimeSettings!.inputFormat,
                  locale: field.datetimeSettings!.inputLocale
                },
                {
                  type: field.datetimeSettings!.outputType,
                  timezone: field.datetimeSettings!.outputTimezone,
                  format: field.datetimeSettings!.outputFormat,
                  locale: field.datetimeSettings!.outputLocale
                }
              );
              break;
            case 'number':
              typedValue = Number(result);
              break;
            case 'boolean':
              typedValue = (typeof result === 'boolean' ? result : stringToBoolean(String(result))).toString();
              break;
            case 'string':
              // A resolved object/array (e.g. an embedded JSON node) must be serialized, not
              // coerced with String(), which would only produce "[object Object]".
              typedValue = typeof result === 'object' ? JSON.stringify(result) : String(result);
              break;
            case 'object':
            case 'array':
            default:
              typedValue = JSON.stringify(result);
              break;
          }
        }

        csvRow[field.columnName] = applyFieldProcess(typedValue, field.fieldProcess);
      });

      return csvRow;
    };

    // 4. Write the CSV batch by batch: a large content would otherwise block OIBus until its last row
    const quoteChar = convertQuoteChar(this.options.quoteChar);
    // The default line ending of PapaParse, for a transformer saved without this option
    const newline = convertNewline(this.options.newline) ?? '\r\n';
    const csvOptions = {
      delimiter: convertDelimiter(this.options.delimiter),
      quoteChar: quoteChar || '"',
      escapeChar: convertEscapeChar(this.options.escapeChar),
      newline,
      quotes: quoteChar !== ''
    };
    const parts: Array<Buffer> = [this.getByteOrderMark()];
    let start = 0;
    do {
      if (start > 0) await yieldToEventLoop();
      const csvRows = rows.slice(start, start + ROWS_PER_BATCH).map(toCsvRow);
      const batch = csv.unparse(csvRows, { header: start === 0 && (this.options.header || false), ...csvOptions });
      parts.push(this.encode(start === 0 ? batch : `${newline}${batch}`));
      start += ROWS_PER_BATCH;
    } while (start < rows.length);

    const metadata: CacheMetadata = {
      contentFile: sanitizeFilename(applyFilenameVariables(this.options.filename, source)),
      contentSize: 0, // It will be set outside the transformer, once the file is written
      createdAt: '', // It will be set outside the transformer, once the file is written
      numberOfElement: 0,
      contentType: 'any'
    };
    return { output: Buffer.concat(parts), metadata };
  }

  private getByteOrderMark(): Buffer {
    switch (this.options.encoding) {
      case 'UTF_8_BOM':
        return Buffer.from([0xef, 0xbb, 0xbf]);
      case 'UTF_16_LE':
        return Buffer.from([0xff, 0xfe]);
      default:
        return Buffer.alloc(0);
    }
  }

  private encode(text: string): Buffer {
    switch (this.options.encoding) {
      case 'LATIN_1':
        return Buffer.from(text, 'latin1');
      case 'UTF_16_LE':
        return Buffer.from(text, 'utf16le');
      default:
        return Buffer.from(text);
    }
  }

  get options(): TransformerJsonToCsvSettings {
    return this._options as TransformerJsonToCsvSettings;
  }
}

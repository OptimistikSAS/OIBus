import type { ReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import type { TransformerFileToInfluxdbSettings } from '../../../../shared/model/connector/transformer-settings.model';
import type { CacheMetadata } from '../../../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../../../model/engine.model';
import { streamToString } from '../../../service/utils';
import { toInfluxDBOutput } from '../../influxdb-output';
import OIBusTransformer from '../../oibus-transformer';
import { readFileRows } from '../file-input';

export default class FileToInfluxDBTransformer extends OIBusTransformer {
  public static transformerName = 'file-to-influxdb';

  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    return this.transformInMemory(await streamToString(data), source, filename);
  }

  /** Write a point per row of the file in InfluxDB (see `toInfluxDBOutput`) */
  override transformInMemory(
    data: unknown,
    source: CacheMetadataSource,
    _filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    const { input, measurementSource, measurementField, timestampField, columns } = this.options;
    const { rows, errors } = readFileRows(data, input, [
      measurementSource === 'field' ? measurementField : null,
      timestampField,
      ...(columns ?? []).map(({ field }) => field)
    ]);
    if (errors > 0) {
      this.logger.warn(`[FileToInfluxDB] ${errors} parsing error(s) in the file of "${JSON.stringify(source)}"`);
    }
    return Promise.resolve(toInfluxDBOutput(rows, this.options, this.logger));
  }

  get options(): TransformerFileToInfluxdbSettings {
    return this._options as TransformerFileToInfluxdbSettings;
  }
}

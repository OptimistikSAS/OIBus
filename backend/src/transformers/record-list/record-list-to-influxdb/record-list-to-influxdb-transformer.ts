import type { ReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import type { TransformerRecordListToInfluxdbSettings } from '../../../../shared/model/connector/transformer-settings.model';
import type { CacheMetadata } from '../../../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../../../model/engine.model';
import { streamToString } from '../../../service/utils';
import { toInfluxDBOutput } from '../../influxdb-output';
import OIBusTransformer from '../../oibus-transformer';
import { toRows } from '../point-record';

export default class RecordListToInfluxDBTransformer extends OIBusTransformer {
  public static transformerName = 'record-list-to-influxdb';

  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    return this.transformInMemory(await streamToString(data), source, filename);
  }

  /** Write a point per record in InfluxDB (see `toInfluxDBOutput`) */
  override transformInMemory(
    data: unknown,
    _source: CacheMetadataSource,
    _filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    return Promise.resolve(toInfluxDBOutput(toRows(data), this.options, this.logger));
  }

  get options(): TransformerRecordListToInfluxdbSettings {
    return this._options as TransformerRecordListToInfluxdbSettings;
  }
}

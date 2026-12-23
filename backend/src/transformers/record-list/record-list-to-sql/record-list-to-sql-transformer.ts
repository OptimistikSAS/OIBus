import type { ReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import type { TransformerRecordListToSqlSettings } from '../../../../shared/model/connector/transformer-settings.model';
import type { CacheMetadata } from '../../../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../../../model/engine.model';
import { streamToString } from '../../../service/utils';
import OIBusTransformer from '../../oibus-transformer';
import { toSQLOutput } from '../../sql-output';
import { toRows } from '../point-record';

export default class RecordListToSQLTransformer extends OIBusTransformer {
  public static transformerName = 'record-list-to-sql';

  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    return this.transformInMemory(await streamToString(data), source, filename);
  }

  /** Write a row per record in the table (see `toSQLOutput`) */
  override transformInMemory(
    data: unknown,
    _source: CacheMetadataSource,
    _filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    return Promise.resolve(toSQLOutput(toRows(data), this.options, this.logger));
  }

  get options(): TransformerRecordListToSqlSettings {
    return this._options as TransformerRecordListToSqlSettings;
  }
}

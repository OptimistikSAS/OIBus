import type { ReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import type { TransformerFileToSqlSettings } from '../../../../shared/model/connector/transformer-settings.model';
import type { CacheMetadata } from '../../../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../../../model/engine.model';
import { streamToString } from '../../../service/utils';
import OIBusTransformer from '../../oibus-transformer';
import { toSQLOutput } from '../../sql-output';
import { readFileRows } from '../file-input';

export default class FileToSQLTransformer extends OIBusTransformer {
  public static transformerName = 'file-to-sql';

  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    return this.transformInMemory(await streamToString(data), source, filename);
  }

  /** Write a row per row of the file in the table (see `toSQLOutput`) */
  override transformInMemory(
    data: unknown,
    source: CacheMetadataSource,
    _filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    const { rows, errors } = readFileRows(
      data,
      this.options.input,
      (this.options.columns ?? []).map(({ field }) => field)
    );
    if (errors > 0) {
      this.logger.warn(`[FileToSQL] ${errors} parsing error(s) in the file of "${JSON.stringify(source)}"`);
    }
    return Promise.resolve(toSQLOutput(rows, this.options, this.logger));
  }

  get options(): TransformerFileToSqlSettings {
    return this._options as TransformerFileToSqlSettings;
  }
}

import type { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import type { CacheMetadata } from '../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import type { Transformer } from '../model/transformer.model';

export default abstract class OIBusTransformer {
  protected logger: ILogger;
  protected transformer: Transformer;
  protected _options: object;

  constructor(logger: ILogger, transformer: Transformer, _options: object) {
    this.logger = logger;
    this.transformer = transformer;
    this._options = _options;
  }

  /** A custom transformer runs user code in a sandbox: the transformation settings of the engine bound it */
  get isCustom(): boolean {
    return this.transformer.type === 'custom';
  }

  abstract transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }>;

  /**
   * Fast path for callers that already have the payload in memory (the common
   * case for South-emitted records, setpoints, and files held in memory). Skips the
   * `JSON.stringify` → `Readable.from` → collect-chunks → `JSON.parse`
   * round-trip that the stream-only `transform()` would otherwise force.
   *
   * Default implementation falls back to the streaming `transform()` so that
   * transformers which haven't been specialised continue to work unchanged.
   * Subclasses on hot paths (e.g. record-list-to-oianalytics) should override
   * this to operate directly on the in-memory value.
   */
  transformInMemory(
    data: unknown,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    const stringified = typeof data === 'string' ? data : JSON.stringify(data);
    return this.transform(Readable.from(stringified), source, filename);
  }
}

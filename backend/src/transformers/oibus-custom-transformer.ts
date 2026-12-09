import type { ReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import type { CacheMetadata } from '../../shared/model/domain/engine.model';

import type { CacheMetadataSource } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import type { CustomTransformer } from '../model/transformer.model';
import { sandboxService } from '../service/sandbox.service';
import { generateRandomId } from '../service/utils';
import OIBusTransformer from './oibus-transformer';

/**
 * The largest content a custom transformer accepts, in bytes. Its sandbox has 256 MB of memory, which must hold the
 * content copied as a string (up to two bytes per character), what the code makes of it (parsed JSON or CSV objects
 * usually take several times the size of their text) and the output.
 */
export const MAX_CUSTOM_TRANSFORMER_INPUT_SIZE = 64 * 1024 * 1024;

export default class OIBusCustomTransformer extends OIBusTransformer {
  protected logger: ILogger;
  protected transformer: CustomTransformer;
  protected _options: object;

  constructor(logger: ILogger, transformer: CustomTransformer, _options: object) {
    super(logger, transformer, transformer);
    this.logger = logger;
    this.transformer = transformer;
    this._options = _options;
  }

  /**
   * Stream entry point — collects the content (refusing it once it exceeds `MAX_CUSTOM_TRANSFORMER_INPUT_SIZE`, before
   * reading the rest) and hands the string to the sandbox.
   */
  async transform(
    data: ReadStream | Readable,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    const chunks: Array<Buffer> = [];
    let size = 0;
    for await (const chunk of data) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      if (size > MAX_CUSTOM_TRANSFORMER_INPUT_SIZE) {
        // Leaving the loop destroys the stream: the rest of the file is not read
        throw this.tooLargeError(`more than ${MAX_CUSTOM_TRANSFORMER_INPUT_SIZE} bytes`, filename);
      }
      chunks.push(buffer);
    }
    return this.runSandbox(Buffer.concat(chunks).toString('utf8'), source, filename);
  }

  /**
   * In-memory fast path — the caller has an array (or already a string). The
   * sandbox API still wants a string, so we stringify once here instead of
   * paying the JSON.stringify → stream → collect → string round-trip the base
   * class would otherwise force.
   */
  override transformInMemory(
    data: unknown,
    source: CacheMetadataSource,
    filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    return this.runSandbox(text, source, filename);
  }

  private async runSandbox(text: string, source: CacheMetadataSource, filename: string | null) {
    const size = Buffer.byteLength(text, 'utf8');
    if (size > MAX_CUSTOM_TRANSFORMER_INPUT_SIZE) {
      throw this.tooLargeError(`${size} bytes`, filename);
    }
    const result = await sandboxService.execute(
      text,
      source,
      filename || `${generateRandomId(10)}.json`,
      this.transformer,
      this._options,
      this.logger
    );
    // execute() returns a string (text/JSON, UTF-8) or an ArrayBuffer (raw binary); Buffer.from
    // unifies both into the Buffer the cache write expects.
    const output = typeof result.output === 'string' ? Buffer.from(result.output, 'utf8') : Buffer.from(result.output);
    return { ...result, output };
  }

  private tooLargeError(size: string, filename: string | null): Error {
    const limitMb = MAX_CUSTOM_TRANSFORMER_INPUT_SIZE / 1024 / 1024;
    return new Error(
      `Content${filename ? ` "${filename}"` : ''} too large for the custom transformer "${this.transformer.name}": ${size}, ` +
        `the limit is ${limitMb} MB (its sandbox has 256 MB of memory)`
    );
  }
}

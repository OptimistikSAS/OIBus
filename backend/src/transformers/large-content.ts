import Papa, { ParseConfig, ParseError, Parser, ParseResult } from 'papaparse';

/** Number of rows a transformer handles before letting OIBus do something else, see yieldToEventLoop */
export const ROWS_PER_BATCH = 500;
/** Number of characters of a CSV content parsed at a time. PapaParse looks at the first 1024 * 1024 ones to find the line endings. */
export const CSV_CHUNK_SIZE = 1024 * 1024;

/**
 * Transforming a large content takes seconds on the main thread: without a pause, OIBus would not query its sources, send
 * its data nor answer to its web interface in the meantime.
 */
export const yieldToEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/**
 * With its dynamicTyping option, PapaParse converts the ISO dates which have an offset into Date objects, and leaves the ones
 * without offset as they are. Give them all as text when this is the type of date the user has chosen.
 */
export const toCsvDate = (value: string | number | Date, type: string): string | number | Date =>
  type === 'iso-string' && value instanceof Date ? value.toISOString() : value;

/**
 * Parse a CSV content and hand its rows over to `onRows`, chunk by chunk for a large content. The rows are the same as with
 * a single call of `Papa.parse`, but they are never all in memory and OIBus stays responsive between two chunks. The
 * parsing errors, if any, are given once to `onErrors`, even if `onRows` fails.
 */
export const parseCsv = async <T>(
  content: string,
  config: ParseConfig<T>,
  onRows: (rows: Array<T>) => void,
  onErrors: (errors: Array<ParseError>) => void,
  chunkSize = CSV_CHUNK_SIZE
): Promise<void> => {
  if (content.length <= chunkSize) {
    const result = Papa.parse<T>(content, config as ParseConfig<T> & { download?: false; worker?: false });
    if (result.errors.length > 0) onErrors(result.errors);
    onRows(result.data);
    return;
  }

  const errors: Array<ParseError> = [];
  // Errors of the row cut by the end of a chunk: dropped with the next chunk, since the whole row is parsed again
  let cutRowErrors: Array<ParseError> = [];
  let chunkStart = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const chunkedConfig = {
        ...config,
        chunkSize,
        chunk: (result: ParseResult<T>, parser: Parser) => {
          parser.pause();
          try {
            cutRowErrors = [];
            for (const error of result.errors) {
              const isInCutRow = error.type === 'Quotes' && chunkStart + (error.index ?? 0) >= result.meta.cursor;
              (isInCutRow ? cutRowErrors : errors).push(error);
            }
            chunkStart = result.meta.cursor;
            onRows(result.data);
          } catch (error: unknown) {
            // The parser stays paused: the rest of the content is not parsed
            reject(error);
            return;
          }
          setImmediate(() => parser.resume());
        },
        complete: () => {
          for (const error of cutRowErrors) errors.push(error);
          resolve();
        }
      };
      Papa.parse<T>(content, chunkedConfig as ParseConfig<T> & { download?: false; worker?: false });
    });
  } finally {
    if (errors.length > 0) onErrors(errors);
  }
};

/** Build the JSON of an array batch by batch, without keeping its elements nor a string of the whole array in memory */
export class JsonArrayBuilder {
  private readonly parts: Array<Buffer> = [Buffer.from('[')];
  private _length = 0;

  /** Number of elements added */
  get length(): number {
    return this._length;
  }

  add(elements: Array<unknown>): void {
    if (elements.length === 0) return;
    const json = JSON.stringify(elements).slice(1, -1);
    this.parts.push(Buffer.from(this._length > 0 ? `,${json}` : json));
    this._length += elements.length;
  }

  toBuffer(): Buffer {
    return Buffer.concat([...this.parts, Buffer.from(']')]);
  }
}

import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import v8 from 'node:v8';

/** What replaces a value in the snapshot */
const REDACTED = '[redacted]';
const REDACTED_LITERAL = Buffer.from(JSON.stringify(REDACTED));
/** The types of node whose name is their content. The name of the others is the one of a class, a function, a V8 structure... */
const VALUE_NODE_TYPES: ReadonlyArray<string> = ['string', 'regexp'];
/** The types of edge with an index instead of a name */
const INDEXED_EDGE_TYPES: ReadonlyArray<string> = ['element', 'hidden'];
/** Long enough for a class, a function or a property. A longer name is a text used as a key: only its beginning is kept */
const MAX_NAME_LENGTH = 128;
/** A URL with credentials or a PEM, used as the key of an object (Node.js does so for the connections of its agents) */
const SECRET_IN_NAME = /:\/\/[^/\s]*@|-----BEGIN /;
/**
 * The name V8 gives to the references of a WeakMap: `3 / part of key (<key> @7) -> value (<value> @9) pair in WeakMap (table @5)`.
 * The key and the value are written with their content when they are a pattern or a text
 */
const WEAK_MAP_PAIR_START = /^"(?:\d+ \/ )?part of key \(/;
const WEAK_MAP_PAIR = /^("(?:\d+ \/ )?part of key \().*?( @\d+\) -> value \().*( @\d+\) pair in WeakMap \(table @\d+\)")$/s;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const CLOSING_BRACKET = 0x5d;
const ZERO = 0x30;
const NINE = 0x39;

type Section = 'header' | 'nodes' | 'before-edges' | 'edges' | 'before-strings' | 'strings' | 'end';

interface SnapshotMeta {
  node_fields: Array<string>;
  node_types: [Array<string>, ...Array<unknown>];
  edge_fields: Array<string>;
  edge_types: [Array<string>, ...Array<unknown>];
}

/** How to read the nodes or the edges: a flat list of numbers, a fixed number of them for each */
interface RecordFormat {
  length: number;
  typeField: number;
  nameField: number;
  /** For each type, whether its name field is the index of a name to keep */
  named: Array<boolean>;
}

const toRecordFormat = (
  fields: Array<string>,
  types: Array<string>,
  nameField: string,
  unnamedTypes: ReadonlyArray<string>
): RecordFormat => {
  const format = {
    length: fields.length,
    typeField: fields.indexOf('type'),
    nameField: fields.indexOf(nameField),
    named: types.map(type => !unnamedTypes.includes(type))
  };
  if (format.typeField < 0 || format.nameField < format.typeField || unnamedTypes.some(type => !types.includes(type))) {
    throw new Error('Unexpected format of the heap snapshot');
  }
  return format;
};

/**
 * Removes the values from the stream of a V8 heap snapshot: the texts OIBus holds in memory, which can be secrets or data.
 * What finding a memory leak takes is kept: the objects, their size, what holds them, and the names of their classes,
 * functions and properties.
 *
 * A snapshot is a JSON file with its texts at the end, in a list the nodes and the edges before it refer to by index. They
 * tell which texts are names, so that the values are replaced in a single pass.
 */
export class HeapSnapshotRedactor extends Transform {
  private section: Section = 'header';
  /** The end of the last chunk, when it cannot be read without the next one */
  private pending: Buffer = Buffer.alloc(0);
  private parts: Array<Buffer> = [];
  private nodeFormat: RecordFormat | null = null;
  private edgeFormat: RecordFormat | null = null;
  private field = 0;
  private recordType = 0;
  /** For each text, by index: 1 when it is a name */
  private names = new Uint8Array(1 << 16);
  private textIndex = 0;

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try {
      this.readChunk(chunk);
      callback(null, Buffer.concat(this.parts));
      this.parts = [];
    } catch (error: unknown) {
      callback(error as Error);
    }
  }

  override _flush(callback: TransformCallback): void {
    // In another format, texts may have been copied as they are
    callback(this.section === 'end' ? null : new Error('Unexpected end of the heap snapshot'));
  }

  private readChunk(chunk: Buffer): void {
    const data = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;
    let position = 0;
    let section: Section;
    do {
      section = this.section;
      position = this.readSection(data, position);
    } while (this.section !== section);
    this.pending = data.subarray(position);
  }

  /** Reads what can be read of the current section, and returns the position after it */
  private readSection(data: Buffer, start: number): number {
    switch (this.section) {
      case 'header':
        return this.readHeader(data, start);
      case 'nodes':
        return this.readRecords(data, start, this.nodeFormat!, 'before-edges');
      case 'before-edges':
        return this.skipTo(data, start, '"edges":[', 'edges');
      case 'edges':
        return this.readRecords(data, start, this.edgeFormat!, 'before-strings');
      case 'before-strings':
        return this.skipTo(data, start, '"strings":[', 'strings');
      case 'strings':
        return this.readTexts(data, start);
      case 'end':
        this.parts.push(data.subarray(start));
        return data.length;
    }
  }

  private readHeader(data: Buffer, start: number): number {
    const marker = ',\n"nodes":[';
    const index = data.indexOf(marker, start);
    if (index < 0) {
      return start;
    }
    // Any other key before the nodes could hold texts
    const { snapshot, ...others } = JSON.parse(`${data.toString('utf8', start, index)}}`) as { snapshot: { meta: SnapshotMeta } };
    if (Object.keys(others).length > 0) {
      throw new Error('Unexpected format of the heap snapshot');
    }
    const { meta } = snapshot;
    this.nodeFormat = toRecordFormat(meta.node_fields, meta.node_types[0], 'name', VALUE_NODE_TYPES);
    this.edgeFormat = toRecordFormat(meta.edge_fields, meta.edge_types[0], 'name_or_index', INDEXED_EDGE_TYPES);
    this.section = 'nodes';
    this.parts.push(data.subarray(start, index + marker.length));
    return index + marker.length;
  }

  /** Copies what is before the marker, only numbers */
  private skipTo(data: Buffer, start: number, marker: string, next: Section): number {
    const index = data.indexOf(marker, start);
    if (index >= 0) {
      this.section = next;
    }
    // The end of the data may be the beginning of the marker
    const end = index >= 0 ? index + marker.length : Math.max(start, data.length - marker.length);
    this.parts.push(data.subarray(start, end));
    return end;
  }

  /** Copies the nodes or the edges, and notes the texts they are named with */
  private readRecords(data: Buffer, start: number, format: RecordFormat, next: Section): number {
    const { length, typeField, nameField, named } = format;
    let { field, recordType } = this;
    let value = 0;
    let end = start;
    for (let index = start; index < data.length; index++) {
      const byte = data[index];
      if (byte >= ZERO && byte <= NINE) {
        value = value * 10 + byte - ZERO;
        continue;
      }
      // A number ends with a comma or the closing bracket: a line break follows a comma, or comes before this bracket
      if (index > end) {
        if (field === typeField) {
          recordType = value;
        } else if (field === nameField && named[recordType]) {
          this.addName(value);
        }
        field = field + 1 === length ? 0 : field + 1;
        value = 0;
      }
      end = index + 1;
      if (byte === CLOSING_BRACKET) {
        this.section = next;
        break;
      }
    }
    this.field = field;
    this.recordType = recordType;
    this.parts.push(data.subarray(start, end));
    return end;
  }

  private addName(index: number): void {
    if (index >= this.names.length) {
      const names = new Uint8Array(Math.max(index + 1, this.names.length * 2));
      names.set(this.names);
      this.names = names;
    }
    this.names[index] = 1;
  }

  /** Copies the texts, without the values */
  private readTexts(data: Buffer, start: number): number {
    let copied = start;
    let position = start;
    for (;;) {
      const opening = data.indexOf(QUOTE, position);
      if (opening < 0) {
        if (data.includes(CLOSING_BRACKET, position)) {
          this.section = 'end';
        }
        position = data.length;
        break;
      }
      const closing = this.findClosingQuote(data, opening + 1);
      if (closing < 0) {
        break;
      }
      position = closing + 1;
      const redacted = this.redactText(data.subarray(opening, position));
      if (redacted) {
        this.parts.push(data.subarray(copied, opening), redacted);
        copied = position;
      }
    }
    this.parts.push(data.subarray(copied, position));
    return position;
  }

  private findClosingQuote(data: Buffer, start: number): number {
    let closing = data.indexOf(QUOTE, start);
    while (closing >= 0) {
      let backslashes = 0;
      while (data[closing - 1 - backslashes] === BACKSLASH) {
        backslashes++;
      }
      if (backslashes % 2 === 0) {
        return closing;
      }
      closing = data.indexOf(QUOTE, closing + 1);
    }
    return closing;
  }

  /**
   * @param literal the next text, as a JSON string
   * @returns what replaces it, or `null` when it is kept as it is
   */
  private redactText(literal: Buffer): Buffer | null {
    if (!this.names[this.textIndex++]) {
      return REDACTED_LITERAL;
    }
    const json = literal.toString();
    if (WEAK_MAP_PAIR_START.test(json)) {
      // The developer tools of Chrome read the rest of this name, to attribute the size of the value
      const pair = json.replace(WEAK_MAP_PAIR, `$1${REDACTED}$2${REDACTED}$3`);
      return pair === json ? REDACTED_LITERAL : Buffer.from(pair);
    }
    if (SECRET_IN_NAME.test(json)) {
      return REDACTED_LITERAL;
    }
    if (json.length <= MAX_NAME_LENGTH) {
      return null;
    }
    const name = JSON.parse(json) as string;
    return name.length > MAX_NAME_LENGTH ? Buffer.from(JSON.stringify(`${name.slice(0, MAX_NAME_LENGTH)}…`)) : null;
  }
}

/**
 * Writes a V8 heap snapshot of this thread without the values it holds in memory (see `HeapSnapshotRedactor`): they are never
 * written on the disk. The thread is blocked while Node.js takes the snapshot, as with `v8.writeHeapSnapshot`, but not while
 * the file is written: the snapshot is held in memory meanwhile. Only the user running OIBus can read the file (on Windows, it
 * has the permissions of its folder).
 * The file has another name until it is complete (`<name>.partial.<extension>`): when OIBus stops meanwhile, what is left cannot
 * be taken for a snapshot.
 * @throws Error when the file cannot be written, or the snapshot is not in the format expected: no file is left
 */
export const writeRedactedHeapSnapshot = async (filePath: string): Promise<void> => {
  const { dir, name, ext } = path.parse(filePath);
  const partialPath = path.join(dir, `${name}.partial${ext}`);
  try {
    await pipeline(v8.getHeapSnapshot(), new HeapSnapshotRedactor(), createWriteStream(partialPath, { mode: 0o600 }));
    await fs.rename(partialPath, filePath);
  } catch (error: unknown) {
    await fs.rm(partialPath, { force: true });
    throw error;
  }
};

import fs from 'node:fs/promises';
import path from 'node:path';

import type { OIBusRecord } from '../../shared/model/common/content.model';

import { waitFor } from './wait';

/** The folder a North File Writer of a test writes in */
export default class FileOutput {
  private readonly folder: string;

  constructor(folder: string) {
    this.folder = folder;
  }

  async list(): Promise<Array<string>> {
    return (await fs.readdir(this.folder)).sort();
  }

  read(filename: string): Promise<Buffer> {
    return fs.readFile(path.join(this.folder, filename));
  }

  /** The records of every JSON file, in the order they were written for each item */
  async readRecords<T = OIBusRecord>(): Promise<Array<T>> {
    const contents = await Promise.all((await this.list()).map(filename => this.read(filename)));
    return contents.flatMap(content => JSON.parse(content.toString('utf8')) as Array<T>);
  }

  /** Waits until the records written pass the condition, and returns them all */
  async waitForRecords<T = OIBusRecord>(expected: string, condition: (records: Array<T>) => boolean, timeout?: number): Promise<Array<T>> {
    let last: Array<T> = [];
    return await waitFor(
      async () => {
        last = await this.readRecords<T>();
        return condition(last) ? last : null;
      },
      () => `${expected}. ${last.length} record(s) in ${this.folder}, the last ones: ${JSON.stringify(last.slice(-5))}`,
      timeout
    );
  }
}

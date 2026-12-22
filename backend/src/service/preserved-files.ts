interface PreservedFile {
  filename: string;
  modifiedTime: number;
  // Only for a file to remove, see setUnremoved
  unremovedSize?: number;
}

/**
 * Files already sent by an item which preserves the files it retrieves, with their modification time when they were sent.
 * For an item which removes the files it retrieves, these are the ones it has sent but could not remove.
 * The name of a file is its path from the scanned folder. To be created for each scan, from the last value of the item.
 */
export class PreservedFiles {
  private readonly modifiedTimes = new Map<string, number>();
  private readonly unremovedSizes = new Map<string, number>();
  private readonly listedFiles = new Set<string>();

  constructor(storedValue: unknown = null) {
    if (Array.isArray(storedValue)) {
      for (const { filename, modifiedTime, unremovedSize } of storedValue as Array<PreservedFile>) {
        if (!this.modifiedTimes.has(filename)) {
          this.modifiedTimes.set(filename, modifiedTime);
          if (unremovedSize !== undefined) {
            this.unremovedSizes.set(filename, unremovedSize);
          }
        }
      }
    }
  }

  /**
   * Modification time of the file when it was sent, 0 if it was not
   */
  getModifiedTime(filename: string): number {
    return this.modifiedTimes.get(filename) ?? 0;
  }

  setModifiedTime(filename: string, modifiedTime: number): void {
    this.modifiedTimes.set(filename, modifiedTime);
    this.unremovedSizes.delete(filename);
  }

  /**
   * Remember a file which was sent, but could not be removed from its folder afterward
   */
  setUnremoved(filename: string, modifiedTime: number, size: number): void {
    this.modifiedTimes.set(filename, modifiedTime);
    this.unremovedSizes.set(filename, size);
  }

  /**
   * Whether the file only has to be removed. This is no longer the case once it has changed: it must be sent again.
   */
  isUnremoved(filename: string, modifiedTime: number | undefined, size: number): boolean {
    return modifiedTime !== undefined && this.modifiedTimes.get(filename) === modifiedTime && this.unremovedSizes.get(filename) === size;
  }

  forget(filename: string): void {
    this.modifiedTimes.delete(filename);
    this.unremovedSizes.delete(filename);
  }

  /**
   * To be called for each file found in the scanned folder, whether it matches the settings of the item or not
   */
  markAsListed(filename: string): void {
    this.listedFiles.add(filename);
  }

  /**
   * Forget the files which are no longer in the scanned folder, and return their number. To be called only when the listing
   * is complete, otherwise the files which are missing from it would be sent again.
   *
   * Nothing is forgotten when no file at all was listed: this is also what the folder of a network share which is not
   * mounted looks like. The files of the sub-folders are kept when the listing does not go through them.
   */
  forgetMissingFiles(recursive: boolean): number {
    if (this.listedFiles.size === 0) {
      return 0;
    }
    const missingFiles = [...this.modifiedTimes.keys()].filter(
      filename => !this.listedFiles.has(filename) && (recursive || !/[/\\]/.test(filename))
    );
    missingFiles.forEach(filename => this.forget(filename));
    return missingFiles.length;
  }

  toStoredValue(): Array<PreservedFile> {
    return Array.from(this.modifiedTimes, ([filename, modifiedTime]) => {
      const unremovedSize = this.unremovedSizes.get(filename);
      return unremovedSize === undefined ? { filename, modifiedTime } : { filename, modifiedTime, unremovedSize };
    });
  }
}

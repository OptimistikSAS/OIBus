/**
 * Thrown to a south when its file cannot be kept to be cached because of the file itself, not readable or with too long a name
 * (see keepQueuedFile). The others are not concerned: a south sending several ones goes on with them, without removing this one
 * from its source. The other errors, a full disk for example, concern every file.
 */
export default class FileNotKeptError extends Error {
  constructor(filePath: string, reason: string) {
    super(`Could not keep the file "${filePath}" to cache it: ${reason}`);
    this.name = 'FileNotKeptError';
  }
}

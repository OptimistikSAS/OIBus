/**
 * Thrown to a south when its file could not be read or copied to be cached (see DataStreamEngine.addContent). Only this file is
 * concerned: a south sending several ones can go on with the others, without removing this one from its source.
 */
export default class FileNotKeptError extends Error {
  constructor(filePath: string, reason: string) {
    super(`Could not keep the file "${filePath}" to cache it: ${reason}`);
    this.name = 'FileNotKeptError';
  }
}

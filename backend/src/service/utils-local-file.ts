import path from 'node:path';

// Device names Windows resolves whatever the folder and the extension ("NUL.csv" is the null device). Some versions also
// ignore the spaces before the extension
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?= *(?:\.|$))/i;

/**
 * Path, directly in the folder, where to write a file whose name comes from a remote server. The path separators of
 * every platform and the control characters are replaced with "_", as are, on Windows only, the characters and names it
 * reserves. Any other name is kept as is: it is the one the North connectors receive.
 *
 * `platformPath` is only meant for the tests of the Windows behavior.
 */
export const resolveLocalFile = (folder: string, remoteName: string, platformPath: typeof path.posix = path): string => {
  let filename = remoteName.replace(/[/\\\p{Cc}]/gu, '_');
  if (platformPath.sep === '\\') {
    filename = filename
      .replace(/[<>:"|?*]/g, '_')
      // Windows silently removes the trailing dots and spaces
      .replace(/[. ]+$/, trailing => '_'.repeat(trailing.length))
      .replace(WINDOWS_DEVICE_NAME, '_$&');
  }
  if (filename === '' || filename === '.' || filename === '..') {
    filename = filename.replaceAll('.', '_') || '_';
  }

  const localFile = platformPath.resolve(folder, filename);
  if (platformPath.dirname(localFile) !== platformPath.resolve(folder)) {
    throw new Error(`The file "${remoteName}" cannot be written in the folder "${folder}"`);
  }
  return localFile;
};

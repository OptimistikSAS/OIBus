import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';

/**
 * The published release the upgrade starts from: the latest stable one of the previous minor version. To change it, take the
 * SHA-256 digests from its page on GitHub, or from:
 *   gh release view v<version> --json assets --jq '.assets[] | "\(.name) \(.digest)"'
 */
export const PREVIOUS_VERSION = '3.9.9';
/** The archives by platform and architecture of Node.js */
const ARCHIVES: Partial<Record<string, { platform: string; sha256: string }>> = {
  'linux-x64': { platform: 'linux_x64', sha256: '22c831a3b2db04ce0c42074ba02bf54caa72c7c9388bfce3939200236067cba7' },
  'linux-arm64': { platform: 'linux_arm64', sha256: '5e88e2e02cbe78abbeef13ca67485b94e2c23b9efdcf708443de2dcec0be58fe' },
  'darwin-x64': { platform: 'macos_x64', sha256: '0f211cc0971f462a093c3970ba9d02aa55a9eaa98a34712c478635c2fb861a03' },
  'darwin-arm64': { platform: 'macos_arm64', sha256: '8ad2e8c4a8d1901578c64483e437a463f4e4b390bab87970b11e3510876a0a9f' },
  'win32-x64': { platform: 'win_x64', sha256: '23f7a30280392117d36c5d2879274938a125c2b29bb29ab7b98bedfe51dee4d0' }
};

/** The release, kept between the runs */
const CACHE_FOLDER = path.join(__dirname, '../.cache');

const digest = async (file: string): Promise<string> => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
};

const download = async (url: string, file: string): Promise<void> => {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`GET ${url} answered ${response.status}`);
  }
  await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(file));
};

/**
 * Downloads the previous release from GitHub, checks the digest of its archive and extracts it, once: it is kept for the next
 * runs.
 * @returns the command starting it
 */
export const installPreviousRelease = async (): Promise<Array<string>> => {
  const archive = ARCHIVES[`${process.platform}-${process.arch}`];
  if (!archive) {
    throw new Error(`No OIBus ${PREVIOUS_VERSION} for ${process.platform}-${process.arch}`);
  }
  const name = `oibus-${archive.platform}-v${PREVIOUS_VERSION}`;
  const folder = path.join(CACHE_FOLDER, name);
  if (!existsSync(folder)) {
    const file = `${folder}.zip`;
    // Renamed once complete: an interrupted run leaves nothing the next one would take for the release
    const extracted = `${folder}.tmp`;
    await fs.rm(extracted, { recursive: true, force: true });
    await fs.mkdir(extracted, { recursive: true });
    await download(`https://github.com/OptimistikSAS/OIBus/releases/download/v${PREVIOUS_VERSION}/${name}.zip`, file);
    const downloaded = await digest(file);
    if (downloaded !== archive.sha256) {
      throw new Error(`The SHA-256 digest of ${file} is ${downloaded} instead of ${archive.sha256}`);
    }
    // The tar of Windows extracts zip archives, not the one of Linux
    await (process.platform === 'win32'
      ? promisify(execFile)('tar', ['-xf', file, '-C', extracted])
      : promisify(execFile)('unzip', ['-q', file, '-d', extracted]));
    await fs.rm(file);
    await fs.rename(extracted, folder);
  }
  return [path.join(folder, 'binaries', process.platform === 'win32' ? 'oibus.exe' : 'oibus')];
};

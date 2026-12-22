import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type Stream from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { CronTime } from 'cron';
import cronstrue from 'cronstrue';
import { DateTime } from 'luxon';
import csv from 'papaparse';
import yauzl from 'yauzl';
import yazl from 'yazl';

import type { EngineSettingsDTO, OIBusInfo } from '../../shared/model/api/engine.model';
import type { HistoryQueryItemDTO } from '../../shared/model/api/history-query.model';
import type { SouthConnectorItemDTO } from '../../shared/model/api/south-connector.model';
import type { CsvCharacter, DateTimeType, Instant, Interval, Timezone } from '../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { OIBusSouthType, SouthConnectorManifest } from '../../shared/model/connector/south-manifest.model';
import { IOT_FAMILY_SOUTH_TYPES, SOUTH_SINGLE_ITEMS } from '../../shared/model/connector/south-manifest.model';
import type { SouthFolderScannerItemSettings, SouthItemSettings } from '../../shared/model/connector/south-settings.model';
import { getAllowedAddressFamily } from '../../shared/model/domain/engine.model';
import { toCachingCsvCell } from '../../shared/model/domain/south-caching.model';
import type { SouthHistoryRecoveryStrategy } from '../../shared/model/domain/south-connector.model';
import type { ValidatedCronExpression } from '../../shared/model/internal/scan-mode.model';

import type { CacheMetadataSource } from '../model/engine.model';
import { OIBusError } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import type { OIBusInitConfig } from '../model/oibus-init-config.model';
import type { ScanMode } from '../model/scan-mode.model';
import type { SouthConnectorItemEntity, SouthItemGroupEntity, SouthItemGroupEntityLight } from '../model/south-connector.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type { PreservedFiles } from './preserved-files';

/**
 * The options of a command line: `--name value`, `--name=value`, or `--name` alone, which is `true`. The argument after an
 * option is its value unless it is another option. The other arguments are left out, and so is everything after `--`.
 * @throws Error when an option is given more than once: which one counts would be a guess
 */
export const parseCommandLineOptions = (args: Array<string>): Map<string, string | true> => {
  const options = new Map<string, string | true>();
  for (let index = 0; index < args.length && args[index] !== '--'; index++) {
    const argument = args[index];
    if (!argument.startsWith('--')) {
      continue;
    }
    const separator = argument.indexOf('=');
    const name = argument.slice(2, separator === -1 ? undefined : separator);
    if (options.has(name)) {
      throw new Error(`Option --${name} is given more than once`);
    }
    if (separator !== -1) {
      options.set(name, argument.slice(separator + 1));
    } else if (index + 1 < args.length && !args[index + 1].startsWith('--')) {
      options.set(name, args[index + 1]);
      index++;
    } else {
      options.set(name, true);
    }
  }
  return options;
};

const TRUE_VALUES = ['true', '1', 'yes', 'y'];
const FALSE_VALUES = ['false', '0', 'no', 'n'];

/**
 * Whether a command line option is on: given alone or with `true`, `1`, `yes` or `y`, off when not given or with `false`,
 * `0`, `no` or `n`
 * @throws Error for another value: reading it as on or off would be a guess, and some options turn a protection off
 */
export const readBooleanOption = (options: Map<string, string | true>, name: string): boolean => {
  const value = options.get(name);
  if (value === undefined || value === true) {
    return value === true;
  }
  if (TRUE_VALUES.includes(value.toLowerCase())) {
    return true;
  }
  if (FALSE_VALUES.includes(value.toLowerCase())) {
    return false;
  }
  throw new Error(`Option --${name} must be true or false, not "${value}"`);
};

/**
 * The options OIBus is started with (the launcher adds `--launcherVersion`)
 * @throws Error when an option is given more than once, or a boolean one with another value than true or false
 */
export const getCommandLineArguments = () => {
  const options = parseCommandLineOptions(process.argv.slice(2));
  console.info(`OIBus starting with the following arguments: ${JSON.stringify(Object.fromEntries(options))}`);
  const textOption = (name: string, defaultValue: string): string => {
    const value = options.get(name);
    return typeof value === 'string' ? value : defaultValue;
  };
  return {
    configFile: path.resolve(textOption('config', './')),
    version: readBooleanOption(options, 'version'),
    ignoreIpFilters: readBooleanOption(options, 'ignoreIpFilters'),
    ignoreRemoteUpdate: readBooleanOption(options, 'ignoreRemoteUpdate'),
    launcherVersion: textOption('launcherVersion', '3.4.0'),
    /**
     * Writes the init file of a new OIBus in the data folder and stops, for the installers: the init file given, or the
     * template when the option is given alone (see `prepareInitFile`). Null to start OIBus.
     */
    prepareInit: options.get('prepareInit') ?? null
  };
};

const readSecretOrEnv = (fileEnvVar: string, directEnvVar: string): string | undefined => {
  const filePath = process.env[fileEnvVar];
  if (filePath) {
    try {
      return readFileSync(filePath, 'utf8').trim();
    } catch (err) {
      console.warn(`Failed to read secret from ${filePath}: ${(err as Error).message}`);
    }
  }
  return process.env[directEnvVar] || undefined;
};

/**
 * The options of a new OIBus given by environment variables: by the environment of a Docker container without init file,
 * and by an installer preparing the init file (`--prepareInit`), which writes them in it.
 * ADMIN_USERNAME_FILE/ADMIN_PASSWORD_FILE are read before ADMIN_USERNAME/ADMIN_PASSWORD.
 */
export const readInitConfig = (): OIBusInitConfig => {
  const portEnv = process.env.DEFAULT_PORT;
  const parsedPort = portEnv ? parseInt(portEnv, 10) : NaN;
  const httpsEnv = process.env.DEFAULT_HTTPS?.trim().toLowerCase();
  return {
    engineName: process.env.ENGINE_NAME || undefined,
    adminUsername: readSecretOrEnv('ADMIN_USERNAME_FILE', 'ADMIN_USERNAME'),
    adminPassword: readSecretOrEnv('ADMIN_PASSWORD_FILE', 'ADMIN_PASSWORD'),
    port: Number.isNaN(parsedPort) ? undefined : parsedPort,
    https: httpsEnv === 'true' ? true : httpsEnv === 'false' ? false : undefined
  };
};

/**
 * Method to return a delayed promise.
 */
export const delay = (timeout: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, timeout);
  });

/**
 * Compute a list of intervals from a start, end, and maxInterval.
 * When strategy is 'newest', the returned array is reversed so the most recent interval is queried first.
 * numberOfIntervalsDone reflects how many intervals (counting from the oldest side) are already covered by the cache.
 */
export const generateIntervals = (
  trackedInstant: Instant,
  endInstant: Instant,
  maxNumberOfSecondsInInterval: number,
  strategy: SouthHistoryRecoveryStrategy = 'oldest'
): Array<Interval> => {
  const startTime = DateTime.fromISO(trackedInstant);
  const endTime = DateTime.fromISO(endInstant);
  const originalInterval = endTime.toMillis() - startTime.toMillis();

  if (maxNumberOfSecondsInInterval <= 0 || originalInterval <= 0) {
    return [{ start: trackedInstant, end: endInstant }];
  }

  const intervalLists: Array<Interval> = [];
  const intervalDuration = maxNumberOfSecondsInInterval * 1000;
  const numberOfIntervals = Math.ceil(originalInterval / intervalDuration);

  const currentStart = startTime.toMillis();
  for (let i = 0; i < numberOfIntervals; i += 1) {
    const newStartTime = DateTime.fromMillis(currentStart + intervalDuration * i);
    const newEndTime = DateTime.fromMillis(currentStart + intervalDuration * (i + 1));

    if (newEndTime > endTime) {
      // Last interval: adjust end to endTime
      intervalLists.push({
        start: newStartTime.toUTC().toISO() as Instant,
        end: endTime.toUTC().toISO() as Instant
      });
    } else {
      intervalLists.push({
        start: newStartTime.toUTC().toISO() as Instant,
        end: newEndTime.toUTC().toISO() as Instant
      });
    }
  }

  if (strategy === 'newest') {
    intervalLists.reverse();
  }

  return intervalLists;
};

/**
 * Create a folder if it does not exist
 */
export const createFolder = async (folder: string): Promise<void> => {
  const folderPath = path.resolve(folder);
  try {
    await fs.stat(folderPath);
  } catch {
    await fs.mkdir(folderPath, { recursive: true });
  }
};

/**
 * Removes a folder named after a connector or a history query, with its content, if it exists. Its name must be the one of
 * a folder right inside its parent: another one is refused, as it would remove something else.
 */
export const deleteEntityFolder = async (parentFolder: string, name: string): Promise<void> => {
  const folder = path.join(parentFolder, name);
  if (path.dirname(path.resolve(folder)) !== path.resolve(parentFolder)) {
    throw new Error(`"${name}" is not the name of a folder of "${parentFolder}"`);
  }
  await fs.rm(folder, { recursive: true, force: true });
};

/**
 * Extracts every entry of a zip archive into the output folder. yauzl rejects the archive if an entry name is absolute or
 * contains `..`, so nothing can be written outside the output folder.
 */
export const unzip = async (input: string, output: string): Promise<void> => {
  const zip = await yauzl.openPromise(input);
  for await (const entry of zip.eachEntry()) {
    const target = path.join(output, entry.fileName);
    if (entry.fileName.endsWith('/')) {
      await fs.mkdir(target, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(target));
  }
};

/**
 * Makes a file executable by everyone (mode 0o755) on Linux and macOS. Windows has no such permission.
 */
export const makeExecutable = async (filePath: string): Promise<void> => {
  if (process.platform === 'win32') return;
  await fs.chmod(filePath, 0o755);
};

/**
 * The SHA-256 digest of a file, in lower case hexadecimal, read as a stream (an update archive is too big to be read at once)
 */
export const getFileSha256 = async (filePath: string): Promise<string> => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
};

/**
 * Zips (deflate) a single file, stored in the archive under the given entry name.
 */
export const zipFile = (input: string, entryName: string, output: string): Promise<void> => {
  const zip = new yazl.ZipFile();
  zip.addFile(input, entryName);
  zip.end();
  return pipeline(zip.outputStream, createWriteStream(output));
};

/**
 * Check if a file exists in async way
 */
/**
 * Creates an empty file only its owner can read and write, when it does not exist yet. SQLite uses an empty file as a new
 * database, keeping its permissions (and giving them to its journal files): the databases holding secrets are created
 * private. The permissions of an existing file are left as they are, the administrator being free to change them.
 * Windows ignores these modes, the access to the data folder being controlled by its ACLs.
 */
export const createOwnerOnlyFile = async (filePath: string): Promise<void> => {
  try {
    await fs.writeFile(filePath, '', { flag: 'wx', mode: 0o600 });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
};

export const filesExists = async (filePath: string): Promise<boolean> => {
  try {
    await fs.stat(filePath);
  } catch {
    return false;
  }
  return true;
};

const CHARACTER_SET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const RANDOM_LENGTH = 16;

/**
 * Generate a random identifier, with a cryptographically secure generator: some identifiers act as secrets (the
 * activation code of the OIAnalytics registration for example)
 */
export const generateRandomId = (size = RANDOM_LENGTH): string => {
  let randomId = '';
  for (let i = 0; i < size; i += 1) {
    randomId += CHARACTER_SET[randomInt(CHARACTER_SET.length)];
  }
  return randomId;
};

/**
 * Get all occurrences of a substring with a value
 */
const getOccurrences = (
  str: string,
  keyword: string,
  value: string | number | DateTime
): Array<{ index: number; value: string | number | DateTime }> => {
  const occurrences = [];
  let occurrenceIndex = str.indexOf(keyword, 0);
  while (occurrenceIndex > -1) {
    occurrences.push({
      index: occurrenceIndex,
      value
    });
    occurrenceIndex = str.indexOf(keyword, occurrenceIndex + 1);
  }
  return occurrences;
};

/**
 * Generate replacements parameters
 */
export const generateReplacementParameters = (
  query: string,
  startTime: string | number | DateTime,
  endTime: string | number | DateTime
) => {
  const startTimeOccurrences = getOccurrences(query, '@StartTime', startTime);
  const endTimeOccurrences = getOccurrences(query, '@EndTime', endTime);
  const occurrences = startTimeOccurrences.concat(endTimeOccurrences);
  occurrences.sort((a, b) => a.index - b.index);
  return occurrences.map(occurrence => occurrence.value);
};

/**
 * How a user-written history query uses the @StartTime / @EndTime variables
 */
export interface QueryTimeVariablesUsage {
  usesStartTime: boolean;
  usesEndTime: boolean;
  // The query shifts a variable itself (e.g. "@StartTime - INTERVAL 1 HOUR"), so each sub-interval re-reads the end of the previous one
  hasInlineOffset: boolean;
}

const INLINE_OFFSET_PATTERNS: Array<RegExp> = [
  // Arithmetic right after a variable, optionally cast: "@StartTime - INTERVAL 1 HOUR", "@StartTime::timestamp + 3600"
  /@(?:StartTime|EndTime)\b(?:\s*::\s*\w+)?\s*[-+]/,
  // Date functions wrapping a variable: "DATEADD(hour, -1, @StartTime)", "DATE_SUB(@StartTime, INTERVAL 1 HOUR)"
  /\b(?:DATEADD|DATE_ADD|DATE_SUB|ADDDATE|SUBDATE|TIMESTAMPADD|DATETIME_ADD|DATETIME_SUB)\s*\([^()]*@(?:StartTime|EndTime)\b/i,
  // REST inline offset: "@StartTime.add(-1, 'day')"
  /@(?:StartTime|EndTime)\.add\(/
];

/**
 * Remove the comments (-- until the end of the line, and block comments) of an SQL query, leaving the quoted strings and
 * identifiers untouched. A commented @StartTime / @EndTime is still replaced by the connectors but is not part of the
 * actual query, so it must not count as a time bound.
 */
export const stripSqlComments = (query: string): string => {
  let result = '';
  let index = 0;
  while (index < query.length) {
    const char = query[index];
    if (char === "'" || char === '"' || char === '`') {
      // Copy the quoted section as is. A doubled quote is an escaped quote and does not close the section
      let end = index + 1;
      while (end < query.length) {
        if (query[end] === char) {
          if (query[end + 1] !== char) break;
          end++;
        }
        end++;
      }
      result += query.slice(index, end + 1);
      index = end + 1;
    } else if (char === '-' && query[index + 1] === '-') {
      const end = query.indexOf('\n', index);
      index = end === -1 ? query.length : end;
    } else if (char === '/' && query[index + 1] === '*') {
      const end = query.indexOf('*/', index + 2);
      index = end === -1 ? query.length : end + 2;
      result += ' ';
    } else {
      result += char;
      index++;
    }
  }
  return result;
};

/**
 * Detect which time variables a text (query, request parameters...) uses
 */
export const getQueryTimeVariablesUsage = (text: string): QueryTimeVariablesUsage => ({
  usesStartTime: /@StartTime\b/.test(text),
  usesEndTime: /@EndTime\b/.test(text),
  hasInlineOffset: INLINE_OFFSET_PATTERNS.some(pattern => pattern.test(text))
});

/**
 * Same as getQueryTimeVariablesUsage, for an SQL query (comments are ignored)
 */
export const getSqlQueryTimeVariablesUsage = (query: string): QueryTimeVariablesUsage =>
  getQueryTimeVariablesUsage(stripSqlComments(query));

/**
 * Extracts and validates the `query` a SQL-family Configuration Workflow's `discoveryScope` carries -
 * a dedicated metadata query (see `SouthConfigurationDiscovery.discover()`'s own doc comment), run
 * as-is with no `@StartTime`/`@EndTime` substitution since it's independent of any item's own data
 * query. Shared by every SQL-family connector's `discover()` so the validation (and its error message)
 * stays identical across all of them.
 */
export const extractDiscoveryQuery = (scope: Record<string, unknown>): string => {
  const query = scope.query;
  if (typeof query !== 'string' || !query.trim()) {
    throw new Error('Configuration workflow discoveryScope.query is required and must be a non-empty string');
  }
  return query;
};

export const convertDelimiter = (delimiter: CsvCharacter): string => {
  switch (delimiter) {
    case 'COLON':
      return ':';
    case 'COMMA':
      return ',';
    case 'DOT':
      return '.';
    case 'SLASH':
      return '/';
    case 'PIPE':
      return '|';
    case 'SEMI_COLON':
      return ';';
    case 'TAB':
      return '\t';
  }
};

/**
 * Parses an imported CSV file of items with the delimiter entered by the user, and throws when the file uses another
 * delimiter:
 * - the entered delimiter cannot be a delimiter (papaparse then falls back to another one)
 * - the header is a single column with the entered delimiter, but several with the delimiter papaparse detects (comma,
 *   semicolon, tab or pipe). A single column file, or a file using a delimiter papaparse cannot detect, is accepted.
 */
export const parseCsvImport = (fileContent: string, delimiter: string): Array<Record<string, string>> => {
  const csvContent = csv.parse<Record<string, string>>(fileContent, { header: true, delimiter, skipEmptyLines: true });
  if (csvContent.meta.delimiter !== delimiter || csvContent.meta.fields?.length === 1) {
    const detected = csv.parse(fileContent, { preview: 1 });
    const fileDelimiter = detected.errors.some(error => error.code === 'UndetectableDelimiter')
      ? csvContent.meta.delimiter
      : detected.meta.delimiter;
    if (fileDelimiter !== delimiter) {
      throw new OIBusValidationError(`The entered delimiter "${delimiter}" does not correspond to the file delimiter "${fileDelimiter}"`);
    }
  }
  return csvContent.data;
};

export const convertQuoteChar = (quoteChar: 'DOUBLE_QUOTE' | 'SINGLE_QUOTE' | 'NONE'): string => {
  switch (quoteChar) {
    case 'DOUBLE_QUOTE':
      return '"';
    case 'SINGLE_QUOTE':
      return "'";
    case 'NONE':
      return '';
  }
};

export const convertEscapeChar = (escapeChar: 'BACKSLASH' | 'DOUBLE_QUOTE'): string => {
  switch (escapeChar) {
    case 'BACKSLASH':
      return '\\';
    case 'DOUBLE_QUOTE':
      return '"';
  }
};

export const convertNewline = (newline: 'DEFAULT' | 'CRLF' | 'LF' | 'CR'): string => {
  switch (newline) {
    case 'CRLF':
      return '\r\n';
    case 'LF':
      return '\n';
    case 'CR':
      return '\r';
    case 'DEFAULT':
      return '';
  }
};

/**
 * Substitute the filename placeholders supported by the file output transformers (record-list-to-file,
 * file-to-file): `@CurrentDate` (when the transform runs) and, when the content came from a bounded
 * history query, `@QueryStartTime`/`@QueryEndTime` (the queried window). The latter two are left
 * empty for content that isn't bound to a time window (subscriptions, direct queries, other sources).
 * `@SourceFilename` and `@SourceExtension` are the name (without extension) and the extension (with its dot) of the
 * transformed file, empty for other content. Each variable may be used several times.
 */
export const applyFilenameVariables = (filename: string, source: CacheMetadataSource, sourceFilename: string | null = null): string => {
  const formatQueryBound = (instant: Instant | null | undefined): string =>
    instant ? DateTime.fromISO(instant).toUTC().toFormat('yyyy_MM_dd_HH_mm_ss_SSS') : '';
  // Only meaningful when the batch is unambiguously about one item (e.g. a SQL-like south, which
  // always queries a single item at a time) — a batch spanning several items has no single name to
  // substitute, so it's left empty rather than misleadingly naming the file after just one of them.
  const itemName = source.source === 'south' && source.items.length === 1 ? source.items[0].name : '';

  return filename
    .replaceAll('@CurrentDate', DateTime.now().toUTC().toFormat('yyyy_MM_dd_HH_mm_ss_SSS'))
    .replaceAll('@QueryStartTime', source.source === 'south' ? formatQueryBound(source.queryStartTime) : '')
    .replaceAll('@QueryEndTime', source.source === 'south' ? formatQueryBound(source.queryEndTime) : '')
    .replaceAll('@ConnectorName', source.source === 'south' ? source.southName : '')
    .replaceAll('@ItemName', itemName)
    .replaceAll('@SourceFilename', sourceFilename ? path.parse(sourceFilename).name : '')
    .replaceAll('@SourceExtension', sourceFilename ? path.parse(sourceFilename).ext : '');
};

/**
 * Log the executed query with replacements values for query variables
 */
export const logQuery = (
  query: string,
  startTime: string | number,
  endTime: string | number,
  logger: ILogger,
  logCtx: Record<string, string> = {}
): void => {
  const startTimeLog = query.indexOf('@StartTime') !== -1 ? `@StartTime = ${startTime}` : '';
  const endTimeLog = query.indexOf('@EndTime') !== -1 ? `@EndTime = ${endTime}` : '';
  let log = `Sending "${query}"`;
  if (startTimeLog || endTimeLog) {
    log += ` with`;
  }
  if (startTimeLog) {
    log += ` ${startTimeLog}`;
  }
  if (endTimeLog) {
    log += ` ${endTimeLog}`;
  }
  logger.info(logCtx, log);
};

const ISO_WITH_OFFSET_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Parse the usual form of an ISO string (full date and time, with "Z" or an explicit offset) without Luxon, which
 * dominates the conversion of large contents. The result is always the one Luxon gives.
 *
 * Returns null for anything else (no offset, invalid value, other ISO forms...): the caller must then use Luxon, which
 * decides what the string means and whether it is valid.
 */
const parseIsoWithOffset = (value: string): number | null => {
  const match = ISO_WITH_OFFSET_REGEX.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  // Date.UTC reads the years 0 to 99 as 1900 to 1999
  if (year < 100 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
  if (day > 28 && day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  // Same computation as Luxon: truncating the digits instead would not always give the same millisecond
  const millisecond = match[7] ? Math.floor(parseFloat(`0.${match[7]}`) * 1000) : 0;
  const timestamp = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  if (!match[8]) return timestamp;
  const offsetHour = Number(match[9]);
  const offsetMinute = Number(match[10]);
  if (offsetHour > 23 || offsetMinute > 59) return null;
  const offset = (offsetHour * 60 + offsetMinute) * 60_000;
  return match[8] === '-' ? timestamp + offset : timestamp - offset;
};

/** Same result as `DateTime.fromISO(instant).toMillis()` */
const isoToMillis = (instant: string): number => parseIsoWithOffset(instant) ?? DateTime.fromISO(instant).toMillis();

/** Same result as `DateTime.fromISO(instant, { zone: timezone })` */
const isoToDateTime = (instant: string, timezone: Timezone | undefined): DateTime => {
  const timestamp = parseIsoWithOffset(instant);
  return timestamp === null ? DateTime.fromISO(instant, { zone: timezone }) : DateTime.fromMillis(timestamp, { zone: timezone });
};

export const formatInstant = (
  instant: Instant | undefined,
  options: { type: DateTimeType; timezone?: Timezone; format?: string; locale?: string }
): string | number => {
  if (!instant) return '';
  switch (options.type) {
    case 'unix-epoch':
      return Math.floor(isoToMillis(instant) / 1000);
    case 'unix-epoch-ms':
      return isoToMillis(instant);
    case 'string':
      return isoToDateTime(instant, options.timezone).toFormat(options.format!, {
        locale: options.locale
      });
    case 'iso-string':
      return instant;
    case 'date':
      return isoToDateTime(instant, options.timezone).toFormat('yyyy-MM-dd');
    case 'small-date-time':
      return isoToDateTime(instant, options.timezone).toFormat('yyyy-MM-dd HH:mm:ss');
    case 'date-time':
    case 'date-time-2':
    case 'timestamp':
      return isoToDateTime(instant, options.timezone).toFormat('yyyy-MM-dd HH:mm:ss.SSS');
    case 'date-time-offset':
    case 'timestamptz':
    default:
      return instant;
  }
};

export const convertDateTimeToInstant = (
  dateTime: string | number | Date | null,
  options: { type?: DateTimeType; timezone?: Timezone; format?: string; locale?: string }
): Instant => {
  if (!dateTime) return '';
  // Without a type, the value must be an ISO string: normalized like the typed cases (UTC, milliseconds)
  if (!options.type) {
    const timestamp = typeof dateTime === 'string' ? isoToMillis(dateTime) : NaN;
    if (!Number.isNaN(timestamp)) {
      return new Date(timestamp).toISOString();
    }
    throw new Error(`The value must be a valid ISO string if no type is provided: "${dateTime}"`);
  }

  const { type, timezone, format, locale } = options;

  try {
    switch (type) {
      case 'unix-epoch': {
        const epochSeconds = typeof dateTime === 'string' ? parseInt(dateTime, 10) : dateTime;
        if (typeof epochSeconds !== 'number' || isNaN(epochSeconds)) {
          throw new Error(`The value must be a number or numeric string for type "unix-epoch": "${dateTime}"`);
        }
        return DateTime.fromMillis(epochSeconds * 1000)
          .toUTC()
          .toISO()!;
      }
      case 'unix-epoch-ms': {
        const epochMillis = typeof dateTime === 'string' ? parseInt(dateTime, 10) : dateTime;
        if (typeof epochMillis !== 'number' || isNaN(epochMillis)) {
          throw new Error(`The value must be a number or numeric string for type "unix-epoch-ms": "${dateTime}"`);
        }
        return DateTime.fromMillis(epochMillis).toUTC().toISO()!;
      }
      case 'iso-string': {
        if (typeof dateTime !== 'string') {
          throw new Error(`The value must be a string for type "iso-string": "${dateTime}"`);
        }
        const timestamp = parseIsoWithOffset(dateTime);
        return timestamp === null ? DateTime.fromISO(dateTime).toUTC().toISO()! : new Date(timestamp).toISOString();
      }
      case 'string': {
        if (typeof dateTime !== 'string' || !format || !timezone) {
          throw new Error(`The value must be a string and format must be provided for type "string": "${dateTime}"`);
        }
        return DateTime.fromFormat(dateTime, format, { zone: timezone, locale }).toUTC().toISO()!;
      }
      case 'date':
      case 'small-date-time':
      case 'date-time':
      case 'date-time-2': {
        if (!(dateTime instanceof Date) || !timezone) {
          throw new Error(`The value must be a Date object for type "${type}": "${dateTime}"`);
        }
        return DateTime.fromJSDate(dateTime).toUTC().setZone(timezone, { keepLocalTime: true }).toUTC().toISO()!;
      }
      case 'date-time-offset':
      case 'timestamp':
      case 'timestamptz': {
        if (!(dateTime instanceof Date)) {
          throw new Error(`The value must be a Date object for type "${type}": "${dateTime}"`);
        }
        return DateTime.fromJSDate(dateTime).toUTC().toISO()!;
      }
      default:
        throw new Error(`Unsupported DateTimeType: "${type}"`);
    }
  } catch (error) {
    throw new Error(`Failed to convert "${dateTime}" to Instant for type "${type}": ${(error as Error).message}`);
  }
};

export const convertDateTime = (
  dateTime: string | number | Date,
  input: { type: DateTimeType; timezone?: string; format?: string; locale?: string },
  output: { type: DateTimeType; timezone?: string; format?: string; locale?: string }
) => {
  const instant: Instant = convertDateTimeToInstant(dateTime, input);
  return formatInstant(instant, output);
};

export const formatQueryParams = (
  startTime: string | number,
  endTime: string | number,
  queryParams: Array<{
    key: string;
    value: string;
  }>
): Record<string, string | number | Array<string | number>> => {
  const params: Record<string, string | number | Array<string | number>> = {};

  for (const queryParam of queryParams) {
    let value;
    switch (queryParam.value) {
      case '@StartTime':
        value = startTime;
        break;
      case '@EndTime':
        value = endTime;
        break;
      default:
        value = queryParam.value;
    }

    const existingValue = params[queryParam.key];
    if (existingValue === undefined) {
      params[queryParam.key] = value;
    } else if (Array.isArray(existingValue)) {
      existingValue.push(value);
    } else {
      params[queryParam.key] = [existingValue, value];
    }
  }

  return params;
};

let runningUser: string | null = null;

/**
 * The account OIBus runs under, read once. On Windows, the name alone does not tell a virtual account or LocalSystem
 * from a user: the kind comes from the SID `whoami /user` gives (`S-1-5-18` for LocalSystem, `S-1-5-80-…` for a virtual
 * account), the name from `os.userInfo()`. Not the name `whoami` prints, which is localized (`autorite nt\système`) and
 * in the code page of the console. Elsewhere, the user name, or `uid <id>` for an id without user (an arbitrary
 * `runAsUser` of Kubernetes).
 */
export const getRunningUser = (): string => {
  if (runningUser !== null) {
    return runningUser;
  }
  if (process.platform === 'win32') {
    const username = os.userInfo().username;
    let sid = '';
    try {
      sid =
        /S-1-5-[\d-]+/.exec(
          execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'latin1', windowsHide: true, timeout: 5000 })
        )?.[0] ?? '';
    } catch {
      // the user name alone
    }
    if (sid === 'S-1-5-18') {
      runningUser = 'nt authority\\system';
    } else if (sid.startsWith('S-1-5-80-')) {
      runningUser = `nt service\\${username.toLowerCase()}`;
    } else {
      runningUser = username;
    }
  } else {
    try {
      runningUser = os.userInfo().username;
    } catch {
      runningUser = `uid ${process.getuid!()}`;
    }
  }
  return runningUser;
};

/**
 * Forgets the account read by `getRunningUser`, for the tests
 */
export const resetRunningUser = (): void => {
  runningUser = null;
};

export const getOIBusInfo = (
  oibusSettings: Omit<EngineSettingsDTO, 'createdBy' | 'updatedBy'>,
  ignoreIpFilters = false,
  ignoreRemoteUpdate = false
): OIBusInfo => {
  return {
    dataDirectory: process.cwd(),
    binaryDirectory: process.execPath,
    processId: process.pid.toString(),
    hostname: os.hostname(),
    runningUser: getRunningUser(),
    operatingSystem: `${os.type()} ${os.release()}`,
    architecture: process.arch,
    version: oibusSettings.version,
    launcherVersion: oibusSettings.launcherVersion,
    oibusId: oibusSettings.id,
    oibusName: oibusSettings.general.name,
    platform: getCurrentPlatform(),
    ignoreIpFilters,
    ignoreRemoteUpdate
  };
};

export const getPlatformFromOsType = (osType: string): string => {
  switch (osType) {
    case 'Linux':
      return 'linux';
    case 'Darwin':
      return 'macos';
    case 'Windows_NT':
      return 'windows';
    default:
      return 'unknown';
  }
};

/**
 * Returns the normalized platform of the running process.
 * Uses os.type() so the value matches OIBusInfo.platform consumed by the frontend.
 */
export const getCurrentPlatform = (): string => getPlatformFromOsType(os.type());

/**
 * The first tick of a cron expression strictly after the given instant, in the timezone of the system (as the cron jobs
 * of the engine). Throws when the expression is invalid.
 */
export const nextCronTick = (cron: string, after: DateTime): DateTime =>
  // cron reads the fields in the zone of the instant it is given: an instant in UTC would move the ticks by the offset
  new CronTime(cron).getNextDateFrom(after.toLocal());

/**
 * Validates a cron expression and returns the next 3 executions and a human-readable form.
 * Next executions are in UTC.
 */
export const validateCronExpression = (cron: string): ValidatedCronExpression => {
  const response: ValidatedCronExpression = {
    isValid: true,
    nextExecutions: [],
    humanReadableForm: '',
    errorMessage: ''
  };

  // source for non-standard characters: https://en.wikipedia.org/wiki/Cron#Non-standard_characters
  const nonStandardCharacters = ['L', 'W', '#', '?', 'H'];

  // we limit the number of fields to 6 because the
  // backend does not support quartz cron (7th part would be years), so we show an error
  if (cron.split(' ').filter(Boolean).length >= 7) {
    return {
      isValid: false,
      errorMessage: 'Cron Expression: Too many fields. Only seconds, minutes, hours, day of month, month and day of week are supported.',
      nextExecutions: [],
      humanReadableForm: ''
    };
  }
  // backend does not support these characters
  const badCharacters = nonStandardCharacters.filter(c => cron.includes(c));
  if (badCharacters.length > 0) {
    return {
      isValid: false,
      errorMessage: `Cron Expression: Non-standard characters: ${badCharacters.join(', ')}`,
      nextExecutions: [],
      humanReadableForm: ''
    };
  }

  try {
    // cronstrue throws an error if the cron is invalid
    // this error is more user-friendly
    response.humanReadableForm = cronstrue.toString(cron, {
      verbose: true,
      use24HourTimeFormat: true
    });

    // but cronstrue is not enough to validate the cron: parse it as the scheduler of the engine (cron) does, which also
    // gives the next executions
    response.nextExecutions = new CronTime(cron).sendAt(3).map(date => date.toUTC().toISO() as Instant);
  } catch (error: unknown) {
    // cron throws an error
    if (error && typeof error === 'object' && (error as Error).message) {
      // For a date that never comes (February 30th), cron's message goes on with a request to report it: keep the reason
      const message = (error as Error).message.split('\n')[0].replace(/^Something went wrong\. /, '');
      return {
        isValid: false,
        errorMessage: `Cron Expression: ${message}`,
        nextExecutions: [],
        humanReadableForm: ''
      };
    }

    // cronstrue throws a string
    if (typeof error === 'string') {
      // remove the "Error: " prefix
      const string = error.replace(/^Error: /, '');
      const errorMessage = `Cron Expression: ${string.charAt(0).toUpperCase() + string.slice(1)}`;
      return {
        isValid: false,
        errorMessage,
        nextExecutions: [],
        humanReadableForm: ''
      };
    }

    return {
      isValid: false,
      errorMessage: 'Cron Expression: Invalid',
      nextExecutions: [],
      humanReadableForm: ''
    };
  }

  return response;
};

export const checkScanMode = (scanModes: Array<ScanMode>, scanModeId: string | null, scanModeName: string | null): ScanMode => {
  if (!scanModeId && !scanModeName) {
    throw new OIBusValidationError(`Scan mode not specified`);
  }

  const scanMode = scanModeId
    ? scanModes.find(element => element.id === scanModeId)
    : scanModes.find(element => element.name === scanModeName);
  if (!scanMode) {
    throw new NotFoundError(`Scan mode "${scanModeName}" not found`);
  }
  return scanMode;
};

export const checkGroups = (
  groups: Array<SouthItemGroupEntity>,
  groupId: string | null,
  groupName: string | null
): SouthItemGroupEntityLight => {
  if (!groupId && !groupName) {
    throw new OIBusValidationError(`Group not specified`);
  }

  if (groupId?.startsWith('temp_')) {
    return {
      id: groupId
    } as SouthItemGroupEntityLight;
  }

  const group = groupId ? groups.find(element => element.id === groupId) : groups.find(element => element.name === groupName);
  if (!group) {
    // Name the group the way it was looked up: by its id when one is given, by its name otherwise
    throw new NotFoundError(`Group "${groupId || groupName}" not found`);
  }
  return group;
};

/** The columns of the history settings of the items of a south connector reading a history, in its CSV file */
export const ITEM_HISTORY_CSV_COLUMNS = [
  'maxReadInterval',
  'readDelay',
  'startTimeOffset',
  'endTimeOffset',
  'recoveryStrategy',
  'emptyIntervalStrategy'
] as const;

/**
 * The column of the caching settings of the items of an IoT-family south connector, in its CSV file: a JSON object (see
 * `toCachingCsvCell`)
 */
export const ITEM_CACHING_CSV_COLUMN = 'caching';

/**
 * The CSV file of items. The items of a south connector have their scan mode and group, then their history settings when
 * the connector reads a history (`southColumns.history`) and their caching settings when it caches values
 * (`southColumns.caching`). An item of a group is read with the scan mode, history settings and caching settings of the
 * group: they are the ones written, so that importing the file creates the group with them, with the threshold, range low
 * and range high of the item where it overrides the group's. The items of a history query (`southColumns` null) have none
 * of these columns.
 */
export const itemToFlattenedCSV = (
  items: Array<SouthConnectorItemDTO | HistoryQueryItemDTO>,
  delimiter: string,
  itemSettingsSchema: OIBusObjectAttribute,
  southColumns: { history: boolean; caching: boolean } | null = null
): string => {
  const columns: Set<string> = new Set<string>(['name', 'description', 'enabled']);
  if (southColumns) {
    columns.add('scanMode');
    columns.add('group');
    if (southColumns.history) ITEM_HISTORY_CSV_COLUMNS.forEach(column => columns.add(column));
    if (southColumns.caching) columns.add(ITEM_CACHING_CSV_COLUMN);
  }

  // Pre-populate settings columns from the schema so that optional fields
  // absent from every item (e.g. haMode when all items are in DA mode)
  // still appear as headers in the exported CSV.
  const settingsAttributes =
    (itemSettingsSchema.attributes.find(element => element.key === 'settings') as OIBusObjectAttribute)?.attributes ?? [];
  for (const attr of settingsAttributes) {
    columns.add(`settings_${attr.key}`);
  }

  return csv.unparse(
    items.map(item => {
      const flattenedItem: Record<string, string | number | object | boolean | null> = {
        name: item.name,
        description: item.description,
        enabled: item.enabled
      };
      if (southColumns) {
        // An item of a south being created is not saved yet: its group is only named
        const southItem = item as SouthConnectorItemDTO & { groupName?: string | null };
        const group = southItem.group;
        flattenedItem.scanMode = group ? group.standardSettings.scanMode.name : southItem.scanMode?.name || '';
        flattenedItem.group = group?.standardSettings.name || southItem.groupName || '';
        const groupSettings = group?.historySettings;
        for (const column of ITEM_HISTORY_CSV_COLUMNS) {
          flattenedItem[column] = groupSettings ? groupSettings[column] : southItem[column];
        }
        flattenedItem[ITEM_CACHING_CSV_COLUMN] = toCachingCsvCell(
          groupSettings
            ? {
                cachingStrategy: groupSettings.cachingStrategy,
                thresholdType: groupSettings.thresholdType,
                threshold: southItem.threshold ?? groupSettings.threshold,
                rangeLow: southItem.rangeLow ?? groupSettings.rangeLow,
                rangeHigh: southItem.rangeHigh ?? groupSettings.rangeHigh,
                maxCachingInterval: groupSettings.maxCachingInterval
              }
            : southItem
        );
      }
      for (const [itemSettingsKey, itemSettingsValue] of Object.entries(item.settings)) {
        if (columns.has(`settings_${itemSettingsKey}`)) {
          if (typeof itemSettingsValue === 'object') {
            flattenedItem[`settings_${itemSettingsKey}`] = JSON.stringify(itemSettingsValue);
          } else {
            flattenedItem[`settings_${itemSettingsKey}`] = itemSettingsValue as string;
          }
        }
      }
      return flattenedItem;
    }),
    { columns: Array.from(columns), delimiter }
  );
};

/** The columns of the history and caching settings of the items of a south connector in its CSV file */
export const toItemCsvColumns = (manifest: SouthConnectorManifest): { history: boolean; caching: boolean } => ({
  history: manifest.modes.history,
  caching: IOT_FAMILY_SOUTH_TYPES.includes(manifest.id)
});

export const stringToBoolean = (value: string): boolean => {
  if (['true', 'True', 'TRUE', '1'].includes(value)) return true;
  if (['false', 'False', 'FALSE', '0'].includes(value)) return false;
  return false;
};

const LOCALHOST_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:0:0:1'];

export const isLocalhostAddress = (ip: string): boolean => LOCALHOST_ADDRESSES.includes(ip);

/**
 * The remote addresses allowed to reach a service of OIBus (web server, content endpoints, proxy server): IP addresses and
 * CIDR ranges, local connections being always allowed. An IPv4 address or range also matches its IPv4-mapped IPv6 form
 * (`::ffff:192.168.1.10`), as the remote address of a socket listening on both IP versions is.
 */
export class AddressAllowList {
  private readonly blockList = new BlockList();

  constructor(allowedAddresses: Array<string>) {
    this.blockList.addAddress('127.0.0.1', 'ipv4');
    this.blockList.addAddress('::1', 'ipv6');
    for (const allowedAddress of allowedAddresses) {
      const family = getAllowedAddressFamily(allowedAddress);
      // Invalid addresses are rejected when the settings are saved: one still there (edited in the database) allows nothing
      if (!family) continue;
      const [network, prefix] = allowedAddress.split('/');
      if (prefix === undefined) {
        this.blockList.addAddress(network, family);
      } else {
        this.blockList.addSubnet(network, Number(prefix), family);
      }
    }
  }

  allows(ip: string): boolean {
    try {
      return this.blockList.check(ip, isIPv4(ip) ? 'ipv4' : 'ipv6');
    } catch {
      // Not an IP address (e.g. with an IPv6 zone index)
      return false;
    }
  }
}

export const sanitizeFilename = (originalName: string): string => {
  return originalName.replace(/['"]/g, '').replace(/[^a-zA-Z0-9-_.]/g, '-');
};

/**
 * Helper: Replaces '*' in a JSONPath with actual indices sequentially.
 * Example: path="$.vals[*].sub[*]", indices=[0, 5] -> "$.vals[0].sub[5]"
 * It is used to retrieve line by line each field and populate csv rows
 */
export const injectIndices = (pathDefinition: string, indices: Array<number>): string => {
  let indexPointer = 0;
  // Regex matches '[*]' literals
  return pathDefinition.replace(/\[\*\]/g, () => {
    // If we run out of indices (parent accessing global), we assume 0 or keep wildcard
    // But usually, we just take the next available index.
    const val = indices[indexPointer] !== undefined ? indices[indexPointer] : '*';
    indexPointer++;
    return `[${val}]`;
  });
};

/**
 * The size of the start of a file read to show it when a South item is tested: a larger file is shown truncated (the
 * cache explorer shows a smaller part of the files of the cache, see `processCacheFileContent`)
 */
export const MAX_DISPLAYED_FILE_SIZE = 1024 * 1024;

/**
 * Reads at most the first `sizeLimit` bytes of a stream. When it has more, it is truncated and destroyed: a download is
 * stopped.
 */
export const readStreamStart = async (
  stream: NodeJS.ReadableStream | AsyncIterable<Uint8Array | string>,
  sizeLimit: number
): Promise<{ content: Buffer; truncated: boolean }> => {
  const chunks: Array<Buffer> = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk);
    if (size + buffer.length > sizeLimit) {
      chunks.push(buffer.subarray(0, sizeLimit - size));
      // Leaving the loop destroys the stream
      return { content: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(buffer);
    size += buffer.length;
  }
  return { content: Buffer.concat(chunks), truncated: false };
};

/** The start of a truncated UTF-8 text, without the bytes of the last character when it is cut */
export const trimIncompleteUtf8 = (content: Buffer): Buffer => {
  // The first byte of the last character: the bytes of its continuation start with 10
  let start = content.length - 1;
  while (start >= 0 && start > content.length - 4 && (content[start] & 0xc0) === 0x80) {
    start--;
  }
  if (start < 0) {
    return content;
  }
  const lead = content[start];
  const length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return content.length - start < length ? content.subarray(0, start) : content;
};

/**
 * Reads the start of a file to show it when a South item is tested, as UTF-8 text: at most `MAX_DISPLAYED_FILE_SIZE`
 * bytes, without a character the limit cuts. `truncated` is set when the file has more.
 */
export const readDisplayedFile = async (
  stream: NodeJS.ReadableStream | AsyncIterable<Uint8Array | string>,
  totalSize: number | null
): Promise<{ content: string; truncated?: { size: number; totalSize: number | null } }> => {
  const { content, truncated } = await readStreamStart(stream, MAX_DISPLAYED_FILE_SIZE);
  if (!truncated) {
    return { content: content.toString('utf-8') };
  }
  const shown = trimIncompleteUtf8(content);
  return { content: shown.toString('utf-8'), truncated: { size: shown.length, totalSize } };
};

export const processCacheFileContent = async (
  stream: NodeJS.ReadableStream,
  sizeLimit = 1024 * 500 // 500KB limit
): Promise<{ content: string; truncated: boolean }> => {
  const { content, truncated } = await readStreamStart(stream, sizeLimit);
  return { content: content.toString('utf-8'), truncated };
};

export const determineContentTypeFromFilename = (filename: string): 'csv' | 'xml' | 'json' | 'raw' => {
  const { ext } = path.parse(filename);
  switch (ext) {
    case '.csv':
      return 'csv';
    case '.json':
      return 'json';
    case '.xml':
      return 'xml';
    default:
      return 'raw';
  }
};

export const streamToString = (stream: Stream): Promise<string> => {
  const chunks: Array<Buffer> = [];
  return new Promise((resolve, reject) => {
    stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
    stream.on('error', err => reject(err));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
};
/**
 * Create an OIBusError from an unknown error thrown by the handleFile or handleValues connector method
 * The error thrown can be overridden with an OIBusError to force a retry on specific cases
 */
export const createOIBusError = (error: unknown): OIBusError => {
  if (typeof error === 'object' && error !== null && '_isOIBusError' in error) {
    return error as OIBusError;
  } else if (error instanceof Error) {
    return new OIBusError(error.message, false);
  } else if (typeof error === 'string') {
    return new OIBusError(error, false);
  } else {
    return new OIBusError(JSON.stringify(error), false);
  }
};

// Helper to bypass Node's strict "exports" rule in package.json
export const resolveBypassingExports = (pkgName: string, subPath: string) => {
  try {
    // Try standard resolution first
    return require.resolve(`${pkgName}/${subPath}`);
  } catch (error: unknown) {
    const err = error as Error & { code?: string };

    // Native Node throws ERR_PACKAGE_PATH_NOT_EXPORTED.
    // Jest throws MODULE_NOT_FOUND when "exports" blocks a path.
    if (err.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || err.code === 'MODULE_NOT_FOUND') {
      try {
        const mainPath = require.resolve(pkgName); // e.g., .../node_modules/luxon/build/node/luxon.js
        const searchStr = `node_modules${path.sep}${pkgName}`;
        const rootIdx = mainPath.lastIndexOf(searchStr);

        if (rootIdx !== -1) {
          const rootPath = mainPath.substring(0, rootIdx + searchStr.length);
          return path.join(rootPath, subPath);
        }
      } catch {
        // If we can't even resolve the main package (pkgName), it truly doesn't exist.
        // We throw the original error to preserve the exact message.
        throw error;
      }
    }
    throw error;
  }
};

export const checkAge = (
  item: SouthConnectorItemEntity<SouthFolderScannerItemSettings>,
  filename: string,
  mtimeMs: number,
  filesPreserved: PreservedFiles,
  logger: ILogger
): boolean => {
  const timestamp = new Date().getTime();
  logger.trace(
    `Check age condition: mT:${mtimeMs} + mA ${item.settings.minAge} < ts:${timestamp} ` + `= ${mtimeMs + item.settings.minAge < timestamp}`
  );

  if (mtimeMs + item.settings.minAge > timestamp) return false;
  logger.trace(`File "${filename}" matches age`);

  // Check if the file was already sent (if preserveFiles is true)
  if (item.settings.preserveFiles) {
    if (item.settings.ignoreModifiedDate) return true;
    const lastModifiedTime = filesPreserved.getModifiedTime(filename);
    if (mtimeMs <= lastModifiedTime) return false;
    logger.trace(`File "${filename}" last modified time ${lastModifiedTime} is older than mtimeMs ${mtimeMs}. The file will be sent`);
  }
  return true;
};

export const groupItemsByGroup = <I extends SouthItemSettings>(
  southType: OIBusSouthType,
  items: Array<SouthConnectorItemEntity<I>>
): Array<Array<SouthConnectorItemEntity<I>>> => {
  const groupedItemsList: Array<Array<SouthConnectorItemEntity<I>>> = [];
  // Sidecar map for O(1) group lookup. The arrays stored here are the SAME
  // references as in groupedItemsList, so pushing to one updates both.
  // groupedItemsList is the source of truth for output order; the map is just
  // an index. Connectors in SOUTH_SINGLE_ITEMS skip the map entirely (every
  // item is forced to be its own singleton, so there's no reason to index).
  const supportsGrouping = !SOUTH_SINGLE_ITEMS.includes(southType);
  const groupArraysById = new Map<string, Array<SouthConnectorItemEntity<I>>>();

  for (const item of items) {
    if (!item.group || !supportsGrouping) {
      groupedItemsList.push([item]);
      continue;
    }
    const existing = groupArraysById.get(item.group.id);
    if (existing) {
      existing.push(item);
    } else {
      const newGroup = [item];
      groupedItemsList.push(newGroup);
      groupArraysById.set(item.group.id, newGroup);
    }
  }
  return groupedItemsList;
};

/**
 * Structured logger context identifying a work-unit (single item, or a group's items
 * queried/handled together): `{ itemId, itemName }` for a single item, `{ groupId, groupName }`
 * when several items share a group, or `{}` when neither applies (empty array, or several
 * items that don't share a group). Kept as ids/names on the log object rather than inlined into
 * every message — a group can hold thousands of items, so previewing item names in the
 * message text doesn't scale the way it does for a handful of items.
 */
export function workUnitLogCtx<I extends SouthItemSettings>(items: Array<SouthConnectorItemEntity<I>>): Record<string, string> {
  if (items.length === 0) {
    return {};
  }
  if (items.length === 1) {
    return { itemId: items[0].id, itemName: items[0].name };
  }
  const lead = items[0];
  return lead.group ? { groupId: lead.group.id, groupName: lead.group.name } : {};
}

/**
 * Extracts a human-readable message from any thrown value.
 *
 * Node.js / undici network errors can arrive as an {@link AggregateError}
 * (e.g. ECONNREFUSED) whose top-level `.message` is empty while the actual
 * reasons live inside `.errors[]`. This helper recurses into sub-errors and
 * `Error.cause` so that callers always receive a non-empty, descriptive string.
 */
/**
 * Races `promise` against a rejection after `ms` milliseconds.
 * Does NOT cancel the underlying operation — Node has no universal cancellation
 * primitive — but it does unblock the caller so the command lock is released.
 *
 * Wired through a single Promise with manual resolve/reject (rather than
 * Promise.race([promise, timeout])) so neither branch is ever left permanently
 * pending: with Promise.race, whichever promise loses never settles once its
 * timer is cleared, and a pending Promise (plus whatever it keeps reachable) is
 * only reclaimed on a full GC pass, not eagerly. Attaching `.then(resolve, reject)`
 * directly to `promise` also means it always has a rejection handler, so a late
 * rejection after the timeout has already won can never become an
 * UnhandledPromiseRejection (which would terminate the process in Node v24+).
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms / 1000}s`));
    }, ms);
    promise.then(
      result => {
        clearTimeout(timeoutId);
        resolve(result);
      },
      error => {
        clearTimeout(timeoutId);
        reject(error);
      }
    );
  });
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof AggregateError) {
    const subMessages = error.errors.map(getErrorMessage).filter(Boolean);
    return subMessages.length > 0 ? subMessages.join('; ') : error.message || error.toString();
  }
  if (error instanceof Error) {
    const parts: Array<string> = [];
    if (error.message) parts.push(error.message);
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause != null) {
      const causeMsg = getErrorMessage(cause);
      if (causeMsg) parts.push(causeMsg);
    }
    return parts.join(': ') || error.toString();
  }
  if (typeof error === 'string') return error;
  // Some libraries (e.g. the `odbc` driver) throw plain objects shaped like an error rather than
  // an actual Error instance — fall back to its `.message` before giving up and stringifying the
  // whole object.
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Builds a sanitized Error from a failed `child_process` exec/execFile call that was invoked with a
 * secret (e.g. a plaintext password) as a command line argument. Node builds the default failure
 * message as `Command failed: <command and all its arguments>`, so the secret would otherwise leak
 * verbatim into logs and rethrown errors. This also surfaces stdout/stderr (redacted), since some
 * commands (e.g. Windows' cmdkey) print their actual failure reason on stdout, which Node does not
 * include in `error.message`.
 */
export const sanitizeCommandError = (error: unknown, secret: string): Error => {
  const err = error as (NodeJS.ErrnoException & { stdout?: string; stderr?: string }) | undefined;
  const redact = (value: string): string => (secret ? value.split(secret).join('********') : value);
  const details = [err?.stdout, err?.stderr]
    .filter((value): value is string => Boolean(value && value.trim()))
    .map(redact)
    .join(' | ');
  const message = redact(err?.message || 'Unknown error');
  return new Error(details ? `${message} (${details})` : message);
};

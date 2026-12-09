import fs from 'node:fs/promises';
import path from 'node:path';

import { version } from '../package.json';

/**
 * The arguments OIBus is started with: those of the launcher, with the data folder of the launcher as an absolute path,
 * given even when the launcher has none (OIBus runs in another folder, where `./` is not the same), followed by
 * `--launcherVersion`. What follows `--` is passed on as it is.
 */
export const replaceConfigArgumentWithAbsolutePath = (argumentsList: Array<string>, absoluteConfigPath: string): Array<string> => {
  const end = argumentsList.indexOf('--');
  const options = end === -1 ? argumentsList : argumentsList.slice(0, end);
  const args: Array<string> = [];
  let configGiven = false;
  for (let index = 0; index < options.length; index++) {
    const argument = options[index];
    if (argument === '--config') {
      configGiven = true;
      args.push(argument, absoluteConfigPath);
      // skip its value, unless it has none
      if (index + 1 < options.length && !options[index + 1].startsWith('--')) {
        index++;
      }
    } else if (argument.startsWith('--config=')) {
      configGiven = true;
      args.push(`--config=${absoluteConfigPath}`);
    } else {
      args.push(argument);
    }
  }
  if (!configGiven) {
    args.push('--config', absoluteConfigPath);
  }
  args.push('--launcherVersion', version);
  return end === -1 ? args : [...args, ...argumentsList.slice(end)];
};

export const removeLauncherOnlyArguments = (args: Array<string>): Array<string> => {
  const filteredArgs: Array<string> = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];

    if (argument === '--reset-password' || argument.startsWith('--reset-password=')) {
      if (argument === '--reset-password') {
        const possibleValue = args[index + 1];
        if (possibleValue !== undefined && !possibleValue.startsWith('--')) {
          index += 1;
        }
      }
      continue;
    }

    filteredArgs.push(argument);
  }
  return filteredArgs;
};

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
 * The boolean options of OIBus, which the launcher passes on. Their values are checked before OIBus starts: it would stop
 * at once, and the launcher would start it again and again.
 */
const OIBUS_BOOLEAN_OPTIONS = ['ignoreIpFilters', 'ignoreRemoteUpdate', 'ignoreRemoteConfig'];

/**
 * The options of the launcher: its data folder, as an absolute path, whether it only shows the versions, and whether it
 * resets the admin user
 * @throws Error when an option is given more than once, a boolean one with another value than true or false, or
 * `--launcherVersion`, which the launcher gives OIBus itself
 */
export const readLauncherOptions = (args: Array<string>): { config: string; version: boolean; resetPassword: boolean } => {
  const options = parseCommandLineOptions(args);
  if (options.has('launcherVersion')) {
    throw new Error('Option --launcherVersion is given by the launcher');
  }
  for (const name of OIBUS_BOOLEAN_OPTIONS) {
    readBooleanOption(options, name);
  }
  const config = options.get('config');
  return {
    config: path.resolve(typeof config === 'string' ? config : './'),
    version: readBooleanOption(options, 'version'),
    // given alone, as documented, or with a value
    resetPassword: readBooleanOption(options, 'reset-password')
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
 * Check if a file exists in async way
 */
export const filesExists = async (filePath: string): Promise<boolean> => {
  try {
    await fs.stat(filePath);
  } catch {
    return false;
  }
  return true;
};

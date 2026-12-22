import { spawn, spawnSync } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { COMMAND_VARIABLE, OUTPUT_VARIABLE, RUN_FOLDER_VARIABLE, TOKEN_VARIABLE, URL_VARIABLE } from './harness/oibus-client';
import OIBusProcess, { COMPILED_BACKEND } from './harness/oibus-process';
import { COMPOSE_FILE } from './harness/servers';

const USAGE = `Runs the integration tests: a real OIBus, configured through its API, against real servers in Docker.

  pnpm run test:integration [names...] [--binary <path>] [--keep]

  names            the test files to run (e.g. modbus sftp), all of them by default
  --binary <path>  the OIBus binary to test, instead of the backend compiled from the sources
  --keep           leave the servers running at the end, for the next run to start faster`;

const BACKEND_FOLDER = path.resolve(__dirname, '..');
/** The data folder of OIBus, the files it wrote and the logs of the last run */
const RUN_FOLDER = path.join(__dirname, '.run');
const TEST_TIMEOUT = 60_000;

/** Runs a command to its end, its output shown */
const run = (command: string, args: Array<string>): void => {
  const { status, error } = spawnSync(command, args, { cwd: BACKEND_FOLDER, stdio: 'inherit', shell: process.platform === 'win32' });
  if (error || status !== 0) {
    throw new Error(`"${command} ${args.join(' ')}" failed${error ? `: ${error.message}` : ''}`);
  }
};

const compose = (...args: Array<string>): void => run('docker', ['compose', '-f', COMPOSE_FILE, ...args]);

const findTestFiles = (names: Array<string>): Array<string> => {
  const files = globSync('*.test.ts', { cwd: __dirname }).sort();
  const unknown = names.filter(name => !files.includes(`${name}.test.ts`));
  if (unknown.length > 0) {
    throw new Error(`Unknown tests: ${unknown.join(', ')}. The tests are ${files.map(file => path.basename(file, '.test.ts')).join(', ')}`);
  }
  return files
    .filter(file => names.length === 0 || names.includes(path.basename(file, '.test.ts')))
    .map(file => path.join(__dirname, file));
};

/** Runs the test files at the same time, each in its own process */
const runTests = (files: Array<string>, environment: Record<string, string>): Promise<boolean> =>
  new Promise((resolve, reject) => {
    const args = ['--experimental-config-file=test.config.json', `--test-timeout=${TEST_TIMEOUT}`, '--test', ...files];
    const child = spawn(process.execPath, args, { cwd: BACKEND_FOLDER, stdio: 'inherit', env: { ...process.env, ...environment } });
    child.once('error', reject);
    child.once('exit', code => resolve(code === 0));
  });

const main = async (): Promise<boolean> => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { binary: { type: 'string' }, keep: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } }
  });
  if (values.help) {
    console.info(USAGE);
    return true;
  }
  const files = findTestFiles(positionals);
  const binary = values.binary && path.resolve(values.binary);
  if (binary && !existsSync(binary)) {
    throw new Error(`No OIBus binary in ${binary}`);
  }
  if (!binary) {
    run('pnpm', ['run', 'build']);
  }

  await fs.rm(RUN_FOLDER, { recursive: true, force: true });
  await fs.mkdir(RUN_FOLDER, { recursive: true });
  let passed = false;
  try {
    compose('up', '--detach', '--build', '--wait', '--quiet-pull');
    const outputFolder = path.join(RUN_FOLDER, 'output');
    const command = binary ? [binary] : COMPILED_BACKEND;
    console.info(`Testing ${command.at(-1)}`);
    const { oibus, token } = await OIBusProcess.startNew(command, path.join(RUN_FOLDER, 'data'), path.join(RUN_FOLDER, 'oibus.log'));
    let stopFailure: string | null = null;
    try {
      passed = await runTests(files, {
        [URL_VARIABLE]: oibus.url,
        [TOKEN_VARIABLE]: token,
        [OUTPUT_VARIABLE]: outputFolder,
        [COMMAND_VARIABLE]: JSON.stringify(command),
        [RUN_FOLDER_VARIABLE]: RUN_FOLDER
      });
    } finally {
      stopFailure = await oibus.stop();
    }
    if (stopFailure) {
      console.error(stopFailure);
      passed = false;
    }
  } finally {
    if (!passed) {
      const { stdout } = spawnSync('docker', ['compose', '-f', COMPOSE_FILE, 'logs', '--no-color'], { maxBuffer: 1024 ** 3 });
      await fs.writeFile(path.join(RUN_FOLDER, 'servers.log'), stdout ?? '');
      console.error(`The logs of OIBus and of the servers, and the files OIBus wrote, are in ${RUN_FOLDER}`);
    }
    if (!values.keep) {
      compose('down', '--volumes');
    }
  }
  return passed;
};

main()
  .then(passed => {
    process.exitCode = passed ? 0 : 1;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });

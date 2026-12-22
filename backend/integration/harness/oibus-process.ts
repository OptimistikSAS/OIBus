import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

import type { OIBusInitFileDTO } from '../../shared/model/api/init-file.model';
import type { ApiTokenScope } from '../../shared/model/domain/api-token.model';
import type { ApiTokenCommandDTO, CreatedApiTokenDTO } from '../../shared/model/internal/api-token.model';

import Api, { basicAuthorization } from './api';
import { waitFor } from './wait';

export const ADMIN_USERNAME = 'admin';
/** What the tests do through the API: configure the data flow, run it, push contents and read the result */
const SCOPES: Array<ApiTokenScope> = ['read:config', 'read:metrics', 'read:data', 'operate:oibus', 'write:data-flow', 'push:content'];
const START_TIMEOUT = 60_000;
const STOP_TIMEOUT = 30_000;

/**
 * Writes the init file of a new OIBus as the installers do (`--prepareInit` with the options of the installer in the
 * environment), with the content endpoints enabled.
 */
const prepareInitFile = async (command: Array<string>, dataFolder: string, port: number, password: string): Promise<void> => {
  const [executable, ...args] = command;
  await promisify(execFile)(executable, [...args, '--config', dataFolder, '--prepareInit'], {
    env: {
      ...process.env,
      ENGINE_NAME: 'Integration tests',
      ADMIN_USERNAME,
      ADMIN_PASSWORD: password,
      DEFAULT_PORT: String(port),
      DEFAULT_HTTPS: 'false'
    }
  });
  const file = path.join(dataFolder, 'oibus.init.json');
  const init = JSON.parse(await fs.readFile(file, 'utf8')) as Required<OIBusInitFileDTO>;
  init.engine.webServer.contentEndpoint = { ...init.engine.webServer.contentEndpoint!, enabled: true };
  await fs.writeFile(file, JSON.stringify(init));
};

export const findFreePort = async (): Promise<number> => {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
};

/** An OIBus running in its own process and data folder: the packaged binary, or the compiled backend */
export default class OIBusProcess {
  readonly url: string;
  private readonly child: ChildProcess;

  private constructor(url: string, child: ChildProcess) {
    this.url = url;
    this.child = child;
  }

  /**
   * Starts a new OIBus and creates an API token for the tests.
   * @param command the command starting OIBus, without its options
   * @param dataFolder created, and must be empty for OIBus to be a new one
   * @param logFile receives what OIBus writes in its console
   */
  static async startNew(command: Array<string>, dataFolder: string, logFile: string): Promise<{ oibus: OIBusProcess; token: string }> {
    await fs.mkdir(dataFolder, { recursive: true });
    const port = await findFreePort();
    const password = randomBytes(16).toString('hex');
    await prepareInitFile(command, dataFolder, port, password);
    const oibus = await OIBusProcess.start(command, dataFolder, port, logFile);
    try {
      return { oibus, token: await oibus.createToken(password, SCOPES) };
    } catch (error: unknown) {
      oibus.kill();
      throw error;
    }
  }

  /**
   * Starts OIBus on a data folder, and waits until it answers.
   * @param port the one of its configuration
   * @param environment added to the one of this process
   */
  static async start(
    command: Array<string>,
    dataFolder: string,
    port: number,
    logFile: string,
    environment: Record<string, string> = {}
  ): Promise<OIBusProcess> {
    const [executable, ...args] = command;
    const child = spawn(executable, [...args, '--config', dataFolder], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...environment }
    });
    const log = createWriteStream(logFile);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    let spawnError: Error | null = null;
    child.once('error', error => (spawnError = error));

    const url = `http://127.0.0.1:${port}`;
    try {
      const started = await waitFor(
        async () => {
          if (spawnError || child.exitCode !== null || child.signalCode !== null) {
            return { failure: spawnError?.message ?? `it stopped with the code ${child.exitCode ?? child.signalCode}` };
          }
          return (await fetch(`${url}/api/engine/status`)).ok ? { failure: null } : null;
        },
        () => `OIBus answering on ${url}, see ${logFile}`,
        START_TIMEOUT
      );
      if (started.failure) {
        throw new Error(`OIBus did not start: ${started.failure}, see ${logFile}`);
      }
      return new OIBusProcess(url, child);
    } catch (error: unknown) {
      child.kill('SIGKILL');
      throw error;
    }
  }

  /** The public API only takes an API token, which a user creates once signed in to the web UI */
  async createToken(password: string, scopes: Array<ApiTokenScope>): Promise<string> {
    const signIn = new Api(this.url, basicAuthorization(ADMIN_USERNAME, password));
    const session = await waitFor(
      () => signIn.request<{ access_token: string }>('GET', '/internal/api/users/authentication'),
      () => 'a session of the admin account',
      5_000
    );
    const command: ApiTokenCommandDTO = { name: 'Integration tests', scopes, expiresAt: null };
    const webUI = new Api(this.url, `Bearer ${session.access_token}`);
    return (await webUI.request<CreatedApiTokenDTO>('POST', '/internal/api/api-tokens', command)).secret;
  }

  /** Makes sure that OIBus is no longer running, whatever happened to the test */
  kill(): void {
    this.child.kill('SIGKILL');
  }

  /**
   * Stops OIBus as a service manager does.
   * @param stopSignal the versions before 4.0 only stop properly with SIGINT, which their launcher sends them
   * @returns why it did not stop properly, or `null` when it did: crashed before, or still running after the timeout
   */
  async stop(stopSignal: NodeJS.Signals = 'SIGTERM'): Promise<string | null> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      return `OIBus stopped by itself during the tests, with the code ${this.child.exitCode ?? this.child.signalCode}`;
    }
    const exited = once(this.child, 'exit');
    this.child.kill(stopSignal);
    const timer = setTimeout(() => this.child.kill('SIGKILL'), STOP_TIMEOUT);
    const [code, signal] = (await exited) as [number | null, NodeJS.Signals | null];
    clearTimeout(timer);
    if (signal === 'SIGKILL') {
      return `OIBus was still running ${STOP_TIMEOUT / 1000} s after it was asked to stop`;
    }
    return code ? `OIBus stopped with the code ${code}` : null;
  }
}

/** The command starting the backend compiled by `pnpm run build` */
export const COMPILED_BACKEND = [process.execPath, path.resolve(__dirname, '../../dist/backend/src/index.js')];

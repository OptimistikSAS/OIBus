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

import { waitFor } from './wait';

const ADMIN_USERNAME = 'admin';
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

const findFreePort = async (): Promise<number> => {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
};

const requestJson = async <T>(url: string, authorization: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(url, { ...init, headers: { authorization, 'content-type': 'application/json' } });
  if (!response.ok) {
    throw new Error(`${init.method ?? 'GET'} ${url} answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as T;
};

/** An OIBus running in its own process and data folder: the packaged binary, or the compiled backend */
export default class OIBusProcess {
  readonly url: string;
  readonly token: string;
  private readonly child: ChildProcess;

  private constructor(url: string, token: string, child: ChildProcess) {
    this.url = url;
    this.token = token;
    this.child = child;
  }

  /**
   * Starts a new OIBus and creates an API token for the tests.
   * @param command the command starting OIBus, without its options
   * @param dataFolder created, and must be empty for OIBus to be a new one
   * @param logFile receives what OIBus writes in its console
   */
  static async start(command: Array<string>, dataFolder: string, logFile: string): Promise<OIBusProcess> {
    await fs.mkdir(dataFolder, { recursive: true });
    const port = await findFreePort();
    const password = randomBytes(16).toString('hex');
    const [executable, ...args] = command;
    await prepareInitFile(command, dataFolder, port, password);
    const child = spawn(executable, [...args, '--config', dataFolder], { stdio: ['ignore', 'pipe', 'pipe'] });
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
      return new OIBusProcess(url, await OIBusProcess.createToken(url, password), child);
    } catch (error: unknown) {
      child.kill('SIGKILL');
      throw error;
    }
  }

  /** The public API only takes an API token, which a user creates once signed in to the web UI */
  private static async createToken(url: string, password: string): Promise<string> {
    const basic = `Basic ${Buffer.from(`${ADMIN_USERNAME}:${password}`).toString('base64')}`;
    const session = await waitFor(
      () => requestJson<{ access_token: string }>(`${url}/internal/api/users/authentication`, basic),
      () => 'a session of the admin account',
      5_000
    );
    const command: ApiTokenCommandDTO = { name: 'Integration tests', scopes: SCOPES, expiresAt: null };
    const created = await requestJson<CreatedApiTokenDTO>(`${url}/internal/api/api-tokens`, `Bearer ${session.access_token}`, {
      method: 'POST',
      body: JSON.stringify(command)
    });
    return created.secret;
  }

  /**
   * Stops OIBus as a service manager does.
   * @returns why it did not stop properly, or `null` when it did: crashed before, or still running after the timeout
   */
  async stop(): Promise<string | null> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      return `OIBus stopped by itself during the tests, with the code ${this.child.exitCode ?? this.child.signalCode}`;
    }
    const exited = once(this.child, 'exit');
    this.child.kill('SIGTERM');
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

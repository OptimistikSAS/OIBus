import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import tls from 'node:tls';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { Client as FTPClient } from 'basic-ftp';
import { FTPError } from 'basic-ftp';

import type { NorthFTPSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type CertificateService from '../../service/certificate.service';
import { streamToString } from '../../service/utils';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { buildNorthEntity, createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type NorthFTPClass from './north-ftp';

const nodeRequire = require;

const metadata: CacheMetadata = {
  contentFile: path.join('sub', 'example-123.csv'),
  contentSize: 1234,
  numberOfElement: 1,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'file'
};
const settings: NorthFTPSettings = {
  host: 'localhost',
  port: 21,
  encryption: 'none',
  authentication: 'password',
  username: 'user',
  password: 'pass',
  remoteFolder: '/remote'
};
const replyOf = (code: number, message: string) => new FTPError({ code, message: `${code} ${message}` });

describe('NorthFTP', () => {
  let NorthFTP: typeof NorthFTPClass;
  let north: NorthFTPClass;
  let logger: PinoLogger;
  let client: Mocked<FTPClient>;
  let uploads: Array<{ content: string; filename: string }>;
  const ftpExports: Record<string, unknown> = { __esModule: true, FTPError };

  const createNorth = (overrides: Partial<NorthFTPSettings> = {}) =>
    new NorthFTP(
      buildNorthEntity<NorthFTPSettings>('ftp', { ...settings, ...overrides }),
      createCacheServiceMock(),
      createMock<CertificateService>({ getRevocationList: () => ({ findRevoked: () => null }) })
    );

  before(() => {
    mockModule(nodeRequire, 'basic-ftp', ftpExports);
    mockModule(nodeRequire, '../../service/encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });
    reloadModule(nodeRequire, '../../service/utils-ftp');
    NorthFTP = reloadModule<{ default: typeof NorthFTPClass }>(nodeRequire, './north-ftp').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    uploads = [];
    client = createMock<FTPClient>({
      uploadFrom: async (source: Readable | string, filename: string) => {
        uploads.push({ content: await streamToString(source as Readable), filename });
        return { code: 226, message: '226 Transfer complete' };
      }
    });
    ftpExports.Client = mock.fn(function () {
      return client;
    });
    north = createNorth();
  });

  it('should accept files only', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['file']);
  });

  it('should upload a file in the remote folder, under the name given by its transformer, without its sub-folder', async () => {
    await north.handleContent(Readable.from(['a;b\n', '1;2\n']), metadata);

    assert.deepStrictEqual(client.access.mock.calls[0].arguments, [
      { host: 'localhost', port: 21, user: 'user', password: 'pass', secure: false }
    ]);
    assert.deepStrictEqual(client.cd.mock.calls[0].arguments, ['/remote']);
    assert.deepStrictEqual(uploads, [{ content: 'a;b\n1;2\n', filename: 'example-123.csv.tmp' }]);
    assert.deepStrictEqual(client.rename.mock.calls[0].arguments, ['example-123.csv.tmp', 'example-123.csv']);
    assert.strictEqual(client.remove.mock.callCount(), 0);
    assert.strictEqual(client.close.mock.callCount(), 1);
  });

  it('should replace the control characters of the name, which can not be sent', async () => {
    await north.handleContent(Readable.from(['a']), { ...metadata, contentFile: 'rep\nort\0é.csv' });
    assert.deepStrictEqual(client.rename.mock.calls[0].arguments, ['rep-ort-é.csv.tmp', 'rep-ort-é.csv']);
  });

  describe('when the server does not rename to a name already used', () => {
    const name = 'example-123.csv';
    const replyDone = { code: 250, message: '250 Done' };
    let folder: Set<string>;
    let refused: Array<string>;

    afterEach(() => {
      mock.restoreAll();
    });

    beforeEach(() => {
      mock.method(Date, 'now', () => 1000);
      folder = new Set([name, `${name}.tmp`]);
      refused = [];
      client.rename.mock.mockImplementation(async (from: string, to: string) => {
        if (refused.includes(`${from} > ${to}`) || !folder.has(from) || folder.has(to)) {
          throw replyOf(550, `Can not rename ${from}`);
        }
        folder.delete(from);
        folder.add(to);
        return replyDone;
      });
      client.remove.mock.mockImplementation(async (file: string) => {
        if (refused.includes(file)) {
          throw replyOf(550, `Can not delete ${file}`);
        }
        folder.delete(file);
        return replyDone;
      });
    });

    it('should set the previous file aside, and delete it once replaced', async () => {
      await north.handleContent(Readable.from(['a']), metadata);
      assert.deepStrictEqual(
        client.rename.mock.calls.map(call => call.arguments),
        [
          [`${name}.tmp`, name],
          [name, `${name}.1000.tmp`],
          [`${name}.tmp`, name]
        ]
      );
      assert.deepStrictEqual(
        client.remove.mock.calls.map(call => call.arguments),
        [[`${name}.1000.tmp`]]
      );
      assert.deepStrictEqual([...folder], [name]);
      assert.strictEqual(logger.warn.mock.callCount(), 0);
    });

    it('should not touch the previous file when it can not be renamed', async () => {
      refused = [`${name} > ${name}.1000.tmp`];
      await assert.rejects(north.handleContent(Readable.from(['a']), metadata), new OIBusError(`550 Can not rename ${name}.tmp`, false));
      assert.deepStrictEqual([...folder], [name]);
      assert.deepStrictEqual(
        client.remove.mock.calls.map(call => call.arguments),
        [[`${name}.tmp`]]
      );
    });

    it('should keep the content when the connection is lost while the previous file is set aside', async () => {
      client.rename.mock.mockImplementationOnce(async () => {
        throw new Error('Client is closed');
      }, 1);
      await assert.rejects(north.handleContent(Readable.from(['a']), metadata), new OIBusError('Client is closed', true));
    });

    it('should give its name back to the previous file when the new one can not take it', async () => {
      client.rename.mock.mockImplementation(async (from: string, to: string) => {
        if (from === `${name}.tmp` || refused.includes(to)) {
          throw replyOf(550, `Can not rename ${from}`);
        }
        folder.delete(from);
        folder.add(to);
        return replyDone;
      });
      const error = new OIBusError(`550 Can not rename ${name}.tmp`, false);
      await assert.rejects(north.handleContent(Readable.from(['a']), metadata), error);
      assert.deepStrictEqual([...folder], [name]);

      // The previous file is never deleted, and its name is told
      refused = [name];
      await assert.rejects(north.handleContent(Readable.from(['a']), metadata), error);
      assert.deepStrictEqual([...folder], [`${name}.1000.tmp`]);
      assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
        `Previous file "${name}" left in the remote folder as "${name}.1000.tmp": 550 Can not rename ${name}.1000.tmp`
      ]);
    });

    it('should not send the file again when only the previous one can not be deleted', async () => {
      refused = [`${name}.1000.tmp`];
      await north.handleContent(Readable.from(['a']), metadata);
      assert.deepStrictEqual([...folder], [`${name}.1000.tmp`, name]);
      assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
        `Previous file "${name}" replaced, but left in the remote folder as "${name}.1000.tmp": 550 Can not delete ${name}.1000.tmp`
      ]);
    });
  });

  it('should delete the temporary file when it can not be renamed, and not the file to replace on a temporary error', async () => {
    client.remove.mock.mockImplementation(async () => {
      throw new Error('Client is closed');
    });
    client.rename.mock.mockImplementation(async () => {
      throw replyOf(450, 'File busy');
    });
    await assert.rejects(north.handleContent(Readable.from(['a']), metadata), new OIBusError('450 File busy', true));
    assert.deepStrictEqual(
      client.remove.mock.calls.map(call => call.arguments),
      [['example-123.csv.tmp']]
    );
  });

  it('should keep the content when the server can not be reached', async () => {
    client.access.mock.mockImplementation(async () => {
      throw replyOf(530, 'Login incorrect');
    });

    await assert.rejects(north.handleContent(Readable.from(['a']), metadata), new OIBusError('530 Login incorrect', true));
    assert.strictEqual(client.close.mock.callCount(), 1);
  });

  it('should keep the content on a temporary error only, and close the connection', async () => {
    for (const [error, isKept] of [
      [replyOf(452, 'Insufficient storage space'), true],
      [new Error('Timeout (control socket)'), true],
      [replyOf(553, 'Could not create file'), false]
    ] as Array<[Error, boolean]>) {
      client.uploadFrom.mock.mockImplementation(async () => {
        throw error;
      });
      await assert.rejects(north.handleContent(Readable.from(['a']), metadata), new OIBusError(error.message, isKept));
    }
    client.cd.mock.mockImplementation(async () => {
      throw replyOf(550, 'Failed to change directory');
    });
    await assert.rejects(north.handleContent(Readable.from(['a']), metadata), new OIBusError('550 Failed to change directory', false));
    assert.strictEqual(client.close.mock.callCount(), 4);
  });

  it('should not retry forever a content which can not be read', async () => {
    const missing = createReadStream(path.join(__dirname, 'missing'));
    // It fails before the upload starts
    client.access.mock.mockImplementation(async () => {
      await new Promise(resolve => missing.once('close', resolve));
      return { code: 220, message: 'Welcome' };
    });
    await assert.rejects(
      north.handleContent(missing, metadata),
      (error: unknown) => error instanceof OIBusError && /ENOENT/.test(error.message) && !error.forceRetry
    );
  });

  it('should only end the upload of an empty file once its TLS connection is established', async () => {
    const handshake: { finished?: Buffer } = {};
    const dataSocket = Object.assign(Object.create(tls.TLSSocket.prototype) as tls.TLSSocket, { getFinished: () => handshake.finished });
    EventEmitter.call(dataSocket);
    Object.assign(client, { ftp: { dataSocket } });
    const sending = north.handleContent(Readable.from([]), metadata);
    await flushPromises();
    assert.deepStrictEqual(uploads, []);
    dataSocket.emit('secureConnect');
    await sending;

    handshake.finished = Buffer.from('finished');
    await north.handleContent(Readable.from([]), metadata);
    // Without TLS
    Object.assign(client, { ftp: { dataSocket: undefined } });
    await north.handleContent(Readable.from([]), metadata);
    assert.deepStrictEqual(uploads, Array(3).fill({ content: '', filename: 'example-123.csv.tmp' }));
  });

  it('should test the connection up to the remote folder', async () => {
    assert.deepStrictEqual(await north.testConnection(), {
      items: [
        { key: 'Host', value: 'localhost:21' },
        { key: 'Encryption', value: 'None' },
        { key: 'Username', value: 'user' },
        { key: 'Remote Folder', value: '/remote' }
      ]
    });

    client.cd.mock.mockImplementation(async () => {
      throw replyOf(550, 'Failed to change directory');
    });
    await assert.rejects(
      north.testConnection(),
      new Error('Access error on the remote folder "/remote" of "localhost:21": 550 Failed to change directory')
    );
    client.access.mock.mockImplementation(async () => {
      throw replyOf(530, 'Login incorrect');
    });
    await assert.rejects(north.testConnection(), new Error('Access error on "localhost:21": 530 Login incorrect'));
    assert.strictEqual(client.close.mock.callCount(), 3);
  });

  it('should keep the certificate refused as pending, and the content until it is trusted', async () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    client.access.mock.mockImplementation(async () => {
      throw Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    });
    north = createNorth({ encryption: 'explicit', certificateValidation: 'standard' });
    mock.method(north['connection'].tlsServerTrust, 'retrieveServerIdentity', async () => identity);

    await assert.rejects(
      north.handleContent(Readable.from(['a']), metadata),
      (error: unknown) => error instanceof OIBusError && /which is not trusted/.test(error.message) && error.forceRetry
    );
    assert.deepStrictEqual(north.getPendingServerIdentity(), { identity, status: 'unknown' });
    assert.strictEqual(await north.retrieveServerIdentity(), identity);
    assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
  });
});

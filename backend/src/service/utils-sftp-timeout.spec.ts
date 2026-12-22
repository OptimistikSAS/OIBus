import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type sftpClient from 'ssh2-sftp-client';

import { createMock } from '../tests/utils/test-utils';
import { endSftpClient, SFTP_END_TIMEOUT, SFTP_INACTIVITY_TIMEOUT, SftpTimeoutError, withSftpTimeout } from './utils-sftp-timeout';

describe('Service utils SFTP timeout', () => {
  const never = new Promise<never>(() => undefined);
  let destroy: ReturnType<typeof mock.fn>;
  let end: Mock<() => Promise<boolean>>;
  let client: sftpClient;

  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    destroy = mock.fn();
    end = mock.fn(async () => true);
    // The SSH connection is not in the types of the client
    client = Object.assign(createMock<sftpClient>({ end }), { client: { _sock: { destroy } } });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  describe('withSftpTimeout', () => {
    it('should return the result of the operation and stop watching it', async () => {
      assert.strictEqual(await withSftpTimeout(client, 'listing', Promise.resolve('result')), 'result');

      mock.timers.tick(SFTP_INACTIVITY_TIMEOUT * 2);
      assert.strictEqual(destroy.mock.calls.length, 0);
    });

    it('should reject with the error of the operation', async () => {
      await assert.rejects(withSftpTimeout(client, 'listing', Promise.reject(new Error('no such folder'))), new Error('no such folder'));

      mock.timers.tick(SFTP_INACTIVITY_TIMEOUT * 2);
      assert.strictEqual(destroy.mock.calls.length, 0);
    });

    it('should close the connection and reject when the server does not answer', async () => {
      const waiting = assert.rejects(withSftpTimeout(client, 'listing', never), (error: Error) => {
        assert.ok(error instanceof SftpTimeoutError);
        assert.strictEqual(error.message, 'No response from the SFTP server for 300 s (listing)');
        return true;
      });

      mock.timers.tick(SFTP_INACTIVITY_TIMEOUT - 1);
      assert.strictEqual(destroy.mock.calls.length, 0);
      mock.timers.tick(1);
      await waiting;
      assert.strictEqual(destroy.mock.calls.length, 1);
    });

    it('should not interrupt a transfer that progresses, however long it is', async () => {
      let bytes = 0;
      let finish!: (value: string) => void;
      const operation = new Promise<string>(resolve => (finish = resolve));
      const waiting = withSftpTimeout(client, 'download', operation, () => bytes);

      for (let i = 0; i < 20; i++) {
        mock.timers.tick(SFTP_INACTIVITY_TIMEOUT - 10_000);
        bytes += 1;
      }
      assert.strictEqual(destroy.mock.calls.length, 0);

      finish('done');
      assert.strictEqual(await waiting, 'done');
    });

    it('should interrupt a transfer that stops progressing', async () => {
      let bytes = 0;
      const waiting = assert.rejects(
        withSftpTimeout(client, 'download', never, () => bytes),
        SftpTimeoutError
      );
      mock.timers.tick(SFTP_INACTIVITY_TIMEOUT - 10_000);
      bytes = 1000;
      mock.timers.tick(SFTP_INACTIVITY_TIMEOUT);
      assert.strictEqual(destroy.mock.calls.length, 0);
      mock.timers.tick(10_000);
      await waiting;
      assert.strictEqual(destroy.mock.calls.length, 1);
    });
  });

  describe('endSftpClient', () => {
    it('should end the connection', async () => {
      await endSftpClient(client);

      mock.timers.tick(SFTP_END_TIMEOUT * 2);
      assert.strictEqual(end.mock.calls.length, 1);
      assert.strictEqual(destroy.mock.calls.length, 0);
    });

    it('should close the connection when the server does not answer', async () => {
      end.mock.mockImplementation(() => never);
      const ending = assert.rejects(endSftpClient(client), SftpTimeoutError);

      mock.timers.tick(SFTP_END_TIMEOUT);
      await ending;
      assert.strictEqual(destroy.mock.calls.length, 1);
    });
  });
});

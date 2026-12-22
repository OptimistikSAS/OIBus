import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { it } from 'node:test';

import SftpClient from 'ssh2-sftp-client';

import { toSshHostKeyServerIdentity } from '../src/service/utils-server-identity';
import OIBusClient, { southItem } from './harness/oibus-client';
import { SFTP } from './harness/servers';
import { waitFor } from './harness/wait';

it('should retrieve the files of an SFTP server as they are, then remove them from the server', async t => {
  let hostKey: Buffer | null = null;
  const client = new SftpClient();
  await client.connect({
    host: SFTP.host,
    port: SFTP.port,
    username: SFTP.username,
    password: SFTP.password,
    hostVerifier: (key: Buffer) => {
      hostKey = key;
      return true;
    }
  });
  t.after(() => client.end());
  assert.ok(hostKey);
  const files = new Map([
    ['values.csv', Buffer.from('timestamp;value\r\n\r\n2026-01-01T00:00:00Z;"été 水"\r\n')],
    // Larger than the buffers of the streams, and not text: a conversion on the way shows
    ['large.csv', randomBytes(5 * 1024 * 1024)]
  ]);
  for (const [name, content] of files) {
    await client.put(content, `${SFTP.folder}/${name}`);
  }
  await client.put(Buffer.from('left on the server'), `${SFTP.folder}/other.txt`);

  const oibus = new OIBusClient(t);
  const south = await oibus.createSouth('SFTP', {
    type: 'sftp',
    settings: {
      host: SFTP.host,
      port: SFTP.port,
      trustedHostKeyId: null,
      authentication: 'password',
      username: SFTP.username,
      password: SFTP.password,
      retryInterval: 1000
    },
    // The host key trusted in the form of the connector: OIBus adds it to its certificate store
    serverTrust: { identity: toSshHostKeyServerIdentity(hostKey) },
    items: [
      southItem('csv files', {
        remoteFolder: SFTP.folder,
        regex: '.*\\.csv$',
        minAge: 0,
        preserveFiles: false,
        maxFiles: 0,
        maxSize: 0,
        recursive: false
      })
    ]
  });
  const output = await oibus.writeToFiles(south, 'file');
  await oibus.startSouth(south);

  // A file is removed from the server once OIBus has it: the server is checked first
  await waitFor(
    async () => (await client.list(SFTP.folder)).every(({ name }) => !files.has(name)) || null,
    () => 'the files retrieved, then removed from the server'
  );
  await waitFor(
    async () => {
      for (const [name, content] of files) {
        if (!(await output.read(name)).equals(content)) return null;
      }
      return true;
    },
    () => 'the files written with their content'
  );
  assert.deepStrictEqual(await output.list(), [...files.keys()].sort());
  assert.deepStrictEqual(
    (await client.list(SFTP.folder)).map(({ name }) => name),
    ['other.txt']
  );
});

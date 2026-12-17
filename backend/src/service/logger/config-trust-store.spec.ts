import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import Database from 'better-sqlite3';

import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type * as ConfigTrustStore from './config-trust-store';

const nodeRequire = require;

const encryptionExports = { __esModule: true, encryptionService: { decryptText: mock.fn((text: string) => `decrypted:${text}`) } };
let toConfigClientCertificates: typeof ConfigTrustStore.toConfigClientCertificates;

before(() => {
  mockModule(nodeRequire, '../encryption.service', encryptionExports);
  toConfigClientCertificates = reloadModule<typeof ConfigTrustStore>(nodeRequire, './config-trust-store').toConfigClientCertificates;
});

describe('toConfigClientCertificates', () => {
  let database: Database.Database;

  const insert = (
    id: string,
    values: Partial<Record<'kind' | 'status' | 'purposes' | 'certificate_chain' | 'private_key', string | null>>
  ) =>
    database
      .prepare(
        'INSERT INTO certificates (id, name, kind, status, purposes, certificate, certificate_chain, private_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        id,
        `name-${id}`,
        values.kind ?? 'key-pair',
        values.status ?? 'active',
        values.purposes ?? '["client-authentication"]',
        'CERT',
        values.certificate_chain === undefined ? 'CHAIN' : values.certificate_chain,
        values.private_key === undefined ? 'KEY' : values.private_key
      );

  beforeEach(() => {
    encryptionExports.encryptionService.decryptText = mock.fn((text: string) => `decrypted:${text}`);
    database = new Database(':memory:');
    database.exec(
      'CREATE TABLE certificates (id TEXT, name TEXT, kind TEXT, status TEXT, purposes TEXT, certificate TEXT, certificate_chain TEXT, private_key TEXT)'
    );
  });

  afterEach(() => {
    database.close();
  });

  it('should give the certificate followed by its chain, and its private key decrypted', () => {
    insert('client', {});
    insert('no-chain', { certificate_chain: null });
    const getClientCertificate = toConfigClientCertificates(database);

    assert.deepStrictEqual(getClientCertificate('client'), { cert: 'CERT\nCHAIN', key: 'decrypted:KEY' });
    assert.deepStrictEqual(getClientCertificate('no-chain'), { cert: 'CERT', key: 'decrypted:KEY' });
  });

  it('should refuse a certificate missing, without private key, revoked or not meant for client authentication', () => {
    insert('trusted', { kind: 'trusted', private_key: '' });
    insert('imported', { private_key: '' });
    insert('revoked', { status: 'revoked' });
    insert('server', { purposes: '["server-authentication"]' });
    const getClientCertificate = toConfigClientCertificates(database);

    assert.throws(() => getClientCertificate('missing'), new Error('Certificate "missing" not found'));
    assert.throws(() => getClientCertificate('trusted'), new Error('Certificate "name-trusted" has no private key: cannot present it'));
    assert.throws(() => getClientCertificate('imported'), new Error('Certificate "name-imported" has no private key: cannot present it'));
    assert.throws(() => getClientCertificate('revoked'), new Error('Certificate "name-revoked" was revoked'));
    assert.throws(
      () => getClientCertificate('server'),
      new Error('Certificate "name-server" is not meant for authenticating OIBus as a client')
    );
    assert.strictEqual(encryptionExports.encryptionService.decryptText.mock.calls.length, 0);
  });
});

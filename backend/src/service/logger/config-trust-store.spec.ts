import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import Database from 'better-sqlite3';

import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type * as ConfigTrustStore from './config-trust-store';

const nodeRequire = require;

const encryptionExports = { __esModule: true, encryptionService: { decryptText: mock.fn((text: string) => `decrypted:${text}`) } };
const certificateAuthorities: { applyStandardCertificateAuthorities: Mock<(...args: Array<unknown>) => unknown> } = {
  applyStandardCertificateAuthorities: mock.fn()
};
let toConfigClientCertificates: typeof ConfigTrustStore.toConfigClientCertificates;
let applyLogCertificateAuthorities: typeof ConfigTrustStore.applyLogCertificateAuthorities;

before(() => {
  mockModule(nodeRequire, '../encryption.service', encryptionExports);
  mockModule(nodeRequire, '../utils-certificate-authorities', {
    ...nodeRequire('../utils-certificate-authorities'),
    applyStandardCertificateAuthorities: (...args: Array<unknown>) => certificateAuthorities.applyStandardCertificateAuthorities(...args)
  });
  const configTrustStore = reloadModule<typeof ConfigTrustStore>(nodeRequire, './config-trust-store');
  toConfigClientCertificates = configTrustStore.toConfigClientCertificates;
  applyLogCertificateAuthorities = configTrustStore.applyLogCertificateAuthorities;
});

describe('applyLogCertificateAuthorities', () => {
  let folder: string;

  beforeEach(() => {
    certificateAuthorities.applyStandardCertificateAuthorities = mock.fn();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-trust-store-'));
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('should apply the certification authorities of the setting without the ones revoked in oibus.db, read once', () => {
    const databasePath = path.join(folder, 'oibus.db');
    const database = new Database(databasePath);
    database.exec(
      'CREATE TABLE certificates (id TEXT, name TEXT, format TEXT, certificate TEXT, public_key TEXT, status TEXT, purposes TEXT)'
    );
    database
      .prepare('INSERT INTO certificates (name, format, certificate, public_key, status) VALUES (?, ?, ?, ?, ?)')
      .run('Revoked host key', 'ssh', '', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl', 'revoked');
    database.close();

    applyLogCertificateAuthorities(databasePath);

    const [revocationList] = certificateAuthorities.applyStandardCertificateAuthorities.mock.calls[0].arguments as [
      { findRevoked: (fingerprint: string) => { name: string } | null }
    ];
    // read before oibus.db is closed: removing the folder does not change it
    fs.rmSync(folder, { recursive: true, force: true });
    assert.strictEqual(revocationList.findRevoked('SHA256:unknown'), null);
  });

  it('should apply all of them without oibus.db or when it cannot be read', () => {
    applyLogCertificateAuthorities(undefined);
    applyLogCertificateAuthorities(path.join(folder, 'missing.db'));

    assert.deepStrictEqual(
      certificateAuthorities.applyStandardCertificateAuthorities.mock.calls.map(call => call.arguments),
      [[null], [null]]
    );
  });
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
      'CREATE TABLE certificates (id TEXT, name TEXT, kind TEXT, status TEXT, purposes TEXT, certificate TEXT, certificate_chain TEXT, private_key TEXT, expiry TEXT)'
    );
  });

  afterEach(() => {
    database.close();
  });

  it('should give the certificate followed by its chain, and its private key decrypted', () => {
    insert('client', {});
    insert('no-chain', { certificate_chain: null });
    const getClientCertificate = toConfigClientCertificates(database);

    assert.deepStrictEqual(getClientCertificate('client'), { cert: 'CERT\nCHAIN', key: 'decrypted:KEY', expired: null });
    assert.deepStrictEqual(getClientCertificate('no-chain'), { cert: 'CERT', key: 'decrypted:KEY', expired: null });

    // expired: still presented, the syslog server decides
    database.prepare("UPDATE certificates SET expiry = '2020-01-01T00:00:00.000Z' WHERE id = 'client'").run();
    assert.strictEqual(
      getClientCertificate('client').expired,
      'The certificate "name-client" that OIBus presents expired on 2020-01-01T00:00:00.000Z: renew it'
    );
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

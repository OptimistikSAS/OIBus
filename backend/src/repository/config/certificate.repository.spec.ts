import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Database } from 'better-sqlite3';

import type { OIBusAttribute } from '../../../shared/model/connector/form.model';

import type { Certificate } from '../../model/certificate.model';
import type AuditService from '../../service/audit.service';
import { northManifestList } from '../../service/north-manifests';
import { southManifestList } from '../../service/south-manifests';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createAuditServiceMock, stripAuditFields } from '../../tests/utils/test-utils';
import CertificateRepository from './certificate.repository';

const TEST_DB_PATH = 'src/tests/test-config-certificate.db';

let database: Database;
describe('CertificateRepository', () => {
  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  let repository: CertificateRepository;
  let auditService: Mocked<AuditService>;
  beforeEach(() => {
    auditService = createAuditServiceMock();
    repository = new CertificateRepository(database, auditService);
  });

  /** The arguments of every audit record made in the test. */
  const recorded = () => auditService.record.mock.calls.map(call => call.arguments);

  it('should find what uses a certificate, by the certificateId, trustedCertificateId or trustedHostKeyId of the settings at any depth', () => {
    const certificateId = testData.certificates.list[0].id;
    const setSettings = (table: string, column: string, id: string, settings: object) =>
      database.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?;`).run(JSON.stringify(settings), id);
    setSettings('south_connectors', 'settings', testData.south.list[0].id, { certificateId });
    setSettings('south_connectors', 'settings', testData.south.list[1].id, { authentication: { type: 'cert', certificateId } });
    // another certificate, or the same value under another key
    setSettings('south_connectors', 'settings', testData.south.list[2].id, { certificateId: 'other', name: certificateId });
    setSettings('north_connectors', 'settings', testData.north.list[0].id, { specificSettings: { trustedCertificateId: certificateId } });
    setSettings('history_queries', 'north_settings', testData.historyQueries.list[0].id, { certificateId });
    setSettings('history_queries', 'south_settings', testData.historyQueries.list[1].id, { trustedHostKeyId: certificateId });
    database.prepare(`UPDATE engines SET https_certificate_id = ?;`).run(certificateId);
    database
      .prepare(
        `UPDATE engines SET proxy_enabled = 1, proxy_https_enabled = 1, proxy_https_certificate_id = ?, forward_proxy_enabled = 1, ` +
          `forward_proxy_url = 'https://upstream', forward_proxy_certificate_validation = 'trusted', forward_proxy_trusted_certificate_id = ?;`
      )
      .run(certificateId, certificateId);
    database
      .prepare(`UPDATE registrations SET host = 'https://oia', certificate_validation = 'trusted', trusted_certificate_id = ?;`)
      .run(certificateId);
    const registrationHost = (database.prepare('SELECT host FROM registrations;').get() as { host: string }).host;

    // ordered by type, then name
    assert.deepStrictEqual(repository.findUsages(certificateId), [
      { type: 'forward-proxy', id: null, name: testData.engine.settings.general.name, purpose: 'trust' },
      // the names in binary order
      { type: 'history-query', id: testData.historyQueries.list[1].id, name: testData.historyQueries.list[1].name, purpose: 'trust' },
      {
        type: 'history-query',
        id: testData.historyQueries.list[0].id,
        name: testData.historyQueries.list[0].name,
        purpose: 'client-authentication'
      },
      { type: 'north', id: testData.north.list[0].id, name: testData.north.list[0].name, purpose: 'trust' },
      { type: 'proxy-server', id: null, name: testData.engine.settings.general.name, purpose: 'server-authentication' },
      { type: 'registration', id: null, name: registrationHost, purpose: 'trust' },
      { type: 'south', id: testData.south.list[0].id, name: testData.south.list[0].name, purpose: 'client-authentication' },
      { type: 'south', id: testData.south.list[1].id, name: testData.south.list[1].name, purpose: 'client-authentication' },
      { type: 'web-server', id: null, name: testData.engine.settings.general.name, purpose: 'server-authentication' }
    ]);
    assert.deepStrictEqual(repository.findAllUsages().get('other'), [
      { type: 'south', id: testData.south.list[2].id, name: testData.south.list[2].name, purpose: 'client-authentication' }
    ]);
    assert.deepStrictEqual(repository.findUsages('unused'), []);

    // only what uses it now: not the connectors disabled, the history queries which are not running, nor a web server over HTTP
    const activeUsages = () =>
      (repository.findAllUsages(true).get(certificateId) ?? [])
        .filter(({ type }) => ['south', 'north', 'history-query', 'web-server'].includes(type))
        .map(({ type }) => type);
    database.exec(`UPDATE south_connectors SET enabled = 0; UPDATE north_connectors SET enabled = 0;`);
    database.exec(`UPDATE history_queries SET status = 'PAUSED'; UPDATE engines SET https_enabled = 0;`);
    assert.deepStrictEqual(activeUsages(), []);
    assert.strictEqual(repository.findUsages(certificateId).length, 9);
    database.exec(`UPDATE south_connectors SET enabled = 1; UPDATE north_connectors SET enabled = 1;`);
    database.exec(`UPDATE history_queries SET status = 'RUNNING'; UPDATE engines SET https_enabled = 1;`);
    assert.deepStrictEqual(activeUsages(), ['history-query', 'history-query', 'north', 'south', 'south', 'web-server']);

    // without TLS, the registration validates no certificate
    database.prepare(`UPDATE registrations SET host = 'http://oia';`).run();
    assert.ok(!repository.findUsages(certificateId).some(usage => usage.type === 'registration'));

    // without TLS, the forward proxy validates no certificate; a proxy server disabled uses none
    database.prepare(`UPDATE engines SET forward_proxy_url = 'http://upstream';`).run();
    assert.ok(!repository.findUsages(certificateId).some(usage => usage.type === 'forward-proxy'));
    database.prepare(`UPDATE engines SET proxy_enabled = 0, forward_proxy_url = 'https://upstream';`).run();
    assert.ok(!repository.findUsages(certificateId).some(usage => usage.type === 'proxy-server' || usage.type === 'forward-proxy'));

    database.prepare(`UPDATE engines SET https_certificate_id = NULL;`).run();
    database
      .prepare(
        `UPDATE engines SET proxy_https_enabled = 0, proxy_https_certificate_id = NULL, forward_proxy_enabled = 0, forward_proxy_url = NULL, ` +
          `forward_proxy_certificate_validation = 'standard', forward_proxy_trusted_certificate_id = NULL;`
      )
      .run();
    database.prepare(`UPDATE registrations SET host = 'https://oia', certificate_validation = 'standard';`).run();
    assert.ok(!repository.findUsages(certificateId).some(usage => usage.type === 'web-server' || usage.type === 'registration'));
  });

  it('should find the export of the logs to Loki over https:// or to syslog over TLS using a certificate', () => {
    const [trusted, client] = [testData.certificates.list[0].id, testData.certificates.list[1].id];
    const engineName = (database.prepare('SELECT name FROM engines;').get() as { name: string }).name;
    const logUsages = (certificateId: string) =>
      repository.findUsages(certificateId).filter(usage => usage.type === 'loki' || usage.type === 'syslog');
    const setLoki = (address: string, level = 'info', validation = 'trusted') =>
      database
        .prepare(
          `UPDATE engines SET log_loki_address = ?, log_loki_level = ?, log_loki_certificate_validation = ?, log_loki_trusted_certificate_id = ?;`
        )
        .run(address, level, validation, trusted);
    const setSyslog = (protocol: string, level = 'info', host = 'syslog', validation = 'trusted') =>
      database
        .prepare(
          `UPDATE engines SET log_syslog_protocol = ?, log_syslog_level = ?, log_syslog_host = ?, log_syslog_certificate_validation = ?, ` +
            `log_syslog_trusted_certificate_id = ?, log_syslog_client_certificate_id = ?;`
        )
        .run(protocol, level, host, validation, trusted, client);

    setLoki('https://loki:3100');
    setSyslog('tls');
    assert.deepStrictEqual(logUsages(trusted), [
      { type: 'loki', id: null, name: engineName, purpose: 'trust' },
      { type: 'syslog', id: null, name: engineName, purpose: 'trust' }
    ]);
    assert.deepStrictEqual(logUsages(client), [{ type: 'syslog', id: null, name: engineName, purpose: 'client-authentication' }]);

    // the standard validation validates against no certificate of the store, but syslog still presents its client certificate
    setLoki('https://loki:3100', 'info', 'standard');
    setSyslog('tls', 'info', 'syslog', 'standard');
    assert.deepStrictEqual(logUsages(trusted), []);
    assert.strictEqual(logUsages(client).length, 1);

    // without TLS, or without exporting the logs, no certificate is used
    setLoki('http://loki:3100');
    setSyslog('tcp');
    assert.deepStrictEqual([...logUsages(trusted), ...logUsages(client)], []);
    setLoki('https://loki:3100', 'silent');
    setSyslog('tls', 'silent');
    assert.deepStrictEqual([...logUsages(trusted), ...logUsages(client)], []);
    setSyslog('tls', 'info', '');
    assert.deepStrictEqual([...logUsages(trusted), ...logUsages(client)], []);
    setLoki('http://loki:3100', 'info', 'standard');
    setSyslog('udp4', 'silent', '', 'standard');
  });

  it('should find the registration using a certificate to validate its https:// proxy', () => {
    const certificateId = testData.certificates.list[0].id;
    const setProxy = (url: string, enabled = 1, validation = 'trusted') =>
      database
        .prepare(
          `UPDATE registrations SET use_proxy = ?, proxy_url = ?, proxy_certificate_validation = ?, proxy_trusted_certificate_id = ?;`
        )
        .run(enabled, url, validation, certificateId);
    const registrationHost = (database.prepare('SELECT host FROM registrations;').get() as { host: string }).host;
    // the previous tests leave other usages
    const registrationUsages = () => repository.findUsages(certificateId).filter(usage => usage.type === 'registration');

    setProxy('https://proxy:3128');
    assert.deepStrictEqual(registrationUsages(), [{ type: 'registration', id: null, name: registrationHost, purpose: 'trust' }]);
    // listed once when the registration also validates OIAnalytics against it
    database
      .prepare(`UPDATE registrations SET host = ?, certificate_validation = 'trusted', trusted_certificate_id = ?;`)
      .run(registrationHost.replace(/^http:/, 'https:'), certificateId);
    assert.strictEqual(registrationUsages().length, 1);
    database
      .prepare(`UPDATE registrations SET host = ?, certificate_validation = 'standard', trusted_certificate_id = NULL;`)
      .run(registrationHost);

    // without TLS, an unused proxy, or the standard validation, the proxy validates no certificate
    setProxy('http://proxy:3128');
    assert.deepStrictEqual(registrationUsages(), []);
    setProxy('https://proxy:3128', 0);
    assert.deepStrictEqual(registrationUsages(), []);
    setProxy('https://proxy:3128', 1, 'standard');
    assert.deepStrictEqual(registrationUsages(), []);
  });

  it('should rely on manifests naming every certificate field certificateId (trustedCertificateId or trustedHostKeyId when trusted), and giving none to the items', () => {
    const certificateKeys = (attribute: OIBusAttribute): Array<string> => {
      switch (attribute.type) {
        case 'certificate':
          return [`${attribute.purpose}:${attribute.key}`];
        case 'object':
          return attribute.attributes.flatMap(certificateKeys);
        case 'array':
          return certificateKeys(attribute.rootAttribute);
        default:
          return [];
      }
    };
    const manifests = [...southManifestList, ...northManifestList];
    assert.ok(manifests.flatMap(manifest => certificateKeys(manifest.settings)).length > 0);
    // the usages tell the purpose of a certificate from its key
    assert.deepStrictEqual([...new Set(manifests.flatMap(manifest => certificateKeys(manifest.settings)))].sort(), [
      'client-authentication:certificateId',
      'trust:trustedCertificateId',
      'trust:trustedHostKeyId'
    ]);
    assert.deepStrictEqual(
      southManifestList.flatMap(manifest => certificateKeys(manifest.items.rootAttribute)),
      []
    );
  });

  it('should properly find all certificates', () => {
    const result = repository.list().map(stripAuditFields);
    const expected = testData.certificates.list.map(stripAuditFields);
    assert.strictEqual(result.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      assert.deepStrictEqual(result[i], expected[i]);
    }
  });

  it('should properly find a certificate by its ID', () => {
    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.certificates.list[0].id)),
      stripAuditFields(testData.certificates.list[0])
    );
    assert.strictEqual(repository.findById('bad id'), null);
  });

  it('should create a certificate', () => {
    const createCertificate: Certificate = { ...JSON.parse(JSON.stringify(testData.certificates.list[0])), id: 'new id' };
    const created = repository.create(createCertificate);
    assert.deepStrictEqual(stripAuditFields(repository.findById('new id')), stripAuditFields(createCertificate));

    assert.deepStrictEqual(recorded(), [
      ['certificate', created.id, 'CREATE', null, { ...created, privateKey: '<changed>' }, created.createdBy]
    ]);
    // The private key itself must never be persisted in the audit trail, only the fact that it is set
    assert.notStrictEqual((recorded()[0][4] as { privateKey: string }).privateKey, created.privateKey);
  });

  it('should keep the origin of a certification authority of Node.js or of the operating system revoked in OIBus', () => {
    const revokedAuthority: Certificate = {
      ...JSON.parse(JSON.stringify(testData.certificates.list[0])),
      id: 'authority id',
      kind: 'trusted',
      origin: 'nodejs',
      privateKey: ''
    };
    repository.create(revokedAuthority);

    assert.strictEqual(repository.findById('authority id')!.origin, 'nodejs');
    assert.ok(repository.list().some(certificate => certificate.id === 'authority id' && certificate.origin === 'nodejs'));
  });

  it('should create a trusted certificate, without private key', () => {
    const trusted: Certificate = {
      ...JSON.parse(JSON.stringify(testData.certificates.list[0])),
      id: 'trusted id',
      kind: 'trusted',
      privateKey: ''
    };
    repository.create(trusted);

    assert.deepStrictEqual(stripAuditFields(repository.findById('trusted id')), stripAuditFields(trusted));
  });

  it('should update a certificate', () => {
    const updateCertificate: Certificate = {
      ...JSON.parse(JSON.stringify(testData.certificates.list[0])),
      id: 'new id',
      expiry: testData.constants.dates.DATE_2,
      publicKey: 'new public key',
      privateKey: 'new private key'
    };
    const before = repository.findById(updateCertificate.id);
    repository.update(updateCertificate);
    const result = repository.findById(updateCertificate.id)!;
    assert.strictEqual(result.expiry, updateCertificate.expiry);
    assert.strictEqual(result.publicKey, updateCertificate.publicKey);
    assert.strictEqual(result.privateKey, updateCertificate.privateKey);

    assert.deepStrictEqual(recorded(), [
      [
        'certificate',
        updateCertificate.id,
        'UPDATE',
        { ...before, privateKey: '' },
        { ...result, privateKey: '<changed>' },
        updateCertificate.updatedBy
      ]
    ]);
    // The private key itself must never be persisted in the audit trail, before or after
    assert.notStrictEqual((recorded()[0][3] as { privateKey: string }).privateKey, before!.privateKey);
    assert.notStrictEqual((recorded()[0][4] as { privateKey: string }).privateKey, result.privateKey);
  });

  it('should update name, description and purposes certificate', () => {
    const before = repository.findById('new id');
    repository.updateNameDescriptionAndPurposes('new id', 'new name', 'new description', ['client-authentication'], 'userTest');
    const result = repository.findById('new id')!;
    assert.strictEqual(result.name, 'new name');
    assert.strictEqual(result.description, 'new description');
    assert.deepStrictEqual(result.purposes, ['client-authentication']);
    assert.strictEqual(result.updatedBy, 'userTest');

    assert.deepStrictEqual(recorded(), [
      ['certificate', 'new id', 'UPDATE', { ...before, privateKey: '' }, { ...result, privateKey: '' }, 'userTest']
    ]);
  });

  it('should revoke a certificate, keeping it with who revoked it, when and why', () => {
    const before = repository.findById('new id');
    repository.revoke('new id', 'leaked', 'userTest');
    const result = repository.findById('new id')!;
    assert.strictEqual(result.status, 'revoked');
    assert.strictEqual(result.revokedBy, 'userTest');
    assert.strictEqual(result.revocationReason, 'leaked');
    assert.ok(result.revokedAt);
    assert.strictEqual(result.updatedBy, 'userTest');

    assert.deepStrictEqual(recorded(), [
      ['certificate', 'new id', 'UPDATE', { ...before, privateKey: '' }, { ...result, privateKey: '' }, 'userTest']
    ]);
  });

  it('should reinstate a certificate revoked by mistake, forgetting who revoked it', () => {
    const before = repository.findById('new id');
    repository.reinstate('new id', 'otherUser');
    const result = repository.findById('new id')!;
    assert.strictEqual(result.status, 'active');
    assert.strictEqual(result.revokedAt, null);
    assert.strictEqual(result.revokedBy, null);
    assert.strictEqual(result.revocationReason, null);
    assert.strictEqual(result.updatedBy, 'otherUser');

    // the audit trail keeps the revocation
    assert.deepStrictEqual(recorded(), [
      ['certificate', 'new id', 'UPDATE', { ...before, privateKey: '' }, { ...result, privateKey: '' }, 'otherUser']
    ]);
    assert.strictEqual((recorded()[0][3] as { revokedBy: string }).revokedBy, 'userTest');
  });

  it('should keep the format, purposes and missing expiry of an SSH host key', () => {
    const hostKey: Certificate = {
      ...JSON.parse(JSON.stringify(testData.certificates.list[0])),
      id: 'ssh id',
      kind: 'trusted',
      format: 'ssh',
      purposes: ['trust'],
      publicKey: 'ssh-ed25519 AAAA',
      privateKey: '',
      certificate: '',
      expiry: null
    };
    repository.create(hostKey);

    assert.deepStrictEqual(stripAuditFields(repository.findById('ssh id')), stripAuditFields(hostKey));
  });

  it('should delete certificate', () => {
    const before = repository.findById('new id');
    repository.delete('new id', 'userTest');
    assert.strictEqual(repository.findById('new id'), null);

    assert.deepStrictEqual(recorded(), [['certificate', 'new id', 'DELETE', { ...before, privateKey: '' }, null, 'userTest']]);
  });
});

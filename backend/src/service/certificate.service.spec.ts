import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import tls from 'node:tls';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { CertificateCommandDTO } from '../../shared/model/api/certificate.model';
import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { CertificateUsage } from '../../shared/model/domain/certificate.model';

import type { Certificate, CertificateChangeListener, CertificateImportCommand } from '../model/certificate.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type CertificateRepository from '../repository/config/certificate.repository';
import LoggerMock from '../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate, type TestCertificate } from '../tests/utils/certificate-utils';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked } from '../tests/utils/test-utils';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import {
  certificateImportSchema,
  certificatePrivateKeyExportSchema,
  certificateRevokeSchema,
  certificateSchema,
  sshHostKeyImportSchema
} from '../web-server/controllers/validators/oibus-validation-schema';
import CertificateService, { assertCertificateUsable, toCertificateDTO } from './certificate.service';
import { encryptionService } from './encryption.service';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import { certificateContentToPem, certificatePemToDer, readCertificate, splitPemChain } from './utils-certificate';
import { applyStandardCertificateAuthorities } from './utils-certificate-authorities';
import { toCertificateKeyFingerprint, toSshHostKeyServerIdentity, toX509ServerIdentity } from './utils-server-identity';
import { clearReachedServers, toTlsTrust } from './utils-tls';

/** The identity of a server presenting this certificate (PEM), as a connection test shows it */
const x509Identity = (pem: string) => toX509ServerIdentity(new crypto.X509Certificate(pem).raw);

const generateSelfSignedCertificate = async (commonName: string): Promise<{ pem: string; privateKeyPem: string }> => {
  const { certificate, privateKey } = await createTestCertificate(commonName);
  return { pem: certificate, privateKeyPem: privateKey };
};

/** An EC certificate of a certification authority (CA:TRUE), valid until 2126: the certificates OIBus trusts may not be RSA */
const EC_CA_PEM = `-----BEGIN CERTIFICATE-----
MIIBmTCCAT+gAwIBAgIUD3pRmb8+yx3pRHal3wu7tO38aDEwCgYIKoZIzj0EAwIw
ITEfMB0GA1UEAwwWT0lCdXMgdGVzdCBpbnRlcm5hbCBDQTAgFw0yNjExMjYyMjAw
NTFaGA8yMTI2MTEwMjIyMDA1MVowITEfMB0GA1UEAwwWT0lCdXMgdGVzdCBpbnRl
cm5hbCBDQTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABNj2d8+b3cSGEiHJ7TTh
JaSw/ja9Je8VClY/fSNZfMdj+krB6W7YMx6LuRLv7+xKB9yK4821yvOrwBKqSpwC
mIujUzBRMB0GA1UdDgQWBBR8ereQLC5aOt1HXp0rcmmZjDRi4jAfBgNVHSMEGDAW
gBR8ereQLC5aOt1HXp0rcmmZjDRi4jAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49
BAMCA0gAMEUCIQCqtFcCQG03F/eVuxoZjAHvqfMGXc0AzUM85eVUoMjVSAIgXZuV
m/Z0ClXZGLQnZFMl85Um7U4fEfBsTSrMxGSIe2M=
-----END CERTIFICATE-----
`;
const EC_CA_FINGERPRINT = 'DD:2D:19:AD:56:3D:B4:7E:87:00:FF:EE:EF:A7:99:FA:4C:DC:B6:EC:99:81:A8:BA:77:56:C5:C4:2A:68:46:73';

describe('Certificate Service', () => {
  let decryptTextMock: Mock<(text: string) => string>;
  let generateSelfSignedCertificateMock: Mock<typeof encryptionService.generateSelfSignedCertificate>;
  let validator: Mocked<JoiValidator>;
  let certificateRepository: Mocked<CertificateRepository>;
  let oIAnalyticsMessageService: Mocked<OIAnalyticsMessageService>;
  let logger: LoggerMock;
  let service: CertificateService;
  let certPem: string;
  let privateKeyPem: string;
  let certificateChainPem: string;

  const importCommand = (overrides: Partial<CertificateImportCommand> = {}): CertificateImportCommand => ({
    name: 'Imported certificate',
    description: 'An imported certificate',
    certificateContent: Buffer.from(certPem),
    privateKeyContent: Buffer.from(privateKeyPem),
    privateKeyPassphrase: null,
    certificateChainContent: null,
    ...overrides
  });

  const storedCertificate = (certificateChain: string | null) => ({
    ...testData.certificates.list[0],
    certificate: certPem,
    certificateChain
  });

  before(async () => {
    const generated = await generateSelfSignedCertificate('oibus-test');
    certPem = generated.pem;
    privateKeyPem = generated.privateKeyPem;
    certificateChainPem = (await generateSelfSignedCertificate('oibus-ca')).pem;
  });

  beforeEach(() => {
    validator = createMock<JoiValidator>();
    certificateRepository = createMock<CertificateRepository>({ findUsages: () => [], list: () => [] });
    generateSelfSignedCertificateMock = mock.method(encryptionService, 'generateSelfSignedCertificate', async () => ({
      public: 'public',
      private: 'private',
      cert: certPem
    }));
    mock.method(encryptionService, 'encryptText', (text: string) => text);
    decryptTextMock = mock.method(encryptionService, 'decryptText', (text: string) => text);
    oIAnalyticsMessageService = createMock<OIAnalyticsMessageService>();
    logger = new LoggerMock();
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });

    service = new CertificateService(validator, certificateRepository, oIAnalyticsMessageService, logger);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should give a certificate with its private key decrypted', () => {
    certificateRepository.findById.mock.mockImplementation(() => ({
      ...testData.certificates.list[0],
      certificateChain: 'chain',
      privateKey: 'encrypted private key'
    }));

    assert.deepStrictEqual(service.getKeyPair(testData.certificates.list[0].id, 'client-authentication'), {
      name: testData.certificates.list[0].name,
      certificate: testData.certificates.list[0].certificate,
      certificateChain: 'chain',
      privateKey: 'encrypted private key'
    });
    // decrypted by the encryption service
    assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted private key']);
  });

  describe('key pair of a usage accepting some key types', () => {
    const rsaOnly = { accepted: ['rsa'], usage: 'OPC UA' } as const;
    let ecCertificatePem: string;

    before(async () => {
      ecCertificatePem = (await createTestCertificate('EC', { keyType: 'ec' })).certificate;
    });

    it('should give a certificate of a key type the usage accepts', () => {
      certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: certPem }));

      assert.strictEqual(service.getKeyPair(testData.certificates.list[0].id, 'client-authentication', rsaOnly).certificate, certPem);
    });

    it('should not give a certificate of a key type the usage does not accept', () => {
      certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: ecCertificatePem }));

      assert.throws(
        () => service.getKeyPair(testData.certificates.list[0].id, 'client-authentication', rsaOnly),
        new OIBusValidationError(`Certificate "${testData.certificates.list[0].name}" has an EC key: OPC UA only accepts RSA certificates`)
      );
    });

    it('should not give a certificate whose key type cannot be read', () => {
      certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: '' }));

      assert.throws(
        () => service.getKeyPair(testData.certificates.list[0].id, 'server-authentication', { accepted: ['rsa', 'ec'], usage: 'HTTPS' }),
        new OIBusValidationError(
          `Certificate "${testData.certificates.list[0].name}" has an unknown key: HTTPS only accepts RSA or EC certificates`
        )
      );
    });
  });

  it('should not give a certificate which does not exist', () => {
    certificateRepository.findById.mock.mockImplementation(() => null);

    assert.throws(() => service.getKeyPair('unknown', 'client-authentication'), new NotFoundError('Certificate "unknown" not found'));
  });

  it('should not give a revoked certificate, or one without the purpose asked', () => {
    const revoked: Certificate = {
      ...testData.certificates.list[0],
      status: 'revoked',
      revokedAt: '2026-06-01T00:00:00Z',
      revokedBy: 'admin',
      revocationReason: 'leaked'
    };
    certificateRepository.findById.mock.mockImplementation(() => revoked);
    assert.throws(
      () => service.getKeyPair(revoked.id, 'client-authentication'),
      new OIBusValidationError(`Certificate "${revoked.name}" was revoked on 2026-06-01T00:00:00Z (leaked): select another certificate`)
    );

    certificateRepository.findById.mock.mockImplementation(() => ({
      ...testData.certificates.list[0],
      purposes: ['client-authentication']
    }));
    assert.throws(
      () => service.getKeyPair(revoked.id, 'server-authentication'),
      new OIBusValidationError(`Certificate "${revoked.name}" is not meant for authenticating OIBus as a server`)
    );
  });

  it('should give a trusted certificate to validate a server against, unless revoked or not meant to trust', () => {
    const trusted: Certificate = { ...testData.certificates.list[0], kind: 'trusted', purposes: ['trust'], privateKey: '' };
    certificateRepository.findById.mock.mockImplementation(() => trusted);
    assert.strictEqual(service.getTrustedCertificate(trusted.id), trusted);

    certificateRepository.findById.mock.mockImplementation(() => ({ ...trusted, status: 'revoked', revokedAt: '2026-06-01T00:00:00Z' }));
    assert.throws(() => service.getTrustedCertificate(trusted.id), {
      message: `Certificate "${trusted.name}" was revoked on 2026-06-01T00:00:00Z: select another certificate`
    });

    certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
    assert.throws(() => service.getTrustedCertificate(trusted.id), {
      message: `Certificate "${trusted.name}" is not meant for trusting a server`
    });
    assert.throws(() => assertCertificateUsable(testData.certificates.list[0], 'trust'));
  });

  it('should list all certificated', () => {
    certificateRepository.list.mock.mockImplementationOnce(() => testData.certificates.list);

    const result = service.list();

    assert.strictEqual(certificateRepository.list.mock.calls.length, 1);
    assert.deepStrictEqual(result, testData.certificates.list);
  });

  it('should find a certificate by id', () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    const result = service.findById(testData.certificates.list[0].id);

    assert.deepStrictEqual(certificateRepository.findById.mock.calls[0].arguments, [testData.certificates.list[0].id]);
    assert.deepStrictEqual(result, testData.certificates.list[0]);
  });

  it('should not get if the certificate is not found', () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => null);

    assert.throws(() => service.findById(testData.certificates.list[0].id), {
      message: `Certificate "${testData.certificates.list[0].id}" not found`
    });

    assert.deepStrictEqual(certificateRepository.findById.mock.calls[0].arguments, [testData.certificates.list[0].id]);
    assert.strictEqual(certificateRepository.update.mock.calls.length, 0);
  });

  it('should create a certificate', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    const result = await service.create(testData.certificates.command, 'userTest');

    assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [certificateSchema, testData.certificates.command]);
    const createArgs = certificateRepository.create.mock.calls[0].arguments[0];
    assert.ok(createArgs.id);
    assert.strictEqual(createArgs.name, testData.certificates.command.name);
    assert.strictEqual(createArgs.description, testData.certificates.command.description);
    assert.strictEqual(createArgs.publicKey, 'public');
    assert.strictEqual(createArgs.privateKey, 'private');
    assert.strictEqual(createArgs.certificate, certPem);
    assert.strictEqual(createArgs.certificateChain, null);
    assert.strictEqual(createArgs.expiry, readCertificate(certPem).expiry);
    assert.strictEqual(createArgs.createdBy, 'userTest');
    assert.strictEqual(createArgs.updatedBy, 'userTest');
    // presented as a server and as a client when the command gives no purpose
    assert.deepStrictEqual(createArgs.purposes, ['server-authentication', 'client-authentication']);
    assert.strictEqual(createArgs.format, 'x509');
    assert.strictEqual(createArgs.status, 'active');
    assert.deepStrictEqual(result, testData.certificates.list[0]);
  });

  it('should create a certificate with the purposes asked for, which must be presentation purposes', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    await service.create({ ...testData.certificates.command, purposes: ['client-authentication'] }, 'userTest');
    assert.deepStrictEqual(certificateRepository.create.mock.calls[0].arguments[0].purposes, ['client-authentication']);

    await assert.rejects(service.create({ ...testData.certificates.command, purposes: ['trust'] }, 'userTest'), {
      message: 'A certificate with its private key is presented by OIBus: it cannot be used to trust a server'
    });
    await assert.rejects(service.create({ ...testData.certificates.command, purposes: [] }, 'userTest'), {
      message: 'A certificate must have at least one purpose'
    });
  });

  it('should create a certificate of the key type asked for', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);
    const command: CertificateCommandDTO = {
      ...testData.certificates.command,
      options: { ...testData.certificates.command.options!, keyType: 'ec', keySize: 384 }
    };

    await service.create(command, 'userTest');

    assert.strictEqual(generateSelfSignedCertificateMock.mock.calls[0].arguments[0].keyType, 'ec');
    assert.strictEqual(generateSelfSignedCertificateMock.mock.calls[0].arguments[0].keySize, 384);
  });

  it('should create a self-signed certificate without validating its options', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);
    const options = { ...testData.certificates.command.options!, countryName: '', organizationName: '' };

    const result = await service.createSelfSigned('name', 'description', options, 'system');

    assert.strictEqual(validator.validate.mock.calls.length, 0);
    const createArgs = certificateRepository.create.mock.calls[0].arguments[0];
    assert.strictEqual(createArgs.name, 'name');
    assert.strictEqual(createArgs.description, 'description');
    assert.strictEqual(createArgs.certificate, certPem);
    assert.strictEqual(createArgs.createdBy, 'system');
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(result, testData.certificates.list[0]);
  });

  it('should update a certificate', async () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => testData.certificates.list[0]);
    const command: CertificateCommandDTO = JSON.parse(JSON.stringify(testData.certificates.command));
    command.regenerateCertificate = true;

    await service.update(testData.certificates.list[0].id, command, 'userTest');

    assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [certificateSchema, command]);
    assert.deepStrictEqual(certificateRepository.findById.mock.calls[0].arguments, [testData.certificates.list[0].id]);
    assert.deepStrictEqual(certificateRepository.update.mock.calls[0].arguments, [
      {
        id: testData.certificates.list[0].id,
        name: command.name,
        description: command.description,
        purposes: testData.certificates.list[0].purposes,
        publicKey: 'public',
        privateKey: 'private',
        certificate: certPem,
        certificateChain: null,
        expiry: readCertificate(certPem).expiry,
        updatedBy: 'userTest'
      }
    ]);
  });

  it('should restart what uses a certificate regenerated, not one renamed', async () => {
    const renewed: Certificate = { ...testData.certificates.list[0], certificate: certPem };
    // read before regenerating it, then once regenerated
    certificateRepository.findById.mock.mockImplementationOnce(() => testData.certificates.list[0], 0);
    certificateRepository.findById.mock.mockImplementationOnce(() => renewed, 1);
    const usages: Array<CertificateUsage> = [
      { type: 'north', id: 'northId', name: 'MQTT', purpose: 'client-authentication' },
      { type: 'syslog', id: null, name: 'OIBus', purpose: 'client-authentication' }
    ];
    certificateRepository.findUsages.mock.mockImplementation(() => usages);
    const listener = mock.fn<CertificateChangeListener>(async () => undefined);
    service.setChangeListener(listener);

    await service.update(testData.certificates.list[0].id, { ...testData.certificates.command, regenerateCertificate: true }, 'userTest');
    assert.deepStrictEqual(
      listener.mock.calls.map(call => call.arguments),
      [[usages, 'renewed', renewed]]
    );
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.callCount(), 1);

    certificateRepository.findById.mock.mockImplementationOnce(() => testData.certificates.list[0]);
    await service.update(testData.certificates.list[0].id, { ...testData.certificates.command, regenerateCertificate: false }, 'userTest');
    assert.strictEqual(listener.mock.callCount(), 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.callCount(), 2);
  });

  it('should just update name, description and purposes if regenerateCertificate is false', async () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    const command: CertificateCommandDTO = JSON.parse(JSON.stringify(testData.certificates.command));
    command.regenerateCertificate = false;
    command.purposes = ['server-authentication'];
    await service.update(testData.certificates.list[0].id, command, 'userTest');
    assert.deepStrictEqual(certificateRepository.updateNameDescriptionAndPurposes.mock.calls[0].arguments, [
      testData.certificates.list[0].id,
      command.name,
      command.description,
      ['server-authentication'],
      'userTest'
    ]);
  });

  it('should not remove a purpose a usage of the certificate needs', async () => {
    certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
    certificateRepository.findUsages.mock.mockImplementation(() => [
      { type: 'web-server', id: null, name: 'OIBus', purpose: 'server-authentication' }
    ]);

    await assert.rejects(
      service.update(
        testData.certificates.list[0].id,
        { ...testData.certificates.command, regenerateCertificate: false, purposes: ['client-authentication'] },
        'userTest'
      ),
      {
        message:
          `Certificate "${testData.certificates.list[0].name}" is used by the web server (HTTPS) for a purpose it would no longer have: ` +
          'select another certificate there first'
      }
    );
    await assert.rejects(
      service.update(
        testData.certificates.list[0].id,
        { ...testData.certificates.command, regenerateCertificate: false, purposes: ['trust'] },
        'userTest'
      ),
      { message: 'A certificate with its private key is presented by OIBus: it cannot be used to trust a server' }
    );
    assert.strictEqual(certificateRepository.updateNameDescriptionAndPurposes.mock.callCount(), 0);
  });

  it('should not regenerate a revoked certificate', async () => {
    certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], status: 'revoked' }));

    await assert.rejects(
      service.update(testData.certificates.list[0].id, { ...testData.certificates.command, regenerateCertificate: true }, 'userTest'),
      { message: `Certificate "${testData.certificates.list[0].name}" is revoked: create a new certificate instead of regenerating it` }
    );
    assert.strictEqual(certificateRepository.update.mock.callCount(), 0);
  });

  it('should not delete a certificate in use', async () => {
    certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
    certificateRepository.findUsages.mock.mockImplementation(() => [
      { type: 'south', id: 'southId', name: 'OPC UA', purpose: 'client-authentication' },
      { type: 'web-server', id: null, name: 'OIBus', purpose: 'server-authentication' },
      { type: 'registration', id: null, name: 'https://oia', purpose: 'trust' }
    ]);

    await assert.rejects(
      service.delete(testData.certificates.list[0].id, 'userTest'),
      new OIBusValidationError(
        `Certificate "${testData.certificates.list[0].name}" is used by the South connector "OPC UA", the web server (HTTPS), the registration with OIAnalytics: ` +
          'select another certificate there before deleting it'
      )
    );
    assert.strictEqual(certificateRepository.delete.mock.callCount(), 0);
  });

  it('should keep a revoked certificate until it expires', async () => {
    const revoked: Certificate = { ...testData.certificates.list[0], status: 'revoked', expiry: '2100-01-01T00:00:00.000Z' };
    certificateRepository.findById.mock.mockImplementation(() => revoked);
    await assert.rejects(service.delete(revoked.id, 'userTest'), {
      message: `Certificate "${revoked.name}" is revoked: it stays in the store until it expires, so that it cannot be trusted again (reinstate it first to delete it)`
    });

    certificateRepository.findById.mock.mockImplementation(() => ({ ...revoked, format: 'ssh', expiry: null }));
    await assert.rejects(service.delete(revoked.id, 'userTest'), {
      message: `Certificate "${revoked.name}" is revoked: it stays in the store for good, so that it cannot be trusted again (reinstate it first to delete it)`
    });

    // expired (the test data expires in 2020): the engine is told, a certification authority being trusted again
    const expired: Certificate = { ...revoked, expiry: testData.certificates.list[0].expiry };
    certificateRepository.findById.mock.mockImplementation(() => expired);
    const listener = mock.fn<CertificateChangeListener>(async () => undefined);
    service.setChangeListener(listener);
    await service.delete(revoked.id, 'userTest');
    assert.strictEqual(certificateRepository.delete.mock.callCount(), 1);
    assert.deepStrictEqual(listener.mock.calls[0].arguments, [[], 'reinstated', expired]);
  });

  it('should delete a certificate', async () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    await service.delete(testData.certificates.list[0].id, 'userTest');

    assert.deepStrictEqual(certificateRepository.findById.mock.calls[0].arguments, [testData.certificates.list[0].id]);
    assert.deepStrictEqual(certificateRepository.delete.mock.calls[0].arguments, [testData.certificates.list[0].id, 'userTest']);
  });

  it('should import a certificate without a CA chain', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);
    const command = importCommand();

    const result = await service.import(command, 'userTest');

    assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [
      certificateImportSchema,
      { name: command.name, description: command.description }
    ]);
    const createArgs = certificateRepository.create.mock.calls[0].arguments[0];
    assert.ok(createArgs.id);
    assert.strictEqual(createArgs.name, command.name);
    assert.strictEqual(createArgs.description, command.description);
    assert.strictEqual(createArgs.publicKey, readCertificate(certPem).publicKeyPem);
    assert.strictEqual(createArgs.privateKey, privateKeyPem);
    assert.strictEqual(createArgs.certificate, readCertificate(certPem).pem);
    assert.strictEqual(createArgs.certificateChain, null);
    assert.strictEqual(createArgs.expiry, readCertificate(certPem).expiry);
    assert.strictEqual(createArgs.createdBy, 'userTest');
    assert.strictEqual(createArgs.updatedBy, 'userTest');
    // the test certificate has no extended key usage: presented as a server and as a client
    assert.deepStrictEqual(createArgs.purposes, ['server-authentication', 'client-authentication']);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(result, testData.certificates.list[0]);
  });

  it('should import a certificate with a CA chain', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);
    await service.import(importCommand({ certificateChainContent: Buffer.from(certificateChainPem) }), 'userTest');

    const expectedChain = splitPemChain(certificateContentToPem(Buffer.from(certificateChainPem))).join('\n');
    const createArgs = certificateRepository.create.mock.calls[0].arguments[0];
    assert.strictEqual(createArgs.certificateChain, expectedChain);
  });

  it('should import a trusted certificate without private key, of any key algorithm', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    await service.import(importCommand({ certificateContent: Buffer.from(EC_CA_PEM), privateKeyContent: null }), 'userTest');

    const createArgs = certificateRepository.create.mock.calls[0].arguments[0];
    assert.strictEqual(createArgs.kind, 'trusted');
    assert.deepStrictEqual(createArgs.purposes, ['trust']);
    assert.strictEqual(createArgs.privateKey, '');
    assert.strictEqual(createArgs.certificate, EC_CA_PEM);
    assert.strictEqual(createArgs.certificateChain, null);
    assert.strictEqual(createArgs.expiry, '2126-11-02T22:00:51.000Z');
    assert.match(createArgs.publicKey, /^-----BEGIN PUBLIC KEY-----/);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should import a certificate with its private key as presented by OIBus, for the purposes asked', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    await service.import(importCommand({ purposes: ['client-authentication'] }), 'userTest');

    assert.strictEqual(certificateRepository.create.mock.calls[0].arguments[0].kind, 'key-pair');
    assert.deepStrictEqual(certificateRepository.create.mock.calls[0].arguments[0].purposes, ['client-authentication']);
  });

  it('should not import a certificate without private key for a presentation purpose', async () => {
    await assert.rejects(
      service.import(
        importCommand({ certificateContent: Buffer.from(EC_CA_PEM), privateKeyContent: null, purposes: ['client-authentication'] }),
        'userTest'
      ),
      { message: 'A certificate imported without private key is trusted: it cannot be presented by OIBus' }
    );
  });

  it('should not import or trust again a certificate which was revoked', async () => {
    const revoked: Certificate = {
      ...testData.certificates.list[1],
      kind: 'trusted',
      certificate: EC_CA_PEM,
      status: 'revoked',
      revokedAt: '2026-06-01T00:00:00Z'
    };
    certificateRepository.list.mock.mockImplementation(() => [revoked]);
    const refused = {
      message: `This certificate was revoked in the store ("${revoked.name}", on 2026-06-01T00:00:00Z): it cannot be trusted or imported again, reinstate it if it was revoked by mistake`
    };

    await assert.rejects(
      service.import(importCommand({ certificateContent: Buffer.from(EC_CA_PEM), privateKeyContent: null }), 'userTest'),
      refused
    );
    assert.throws(() => service.trustServerIdentity(x509Identity(EC_CA_PEM), 'REST server', 'userTest'), refused);
    await assert.rejects(
      service.saveTrustingServerCertificates('userTest', trust => trust(x509Identity(EC_CA_PEM), 'REST server')),
      refused
    );
    assert.strictEqual(certificateRepository.create.mock.callCount(), 0);
  });

  it('should import an EC certificate with its private key, stored in PKCS#8', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);
    const ec = await createTestCertificate('EC', { keyType: 'ec' });
    const sec1Key = crypto.createPrivateKey(ec.privateKey).export({ type: 'sec1', format: 'pem' });

    await service.import(
      importCommand({ certificateContent: Buffer.from(ec.certificate), privateKeyContent: Buffer.from(sec1Key) }),
      'userTest'
    );

    const created = certificateRepository.create.mock.calls[0].arguments[0];
    assert.strictEqual(created.kind, 'key-pair');
    assert.strictEqual(created.certificate, new crypto.X509Certificate(ec.certificate).toString());
    // encrypted by the encryption service, an identity here
    assert.strictEqual(created.privateKey, ec.privateKey);
  });

  it('should not import a trusted certificate with a chain', async () => {
    await assert.rejects(
      service.import(importCommand({ privateKeyContent: null, certificateChainContent: Buffer.from(certificateChainPem) }), 'userTest'),
      { message: 'A trusted certificate is imported without chain: import each certificate to trust' }
    );
    assert.strictEqual(certificateRepository.create.mock.calls.length, 0);
  });

  it('should not present, regenerate or export the private key of a trusted certificate, which has none', async () => {
    const trusted: Certificate = { ...testData.certificates.list[0], kind: 'trusted', purposes: ['trust'], privateKey: '' };
    certificateRepository.findById.mock.mockImplementation(() => trusted);
    const refused = (operation: string) => ({
      message: `Certificate "${trusted.name}" is a trusted certificate, without private key: cannot ${operation}`
    });

    assert.throws(() => service.getKeyPair(trusted.id, 'client-authentication'), refused('present it'));
    await assert.rejects(
      service.update(trusted.id, { name: 'name', description: '', regenerateCertificate: true, options: null }, 'userTest'),
      refused('regenerate it')
    );
    await assert.rejects(service.exportPrivateKey(trusted.id, 'passphrase', 'userTest'), refused('export its private key'));
    assert.strictEqual(certificateRepository.update.mock.calls.length, 0);
  });

  it('should trust the certificate a server presents, reusing the same trusted certificate of the store', () => {
    certificateRepository.create.mock.mockImplementation(certificate => ({ ...certificate, createdAt: '', updatedAt: '' }));
    certificateRepository.list.mock.mockImplementation(() => [testData.certificates.list[0]]);

    const created = service.trustServerIdentity(x509Identity(EC_CA_PEM), 'REST server', 'userTest');

    assert.strictEqual(created.kind, 'trusted');
    assert.strictEqual(created.format, 'x509');
    assert.deepStrictEqual(created.purposes, ['trust']);
    assert.strictEqual(created.name, 'REST server');
    assert.strictEqual(created.certificate, EC_CA_PEM);
    assert.strictEqual(created.privateKey, '');
    assert.strictEqual(created.createdBy, 'userTest');

    const existing = { ...testData.certificates.list[1], kind: 'trusted' as const, certificate: EC_CA_PEM };
    certificateRepository.list.mock.mockImplementation(() => [testData.certificates.list[0], existing]);
    assert.strictEqual(service.trustServerIdentity(x509Identity(EC_CA_PEM), 'Other server', 'userTest'), existing);
    assert.strictEqual(certificateRepository.create.mock.callCount(), 1);
  });

  it('should not trust an identity without the certificate or the host key it presents, or not its own', () => {
    const identity = x509Identity(EC_CA_PEM);
    const hostKey = toSshHostKeyServerIdentity(
      Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.alloc(36, 1)])
    );

    assert.throws(
      () => service.trustServerIdentity({ ...identity, details: { ...identity.details, certificate: undefined } }, 'REST', 'user'),
      {
        message: `The certificate ${identity.fingerprint} to trust is missing: test the connection again`
      }
    );
    assert.throws(() => service.trustServerIdentity({ ...hostKey, details: { keyType: 'ssh-ed25519' } }, 'SFTP', 'user'), {
      message: `The host key ${hostKey.fingerprint} to trust is missing: test the connection again`
    });
    assert.throws(() => service.trustServerIdentity({ ...identity, fingerprint: 'AB:CD' }, 'REST', 'user'), {
      message: 'The identity to trust does not hold the certificate AB:CD'
    });
    assert.strictEqual(certificateRepository.create.mock.callCount(), 0);
  });

  it('should save trusting certificates of servers, keeping them when the save succeeds', async () => {
    certificateRepository.create.mock.mockImplementation(certificate => ({ ...certificate, createdAt: '', updatedAt: '' }));
    certificateRepository.list.mock.mockImplementation(() => []);

    const saved = await service.saveTrustingServerCertificates('userTest', trust => trust(x509Identity(EC_CA_PEM), 'REST server').id);

    assert.strictEqual(saved, certificateRepository.create.mock.calls[0].arguments[0].id);
    assert.strictEqual(certificateRepository.delete.mock.callCount(), 0);
  });

  it('should remove the certificates a failed save added to the store, but not the ones it reused', async () => {
    let created: Array<Certificate> = [];
    certificateRepository.create.mock.mockImplementation(certificate => {
      const added = { ...certificate, createdAt: '', updatedAt: '' };
      created = [...created, added];
      return added;
    });
    const existing = { ...testData.certificates.list[1], kind: 'trusted' as const, certificate: EC_CA_PEM };
    certificateRepository.list.mock.mockImplementation(() => [existing, ...created]);
    const otherCertificate = (await generateSelfSignedCertificate('other server')).pem;

    await assert.rejects(
      service.saveTrustingServerCertificates('userTest', trust => {
        assert.strictEqual(trust(x509Identity(EC_CA_PEM), 'reused').id, existing.id);
        trust(x509Identity(otherCertificate), 'added');
        throw new Error('save failed');
      }),
      { message: 'save failed' }
    );

    assert.deepStrictEqual(
      certificateRepository.delete.mock.calls.map(call => call.arguments),
      [[created[0].id, 'userTest']]
    );
  });

  it('should tell whether a certificate is a certification authority, with its fingerprint', () => {
    const dto = toCertificateDTO(
      { ...testData.certificates.list[0], kind: 'trusted', certificate: EC_CA_PEM, expiry: '2126-11-02T22:00:51.000Z' },
      id => ({
        id,
        friendlyName: id
      })
    );

    assert.strictEqual(dto.kind, 'trusted');
    assert.strictEqual(dto.validity, 'valid');
    assert.strictEqual(dto.certificationAuthority, true);
    assert.strictEqual(dto.fingerprint, EC_CA_FINGERPRINT);
  });

  it('should reject an import when the private key does not match the certificate', async () => {
    const otherKeyPem = (await generateSelfSignedCertificate('other')).privateKeyPem;

    await assert.rejects(service.import(importCommand({ privateKeyContent: Buffer.from(otherKeyPem) }), 'userTest'), {
      message: 'The private key does not match the certificate public key'
    });
  });

  it('should export a certificate in PEM format without the CA chain', () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => storedCertificate(certificateChainPem));

    const result = service.exportCertificate(testData.certificates.list[0].id, 'PEM', false);

    assert.strictEqual(result.extension, 'pem');
    assert.strictEqual(result.content, certPem);
  });

  it('should export a certificate in PEM format including the CA chain', () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => storedCertificate(certificateChainPem));

    const result = service.exportCertificate(testData.certificates.list[0].id, 'PEM', true);

    assert.strictEqual(result.content, [certPem, certificateChainPem].join(''));
  });

  it('should export a certificate in DER format', () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => storedCertificate(null));

    const result = service.exportCertificate(testData.certificates.list[0].id, 'DER', false);

    assert.strictEqual(result.extension, 'cer');
    assert.deepStrictEqual(result.content, certificatePemToDer(certPem));
  });

  it('should reject exporting the CA chain in DER format', () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => storedCertificate(certificateChainPem));

    assert.throws(() => service.exportCertificate(testData.certificates.list[0].id, 'DER', true), {
      message: 'The CA chain cannot be exported in DER format'
    });
  });

  it('should not export a certificate that does not exist', () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => null);

    assert.throws(() => service.exportCertificate(testData.certificates.list[0].id, 'PEM', false), {
      message: `Certificate "${testData.certificates.list[0].id}" not found`
    });
  });

  it('should export the private key of a certificate', async () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => ({
      ...testData.certificates.list[0],
      name: 'my certificate',
      privateKey: privateKeyPem
    }));

    const result = await service.exportPrivateKey(testData.certificates.list[0].id, 'a-strong-passphrase', 'userTest');

    assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [
      certificatePrivateKeyExportSchema,
      { passphrase: 'a-strong-passphrase' }
    ]);
    assert.ok(result.includes('ENCRYPTED PRIVATE KEY'));
    assert.strictEqual(logger.info.mock.calls.length, 1);
    assert.match(logger.info.mock.calls[0].arguments[0] as string, /my certificate/);
    assert.match(logger.info.mock.calls[0].arguments[0] as string, /userTest/);
  });

  it('should not export the private key of a certificate that does not exist', async () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => null);

    await assert.rejects(service.exportPrivateKey(testData.certificates.list[0].id, 'a-strong-passphrase', 'userTest'), {
      message: `Certificate "${testData.certificates.list[0].id}" not found`
    });
  });

  it('should properly convert to DTO', () => {
    const certificate = testData.certificates.list[0];
    const getUserInfo = (id: string) => ({ id, friendlyName: id });
    const usages: Array<CertificateUsage> = [{ type: 'south', id: 'southId', name: 'South', purpose: 'client-authentication' }];
    assert.deepStrictEqual(toCertificateDTO(certificate, getUserInfo, usages), {
      id: certificate.id,
      name: certificate.name,
      description: certificate.description,
      format: 'x509',
      origin: 'oibus',
      publicKey: certificate.publicKey,
      certificate: certificate.certificate,
      certificateChain: certificate.certificateChain,
      expiry: certificate.expiry,
      kind: 'key-pair',
      purposes: certificate.purposes,
      status: 'active',
      revokedAt: null,
      revokedBy: null,
      revocationReason: null,
      // the test data expires in 2020
      validity: 'expired',
      usages,
      // not a parsable certificate in the test data
      certificationAuthority: false,
      fingerprint: '',
      keyType: null,
      keySize: null,
      keyCurve: null,
      subject: null,
      issuer: null,
      subjectAltNames: [],
      chain: [],
      createdBy: getUserInfo(certificate.createdBy),
      updatedBy: getUserInfo(certificate.updatedBy),
      createdAt: certificate.createdAt,
      updatedAt: certificate.updatedAt
    });
  });

  it('should log the certificates in use which expired or will soon', () => {
    const now = new Date(testData.constants.dates.FAKE_NOW).getTime();
    const inDays = (days: number) => new Date(now + days * 86_400_000).toISOString();
    const certificate = (id: string, expiry: string | null, status: 'active' | 'revoked' = 'active') => ({
      ...testData.certificates.list[0],
      id,
      name: id,
      expiry,
      status
    });
    certificateRepository.list.mock.mockImplementation(() => [
      certificate('expired', inDays(-1)),
      certificate('expiring', inDays(29)),
      certificate('valid', inDays(31)),
      certificate('host-key', null),
      certificate('revoked', inDays(-1), 'revoked'),
      certificate('unused', inDays(-1))
    ]);
    const usage = { type: 'south', id: 'southId', name: 'My South', purpose: 'trust' } as const;
    const webServer = { type: 'web-server', id: null, name: 'OIBus', purpose: 'server-authentication' } as const;
    certificateRepository.findAllUsages.mock.mockImplementation(
      () =>
        new Map([
          ['expired', [usage, webServer]],
          ...['expiring', 'valid', 'host-key', 'revoked'].map(id => [id, [usage]] as [string, Array<typeof usage>])
        ])
    );

    service.logCertificatesToRenew();

    // not what is disabled
    assert.deepStrictEqual(certificateRepository.findAllUsages.mock.calls[0].arguments, [true]);
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(call => call.arguments[0]),
      [
        `Certificate "expired" (expired) expired on ${inDays(-1)}: renew it, or select another one, for the South connector "My South", the web server (HTTPS)`,
        `Certificate "expiring" (expiring) expires on ${inDays(29)}: renew it, or select another one, for the South connector "My South"`
      ]
    );
  });

  describe('SSH host keys', () => {
    const ED25519_KEY = crypto.generateKeyPairSync('ed25519').publicKey;
    // the OpenSSH wire format of an Ed25519 key: the algorithm, then the 32 bytes of the key
    const sshLine = (() => {
      const raw = ED25519_KEY.export({ format: 'der', type: 'spki' }).subarray(-32);
      const field = (buffer: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, buffer.length]), buffer]);
      return `ssh-ed25519 ${Buffer.concat([field(Buffer.from('ssh-ed25519')), field(raw)]).toString('base64')}`;
    })();

    it('should import the host key of an SSH server, as a trusted entry without expiry', async () => {
      certificateRepository.create.mock.mockImplementation(certificate => ({ ...certificate, createdAt: '', updatedAt: '' }));
      const command = { name: 'SFTP', description: 'host key', publicKey: `sftp.local,10.0.0.1 ${sshLine} comment` };

      const created = await service.importSshHostKey(command, 'userTest');

      assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [sshHostKeyImportSchema, command]);
      assert.strictEqual(created.format, 'ssh');
      assert.strictEqual(created.kind, 'trusted');
      assert.deepStrictEqual(created.purposes, ['trust']);
      assert.strictEqual(created.publicKey, sshLine);
      assert.strictEqual(created.certificate, '');
      assert.strictEqual(created.expiry, null);

      const dto = toCertificateDTO(created, id => ({ id, friendlyName: id }));
      assert.strictEqual(dto.validity, 'no-expiry');
      assert.strictEqual(dto.keyType, 'ssh-ed25519');
      assert.strictEqual(dto.subject, null);
      assert.deepStrictEqual(dto.chain, []);
      assert.match(dto.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
      certificateRepository.findById.mock.mockImplementation(() => created);
      assert.deepStrictEqual(service.exportCertificate(created.id, 'PEM', false), { extension: 'pub', content: `${sshLine}\n` });
    });

    it('should not import an SSH host key which is not one', async () => {
      await assert.rejects(service.importSshHostKey({ name: 'SFTP', description: '', publicKey: 'not a key' }, 'userTest'), {
        message: 'The SSH host key must be in the OpenSSH format: "<algorithm> <base64 key>"'
      });
      await assert.rejects(
        service.importSshHostKey({ name: 'SFTP', description: '', publicKey: sshLine.replace('ssh-ed25519', 'ssh-rsa') }, 'userTest'),
        { message: 'The SSH host key is a ssh-ed25519 key, not a ssh-rsa key' }
      );
      await assert.rejects(
        service.importSshHostKey({ name: 'SFTP', description: '', publicKey: `@cert-authority * ${sshLine}` }, 'userTest'),
        { message: 'A @cert-authority line of a known_hosts file is not a host key to trust' }
      );
      assert.strictEqual(certificateRepository.create.mock.callCount(), 0);
    });

    it('should not import an SSH host key the store already has', async () => {
      certificateRepository.list.mock.mockImplementation(() => [
        { ...testData.certificates.list[0], name: 'SFTP plant', kind: 'trusted', format: 'ssh', purposes: ['trust'], publicKey: sshLine }
      ]);

      await assert.rejects(service.importSshHostKey({ name: 'SFTP', description: '', publicKey: `sftp.local ${sshLine}` }, 'userTest'), {
        message: 'This SSH host key is already in the store, as "SFTP plant"'
      });
      assert.strictEqual(certificateRepository.create.mock.callCount(), 0);
    });

    it('should not import or trust again an SSH host key which was revoked', async () => {
      certificateRepository.list.mock.mockImplementation(() => [
        { ...testData.certificates.list[0], format: 'ssh', publicKey: sshLine, status: 'revoked', revokedAt: '2026-06-01T00:00:00Z' }
      ]);
      const refused = {
        message: `This host key was revoked in the store ("${testData.certificates.list[0].name}", on 2026-06-01T00:00:00Z): it cannot be trusted or imported again, reinstate it if it was revoked by mistake`
      };

      await assert.rejects(service.importSshHostKey({ name: 'SFTP', description: '', publicKey: sshLine }, 'userTest'), refused);
      assert.throws(() => service.trustServerIdentity(hostKeyIdentity(), 'SFTP server', 'userTest'), refused);
    });

    /** The identity of an SSH server presenting the host key, as a connection test shows it */
    const hostKeyIdentity = () => toSshHostKeyServerIdentity(Buffer.from(sshLine.split(' ')[1], 'base64'));

    it('should trust the host key an SSH server presents, reusing the same host key of the store', async () => {
      certificateRepository.create.mock.mockImplementation(certificate => ({ ...certificate, createdAt: '', updatedAt: '' }));
      certificateRepository.list.mock.mockImplementation(() => [testData.certificates.list[0]]);

      const created = service.trustServerIdentity(hostKeyIdentity(), 'SFTP server', 'userTest');

      assert.strictEqual(created.format, 'ssh');
      assert.strictEqual(created.kind, 'trusted');
      assert.deepStrictEqual(created.purposes, ['trust']);
      assert.strictEqual(created.publicKey, sshLine);
      assert.strictEqual(created.certificate, '');
      assert.strictEqual(created.expiry, null);
      assert.strictEqual(created.name, 'SFTP server');
      assert.strictEqual(created.createdBy, 'userTest');

      const existing: Certificate = {
        ...testData.certificates.list[1],
        kind: 'trusted',
        format: 'ssh',
        purposes: ['trust'],
        publicKey: sshLine
      };
      certificateRepository.list.mock.mockImplementation(() => [testData.certificates.list[0], existing]);
      assert.strictEqual(await service.saveTrustingServerCertificates('userTest', trust => trust(hostKeyIdentity(), 'Other')), existing);
      assert.strictEqual(certificateRepository.create.mock.callCount(), 1);
    });

    it('should find the entries revoked by their fingerprint, host keys and certificates', () => {
      certificateRepository.list.mock.mockImplementation(() => [
        { ...testData.certificates.list[0], format: 'ssh', publicKey: sshLine, status: 'revoked' },
        { ...testData.certificates.list[1], certificate: EC_CA_PEM, status: 'revoked', name: 'Revoked CA' },
        { ...testData.certificates.list[1], id: 'active', certificate: EC_CA_PEM, status: 'active' }
      ]);

      const revocationList = service.getRevocationList();
      assert.strictEqual(certificateRepository.list.mock.callCount(), 1);
      assert.deepStrictEqual(revocationList.findRevoked(hostKeyIdentity().fingerprint)?.name, testData.certificates.list[0].name);
      // whatever the case and the separators of a certificate fingerprint
      assert.strictEqual(
        revocationList.findRevoked(x509Identity(EC_CA_PEM).fingerprint.replace(/:/g, '').toLowerCase())?.name,
        'Revoked CA'
      );
      assert.strictEqual(revocationList.findRevoked('SHA256:other'), null);
      // read once per check
      assert.strictEqual(certificateRepository.list.mock.callCount(), 1);
    });

    it('should find an entry of the store, null when there is none', () => {
      certificateRepository.findById.mock.mockImplementation(() => null);
      assert.strictEqual(service.findEntry('unknown'), null);
    });
  });

  describe('revocation', () => {
    it('should revoke a certificate and restart what uses it', async () => {
      const usages: Array<CertificateUsage> = [{ type: 'south', id: 'southId', name: 'MQTT', purpose: 'trust' }];
      certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
      certificateRepository.findUsages.mock.mockImplementation(() => usages);
      const listener = mock.fn<CertificateChangeListener>(async () => undefined);
      service.setChangeListener(listener);

      await service.revoke(testData.certificates.list[0].id, '  leaked  ', 'userTest');

      assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [certificateRevokeSchema, { reason: '  leaked  ' }]);
      assert.deepStrictEqual(certificateRepository.revoke.mock.calls[0].arguments, [
        testData.certificates.list[0].id,
        'leaked',
        'userTest'
      ]);
      assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.callCount(), 1);
      assert.deepStrictEqual(listener.mock.calls[0].arguments, [usages, 'revoked', testData.certificates.list[0]]);
      assert.strictEqual(
        logger.warn.mock.calls[0].arguments[0],
        `Certificate "${testData.certificates.list[0].name}" (${testData.certificates.list[0].id}) revoked by userTest: the South connector "MQTT" can no longer use it`
      );
    });

    it('should revoke an unused certificate without reason, reconnecting what may be connected to a server presenting it', async () => {
      certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
      const listener = mock.fn<CertificateChangeListener>(async () => undefined);
      service.setChangeListener(listener);

      await service.revoke(testData.certificates.list[0].id, null, 'userTest');

      assert.deepStrictEqual(certificateRepository.revoke.mock.calls[0].arguments, [testData.certificates.list[0].id, null, 'userTest']);
      assert.deepStrictEqual(listener.mock.calls[0].arguments, [[], 'revoked', testData.certificates.list[0]]);
    });

    it('should not revoke a certificate twice, nor the one of the web server, of the proxy server or of the registration', async () => {
      certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], status: 'revoked' }));
      await assert.rejects(service.revoke(testData.certificates.list[0].id, null, 'userTest'), {
        message: `Certificate "${testData.certificates.list[0].name}" is already revoked`
      });

      certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
      certificateRepository.findUsages.mock.mockImplementation(() => [
        { type: 'web-server', id: null, name: 'OIBus', purpose: 'server-authentication' }
      ]);
      await assert.rejects(service.revoke(testData.certificates.list[0].id, null, 'userTest'), {
        message: `Certificate "${testData.certificates.list[0].name}" serves HTTPS: select another certificate for the web server before revoking it`
      });

      certificateRepository.findUsages.mock.mockImplementation(() => [
        { type: 'proxy-server', id: null, name: 'OIBus', purpose: 'server-authentication' }
      ]);
      await assert.rejects(service.revoke(testData.certificates.list[0].id, null, 'userTest'), {
        message: `Certificate "${testData.certificates.list[0].name}" serves HTTPS: select another certificate for the proxy server before revoking it`
      });

      // OIBus would no longer reach OIAnalytics, which could then not reinstate it
      certificateRepository.findUsages.mock.mockImplementation(() => [
        { type: 'registration', id: null, name: 'https://oia', purpose: 'trust' }
      ]);
      await assert.rejects(service.revoke(testData.certificates.list[0].id, null, 'userTest'), {
        message:
          `Certificate "${testData.certificates.list[0].name}" validates OIAnalytics or its proxy for the registration: ` +
          'select another certificate for the registration before revoking it'
      });
      assert.strictEqual(certificateRepository.revoke.mock.callCount(), 0);
    });
    it('should name the forward proxy in what can no longer use a certificate revoked', async () => {
      certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
      certificateRepository.findUsages.mock.mockImplementation(() => [
        { type: 'forward-proxy', id: null, name: 'OIBus', purpose: 'trust' }
      ]);

      await service.revoke(testData.certificates.list[0].id, null, 'userTest');

      assert.strictEqual(
        logger.warn.mock.calls[0].arguments[0],
        `Certificate "${testData.certificates.list[0].name}" (${testData.certificates.list[0].id}) revoked by userTest: the forward proxy can no longer use it`
      );
    });
  });

  describe('reinstatement', () => {
    const revoked: Certificate = {
      ...testData.certificates.list[0],
      status: 'revoked',
      revokedAt: '2026-06-01T00:00:00Z',
      revokedBy: 'admin',
      revocationReason: 'mistake'
    };

    it('should reinstate a certificate revoked by mistake and restart what selects it', async () => {
      const usages: Array<CertificateUsage> = [{ type: 'north', id: 'northId', name: 'REST', purpose: 'trust' }];
      certificateRepository.findById.mock.mockImplementation(() => revoked);
      certificateRepository.findUsages.mock.mockImplementation(() => usages);
      const listener = mock.fn<CertificateChangeListener>(async () => undefined);
      service.setChangeListener(listener);

      await service.reinstate(revoked.id, 'userTest');

      assert.deepStrictEqual(certificateRepository.reinstate.mock.calls[0].arguments, [revoked.id, 'userTest']);
      assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.callCount(), 1);
      assert.deepStrictEqual(listener.mock.calls[0].arguments, [usages, 'reinstated', revoked]);
      assert.strictEqual(
        logger.warn.mock.calls[0].arguments[0],
        `Certificate "${revoked.name}" (${revoked.id}), revoked on 2026-06-01T00:00:00Z by admin, reinstated by userTest`
      );
    });

    it('should reinstate an unused certificate, telling the engine (a certification authority changes the standard validation)', async () => {
      certificateRepository.findById.mock.mockImplementation(() => revoked);
      const listener = mock.fn<CertificateChangeListener>(async () => undefined);
      service.setChangeListener(listener);

      await service.reinstate(revoked.id, 'userTest');

      assert.deepStrictEqual(listener.mock.calls[0].arguments, [[], 'reinstated', revoked]);
    });

    it('should not reinstate a certificate which is not revoked', async () => {
      certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);

      await assert.rejects(service.reinstate(testData.certificates.list[0].id, 'userTest'), {
        message: `Certificate "${testData.certificates.list[0].name}" is not revoked`
      });
      assert.strictEqual(certificateRepository.reinstate.mock.callCount(), 0);
    });

    it('should remove the entry revoking a certification authority of Node.js or of the operating system', async () => {
      const revokedAuthority: Certificate = { ...revoked, origin: 'system' };
      certificateRepository.findById.mock.mockImplementation(() => revokedAuthority);
      const listener = mock.fn<CertificateChangeListener>(async () => undefined);
      service.setChangeListener(listener);

      await service.reinstate(revokedAuthority.id, 'userTest');

      // recorded as reinstated in the audit trail, then removed
      assert.deepStrictEqual(certificateRepository.reinstate.mock.calls[0].arguments, [revokedAuthority.id, 'userTest']);
      assert.deepStrictEqual(certificateRepository.delete.mock.calls[0].arguments, [revokedAuthority.id, 'userTest']);
      assert.deepStrictEqual(listener.mock.calls[0].arguments, [[], 'reinstated', revokedAuthority]);
    });
  });

  describe('certification authorities of Node.js and of the operating system', () => {
    let bundledCa: TestCertificate;
    let systemCa: TestCertificate;
    let revokedCa: TestCertificate;
    let otherCa: TestCertificate;
    let created: Array<Certificate>;

    const x509 = (certificate: TestCertificate) => new crypto.X509Certificate(certificate.certificate);
    /** The certificate of a server issued by this certification authority, as Node.js gives it to `checkServerIdentity` */
    const presentedBy = (authority: TestCertificate, hostname: string): tls.PeerCertificate => {
      const root = {
        fingerprint256: x509(authority).fingerprint256,
        pubkey: x509(authority).publicKey.export({ type: 'spki', format: 'der' })
      } as tls.DetailedPeerCertificate;
      root.issuerCertificate = root;
      return {
        fingerprint256: 'AA:BB',
        subject: { CN: hostname },
        subjectaltname: `DNS:${hostname}`,
        issuerCertificate: root
      } as unknown as tls.PeerCertificate;
    };
    /** A server validated by the standard validation through this certification authority */
    const reach = (authority: TestCertificate, hostname: string) =>
      assert.strictEqual(toTlsTrust(null, service).checkServerIdentity!(hostname, presentedBy(authority, hostname)), undefined);
    const revokedEntry = (): Certificate => ({
      ...testData.certificates.list[0],
      id: 'revokedCaId',
      kind: 'trusted',
      origin: 'system',
      status: 'revoked',
      certificate: revokedCa.certificate
    });

    before(async () => {
      bundledCa = await createTestCertificate('Bundled CA', { ca: true });
      systemCa = await createTestCertificate('System CA', { ca: true });
      revokedCa = await createTestCertificate('Revoked CA', { ca: true });
      otherCa = await createTestCertificate('Other CA', { ca: true });
    });

    beforeEach(() => {
      clearReachedServers();
      created = [];
      const realGetCACertificates = tls.getCACertificates;
      mock.method(tls, 'getCACertificates', (type?: 'default' | 'system' | 'bundled' | 'extra') => {
        if (type === 'bundled') {
          return [bundledCa.certificate];
        }
        if (type === 'system') {
          return [systemCa.certificate, bundledCa.certificate, revokedCa.certificate];
        }
        return realGetCACertificates(type);
      });
      certificateRepository.create.mock.mockImplementation(certificate => {
        const entry = { ...certificate, createdAt: '', updatedAt: '', revokedAt: null, revokedBy: null, revocationReason: null };
        created.push(entry);
        return entry;
      });
      certificateRepository.findById.mock.mockImplementation(id => created.find(entry => entry.id === id) ?? null);
    });

    afterEach(() => {
      clearReachedServers();
    });

    it('should list them with their trust, the entry revoking them and the servers reached through them', () => {
      certificateRepository.list.mock.mockImplementation(() => [revokedEntry()]);
      reach(bundledCa, 'instance.oianalytics.fr');
      mock.method(tls, 'setDefaultCACertificates', () => undefined);
      applyStandardCertificateAuthorities();

      const authorities = service.listAuthorities();

      assert.deepStrictEqual(authorities, [
        {
          fingerprint: x509(bundledCa).fingerprint256,
          subject: 'CN=Bundled CA',
          issuer: 'CN=Bundled CA',
          expiry: x509(bundledCa).validToDate.toISOString(),
          sources: ['nodejs', 'system'],
          trusted: true,
          revokedCertificateId: null,
          reachedHosts: ['instance.oianalytics.fr']
        },
        {
          fingerprint: x509(revokedCa).fingerprint256,
          subject: 'CN=Revoked CA',
          issuer: 'CN=Revoked CA',
          expiry: x509(revokedCa).validToDate.toISOString(),
          sources: ['system'],
          trusted: false,
          revokedCertificateId: 'revokedCaId',
          reachedHosts: []
        },
        {
          fingerprint: x509(systemCa).fingerprint256,
          subject: 'CN=System CA',
          issuer: 'CN=System CA',
          expiry: x509(systemCa).validToDate.toISOString(),
          sources: ['system'],
          trusted: true,
          revokedCertificateId: null,
          reachedHosts: []
        }
      ]);
    });

    it('should export one of them, and tell when there is none with this fingerprint', () => {
      assert.strictEqual(service.exportAuthority(x509(systemCa).fingerprint256.toLowerCase()), x509(systemCa).toString());
      assert.throws(
        () => service.exportAuthority('AB:CD'),
        new NotFoundError('Certification authority "AB:CD" not found in Node.js nor in the operating system')
      );
    });

    it('should revoke one of them with an entry of the store, and restart what may be connected through it', async () => {
      const listener = mock.fn<CertificateChangeListener>(async () => undefined);
      service.setChangeListener(listener);

      await service.revokeAuthority(x509(systemCa).fingerprint256, ' compromised ', 'userTest');
      await service.revokeAuthority(x509(bundledCa).fingerprint256, null, 'userTest');

      assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [certificateRevokeSchema, { reason: ' compromised ' }]);
      const [system, bundled] = created;
      assert.deepStrictEqual(
        {
          name: system.name,
          description: system.description,
          kind: system.kind,
          format: system.format,
          origin: system.origin,
          purposes: system.purposes,
          status: system.status,
          certificate: system.certificate,
          privateKey: system.privateKey,
          expiry: system.expiry,
          createdBy: system.createdBy
        },
        {
          name: 'System CA',
          description: 'Certification authority of the operating system, revoked in OIBus',
          kind: 'trusted',
          format: 'x509',
          origin: 'system',
          purposes: ['trust'],
          status: 'revoked',
          certificate: x509(systemCa).toString(),
          privateKey: '',
          expiry: x509(systemCa).validToDate.toISOString(),
          createdBy: 'userTest'
        }
      );
      assert.strictEqual(bundled.origin, 'nodejs');
      assert.strictEqual(bundled.description, 'Certification authority bundled with Node.js, revoked in OIBus');
      assert.deepStrictEqual(
        certificateRepository.revoke.mock.calls.map(call => call.arguments),
        [
          [system.id, 'compromised', 'userTest'],
          [bundled.id, null, 'userTest']
        ]
      );
      assert.deepStrictEqual(listener.mock.calls[0].arguments, [[], 'revoked', system]);
      assert.strictEqual(
        logger.warn.mock.calls[0].arguments[0],
        `Certification authority "CN=System CA" (${x509(systemCa).fingerprint256}) of the operating system revoked by userTest: ` +
          'the servers it issued are refused'
      );
      assert.ok(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.callCount() >= 2);
    });

    it('should revoke the entry of the store holding a certification authority instead', async () => {
      const inStore: Certificate = {
        ...testData.certificates.list[0],
        id: 'inStoreId',
        kind: 'trusted',
        certificate: systemCa.certificate
      };
      certificateRepository.list.mock.mockImplementation(() => [inStore]);
      certificateRepository.findById.mock.mockImplementation(() => inStore);

      await service.revokeAuthority(x509(systemCa).fingerprint256, null, 'userTest');

      assert.strictEqual(certificateRepository.create.mock.callCount(), 0);
      assert.deepStrictEqual(certificateRepository.revoke.mock.calls[0].arguments, ['inStoreId', null, 'userTest']);
    });

    it('should refuse to revoke a certification authority through which the registration reached OIAnalytics', async () => {
      service.setRegistrationReach(() => ({ host: 'instance.oianalytics.fr', authorities: [] }));
      reach(systemCa, 'instance.oianalytics.fr');
      reach(bundledCa, 'other.server');
      const error = new OIBusValidationError(
        'The registration reached OIAnalytics (instance.oianalytics.fr) through this certification authority at its last ' +
          'connection: revoking it would cut OIBus from OIAnalytics'
      );

      await assert.rejects(service.revokeAuthority(x509(systemCa).fingerprint256, null, 'userTest'), error);
      // nor the entry of the store holding it
      const inStore: Certificate = {
        ...testData.certificates.list[0],
        id: 'inStoreId',
        kind: 'trusted',
        certificate: systemCa.certificate
      };
      certificateRepository.findById.mock.mockImplementation(() => inStore);
      await assert.rejects(service.revoke('inStoreId', null, 'userTest'), error);
      assert.strictEqual(certificateRepository.create.mock.callCount(), 0);
      assert.strictEqual(certificateRepository.revoke.mock.callCount(), 0);

      certificateRepository.findById.mock.mockImplementation(id => created.find(entry => entry.id === id) ?? null);
      await service.revokeAuthority(x509(bundledCa).fingerprint256, null, 'userTest');
      assert.strictEqual(certificateRepository.revoke.mock.callCount(), 1);
    });

    it('should refuse to revoke the certification authority of the last connection of the registration, before a restart', async () => {
      // nothing reached since the start: the ones of its last chain are kept
      service.setRegistrationReach(() => ({ host: 'instance.oianalytics.fr', authorities: [x509(systemCa).fingerprint256] }));

      await assert.rejects(service.revokeAuthority(x509(systemCa).fingerprint256, null, 'userTest'), {
        message:
          'The registration reached OIAnalytics (instance.oianalytics.fr) through this certification authority at its last ' +
          'connection: revoking it would cut OIBus from OIAnalytics'
      });
      // by its key too
      service.setRegistrationReach(() => ({ host: 'instance.oianalytics.fr', authorities: [toCertificateKeyFingerprint(x509(systemCa))] }));
      await assert.rejects(service.revokeAuthority(x509(systemCa).fingerprint256, null, 'userTest'), OIBusValidationError);
      assert.strictEqual(certificateRepository.create.mock.callCount(), 0);
    });

    it('should list and export a revoked one no longer in Node.js nor in the operating system, to reinstate it', () => {
      const orphan = { ...revokedEntry(), id: 'orphanId', origin: 'nodejs' as const, certificate: otherCa.certificate };
      certificateRepository.list.mock.mockImplementation(() => [orphan]);

      const orphanAuthority = service.listAuthorities().find(authority => authority.revokedCertificateId === 'orphanId');

      assert.deepStrictEqual(orphanAuthority, {
        fingerprint: x509(otherCa).fingerprint256,
        subject: 'CN=Other CA',
        issuer: 'CN=Other CA',
        expiry: orphan.expiry,
        sources: ['nodejs'],
        trusted: false,
        revokedCertificateId: 'orphanId',
        reachedHosts: []
      });
      assert.strictEqual(service.exportAuthority(x509(otherCa).fingerprint256), otherCa.certificate);
    });

    it('should not trust the ones of the operating system when they could not be applied', () => {
      certificateRepository.list.mock.mockImplementation(() => []);
      mock.method(tls, 'setDefaultCACertificates', (certificates: Array<string>) => {
        if (certificates.includes(systemCa.certificate)) {
          throw new Error('unusable certificate');
        }
      });
      applyStandardCertificateAuthorities();

      const authorities = service.listAuthorities();

      assert.strictEqual(authorities.find(authority => authority.fingerprint === x509(systemCa).fingerprint256)!.trusted, false);
      assert.strictEqual(authorities.find(authority => authority.fingerprint === x509(bundledCa).fingerprint256)!.trusted, true);
    });

    it('should not revoke a certification authority neither Node.js nor the operating system has', async () => {
      await assert.rejects(
        service.revokeAuthority('AB:CD', null, 'userTest'),
        new NotFoundError('Certification authority "AB:CD" not found in Node.js nor in the operating system')
      );
    });
  });

  describe('certificates selected by settings', () => {
    const manifest: OIBusObjectAttribute = {
      type: 'object',
      key: 'settings',
      translationKey: '',
      displayProperties: { visible: true, wrapInBox: false },
      enablingConditions: [
        { referralPathFromRoot: 'certificateValidation', targetPathFromRoot: 'trustedCertificateId', values: ['trusted'] }
      ],
      validators: [],
      attributes: [
        {
          type: 'string',
          key: 'certificateValidation',
          translationKey: '',
          defaultValue: null,
          validators: [],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        },
        {
          type: 'certificate',
          key: 'trustedCertificateId',
          translationKey: '',
          purpose: 'trust',
          validators: [],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        },
        {
          type: 'object',
          key: 'authentication',
          translationKey: '',
          displayProperties: { visible: true, wrapInBox: false },
          enablingConditions: [],
          validators: [],
          attributes: [
            {
              type: 'certificate',
              key: 'certificateId',
              translationKey: '',
              purpose: 'client-authentication',
              keyTypes: ['rsa'],
              validators: [],
              displayProperties: { row: 0, columns: 4, displayInViewMode: true }
            }
          ]
        }
      ]
    } as unknown as OIBusObjectAttribute;
    const trusted: Certificate = { ...testData.certificates.list[1], kind: 'trusted', purposes: ['trust'], certificate: EC_CA_PEM };

    beforeEach(() => {
      certificateRepository.findById.mock.mockImplementation(id =>
        id === trusted.id
          ? trusted
          : id === testData.certificates.list[0].id
            ? { ...testData.certificates.list[0], certificate: certPem }
            : null
      );
    });

    it('should accept the certificates the settings select for their purpose', () => {
      service.checkSettingsCertificates(
        manifest,
        {
          certificateValidation: 'trusted',
          trustedCertificateId: trusted.id,
          authentication: { certificateId: testData.certificates.list[0].id }
        },
        'South connector "MQTT"'
      );
      // a certificate in a disabled attribute, or none, is not checked
      const settings = { certificateValidation: 'standard', trustedCertificateId: 'deleted', authentication: { certificateId: null } };
      service.checkSettingsCertificates(manifest, settings, 'South');
      // and cleared, so that it is not one of the usages of the certificate
      assert.deepStrictEqual(settings, {
        certificateValidation: 'standard',
        trustedCertificateId: null,
        authentication: { certificateId: null }
      });
    });

    it('should clear the certificates of an object attribute disabled', () => {
      const withDisabledObject: OIBusObjectAttribute = {
        ...manifest,
        attributes: [
          ...manifest.attributes,
          {
            type: 'boolean',
            key: 'useAuthentication',
            translationKey: '',
            defaultValue: false,
            validators: [],
            displayProperties: { row: 0, columns: 4, displayInViewMode: true }
          }
        ],
        enablingConditions: [
          ...manifest.enablingConditions,
          { referralPathFromRoot: 'useAuthentication', targetPathFromRoot: 'authentication', values: [true] }
        ]
      } as unknown as OIBusObjectAttribute;
      const settings = { useAuthentication: false, certificateValidation: 'standard', authentication: { certificateId: 'deleted' } };

      service.checkSettingsCertificates(withDisabledObject, settings, 'South');

      assert.deepStrictEqual(settings.authentication, { certificateId: null });
      assert.strictEqual(certificateRepository.findById.mock.callCount(), 0);
    });

    it('should check the trusted certificate of an https:// proxy, and clear it when it does not apply', () => {
      const proxyManifest: OIBusObjectAttribute = {
        ...manifest,
        enablingConditions: [],
        attributes: [
          { type: 'proxy', key: 'proxy', translationKey: '', validators: [], displayProperties: { visible: true, wrapInBox: true } }
        ]
      };
      const trustedProxy = { enabled: true, url: 'https://proxy:3128', certificateValidation: 'trusted', trustedCertificateId: trusted.id };

      service.checkSettingsCertificates(proxyManifest, { proxy: trustedProxy }, 'North connector "S3"');
      assert.deepStrictEqual(certificateRepository.findById.mock.calls[0].arguments, [trusted.id]);
      assert.throws(
        () =>
          service.checkSettingsCertificates(
            proxyManifest,
            { proxy: { ...trustedProxy, trustedCertificateId: testData.certificates.list[0].id } },
            'North connector "S3"'
          ),
        {
          message: `North connector "S3" (trustedCertificateId) selects "${testData.certificates.list[0].name}", which is not meant for trusting a server`
        }
      );

      for (const proxy of [
        { ...trustedProxy, enabled: false },
        { ...trustedProxy, url: 'http://proxy:3128' },
        { ...trustedProxy, certificateValidation: 'standard' }
      ]) {
        const settings = { proxy: { ...proxy, trustedCertificateId: 'deleted' } };
        service.checkSettingsCertificates(proxyManifest, settings, 'North connector "S3"');
        assert.deepStrictEqual(settings.proxy, { ...proxy, trustedCertificateId: null });
      }
      // a proxy without trusted certificate, or not set, has nothing to check
      service.checkSettingsCertificates(proxyManifest, { proxy: { enabled: false } }, 'North connector "S3"');
      service.checkSettingsCertificates(proxyManifest, { proxy: null }, 'North connector "S3"');
      assert.strictEqual(certificateRepository.findById.mock.callCount(), 2);
    });

    it('should refuse a certificate which does not exist, is revoked, or has another purpose, format or key type', () => {
      const check = (settings: object) => () => service.checkSettingsCertificates(manifest, settings, 'South connector "MQTT"');
      assert.throws(check({ certificateValidation: 'trusted', trustedCertificateId: 'unknown' }), {
        message: 'South connector "MQTT" selects the certificate "unknown" in "trustedCertificateId", which does not exist'
      });
      assert.throws(check({ certificateValidation: 'trusted', trustedCertificateId: testData.certificates.list[0].id }), {
        message: `South connector "MQTT" (trustedCertificateId) selects "${testData.certificates.list[0].name}", which is not meant for trusting a server`
      });
      assert.throws(check({ authentication: { certificateId: trusted.id } }), {
        message: `South connector "MQTT" (certificateId) selects "${trusted.name}", which is not meant for authenticating OIBus as a client`
      });

      certificateRepository.findById.mock.mockImplementation(() => ({ ...trusted, status: 'revoked', revokedAt: '2026-06-01T00:00:00Z' }));
      assert.throws(check({ certificateValidation: 'trusted', trustedCertificateId: trusted.id }), {
        message: `South connector "MQTT" (trustedCertificateId) selects "${trusted.name}", which was revoked on 2026-06-01T00:00:00Z`
      });
      certificateRepository.findById.mock.mockImplementation(() => ({ ...trusted, format: 'ssh' }));
      assert.throws(check({ certificateValidation: 'trusted', trustedCertificateId: trusted.id }), {
        message: `South connector "MQTT" (trustedCertificateId) selects "${trusted.name}", which is an SSH host key, not an X.509 certificate`
      });
      certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: EC_CA_PEM }));
      assert.throws(check({ authentication: { certificateId: testData.certificates.list[0].id } }), {
        message: `Certificate "${testData.certificates.list[0].name}" has an EC key: South connector "MQTT" only accepts RSA certificates`
      });
    });
  });
});

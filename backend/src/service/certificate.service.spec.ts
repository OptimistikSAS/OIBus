import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { CertificateCommandDTO } from '../../shared/model/api/certificate.model';

import type { Certificate, CertificateImportCommand } from '../model/certificate.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type CertificateRepository from '../repository/config/certificate.repository';
import LoggerMock from '../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../tests/utils/certificate-utils';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked } from '../tests/utils/test-utils';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import {
  certificateImportSchema,
  certificatePrivateKeyExportSchema,
  certificateSchema
} from '../web-server/controllers/validators/oibus-validation-schema';
import CertificateService, { toCertificateDTO } from './certificate.service';
import { encryptionService } from './encryption.service';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import { certificateContentToPem, certificatePemToDer, readCertificate, splitPemChain } from './utils-certificate';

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
    certificateRepository = createMock<CertificateRepository>({ findUsages: () => [] });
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

    assert.deepStrictEqual(service.getKeyPair(testData.certificates.list[0].id), {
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

      assert.strictEqual(service.getKeyPair(testData.certificates.list[0].id, rsaOnly).certificate, certPem);
    });

    it('should not give a certificate of a key type the usage does not accept', () => {
      certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: ecCertificatePem }));

      assert.throws(
        () => service.getKeyPair(testData.certificates.list[0].id, rsaOnly),
        new OIBusValidationError(`Certificate "${testData.certificates.list[0].name}" has an EC key: OPC UA only accepts RSA certificates`)
      );
    });

    it('should not give a certificate whose key type cannot be read', () => {
      certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: '' }));

      assert.throws(
        () => service.getKeyPair(testData.certificates.list[0].id, { accepted: ['rsa', 'ec'], usage: 'HTTPS' }),
        new OIBusValidationError(
          `Certificate "${testData.certificates.list[0].name}" has an unknown key: HTTPS only accepts RSA or EC certificates`
        )
      );
    });
  });

  it('should not give a certificate which does not exist', () => {
    certificateRepository.findById.mock.mockImplementation(() => null);

    assert.throws(() => service.getKeyPair('unknown'), new NotFoundError('Certificate "unknown" not found'));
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
    assert.deepStrictEqual(result, testData.certificates.list[0]);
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
        publicKey: 'public',
        privateKey: 'private',
        certificate: certPem,
        certificateChain: null,
        expiry: readCertificate(certPem).expiry,
        updatedBy: 'userTest'
      }
    ]);
  });

  it('should just update name and description if regenerateCertificate is false', async () => {
    certificateRepository.findById.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    const command: CertificateCommandDTO = JSON.parse(JSON.stringify(testData.certificates.command));
    command.regenerateCertificate = false;
    await service.update(testData.certificates.list[0].id, command, 'userTest');
    assert.deepStrictEqual(certificateRepository.updateNameAndDescription.mock.calls[0].arguments, [
      testData.certificates.list[0].id,
      command.name,
      command.description,
      'userTest'
    ]);
  });

  it('should not delete a certificate in use', () => {
    certificateRepository.findById.mock.mockImplementation(() => testData.certificates.list[0]);
    certificateRepository.findUsages.mock.mockImplementation(() => [
      { type: 'south', name: 'OPC UA' },
      { type: 'web-server', name: 'OIBus' },
      { type: 'registration', name: 'https://oia' }
    ]);

    assert.throws(
      () => service.delete(testData.certificates.list[0].id, 'userTest'),
      new OIBusValidationError(
        `Certificate "${testData.certificates.list[0].name}" is used by the South connector "OPC UA", the web server (HTTPS), the registration with OIAnalytics: ` +
          'select another certificate there before deleting it'
      )
    );
    assert.strictEqual(certificateRepository.delete.mock.callCount(), 0);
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
    assert.strictEqual(createArgs.privateKey, '');
    assert.strictEqual(createArgs.certificate, EC_CA_PEM);
    assert.strictEqual(createArgs.certificateChain, null);
    assert.strictEqual(createArgs.expiry, '2126-11-02T22:00:51.000Z');
    assert.match(createArgs.publicKey, /^-----BEGIN PUBLIC KEY-----/);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should import a certificate with its private key as presented by OIBus', async () => {
    certificateRepository.create.mock.mockImplementationOnce(() => testData.certificates.list[0]);

    await service.import(importCommand(), 'userTest');

    assert.strictEqual(certificateRepository.create.mock.calls[0].arguments[0].kind, 'key-pair');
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
    const trusted = { ...testData.certificates.list[0], kind: 'trusted' as const, privateKey: '' };
    certificateRepository.findById.mock.mockImplementation(() => trusted);
    const refused = (operation: string) => ({
      message: `Certificate "${trusted.name}" is a trusted certificate, without private key: cannot ${operation}`
    });

    assert.throws(() => service.getKeyPair(trusted.id), refused('present it'));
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

    const created = service.trustServerCertificate(EC_CA_PEM, 'REST server', 'userTest');

    assert.strictEqual(created.kind, 'trusted');
    assert.strictEqual(created.name, 'REST server');
    assert.strictEqual(created.certificate, EC_CA_PEM);
    assert.strictEqual(created.privateKey, '');
    assert.strictEqual(created.createdBy, 'userTest');

    const existing = { ...testData.certificates.list[1], kind: 'trusted' as const, certificate: EC_CA_PEM };
    certificateRepository.list.mock.mockImplementation(() => [testData.certificates.list[0], existing]);
    assert.strictEqual(service.trustServerCertificate(EC_CA_PEM, 'Other server', 'userTest'), existing);
    assert.strictEqual(certificateRepository.create.mock.callCount(), 1);
  });

  it('should save trusting certificates of servers, keeping them when the save succeeds', async () => {
    certificateRepository.create.mock.mockImplementation(certificate => ({ ...certificate, createdAt: '', updatedAt: '' }));
    certificateRepository.list.mock.mockImplementation(() => []);

    const saved = await service.saveTrustingServerCertificates('userTest', trust => trust(EC_CA_PEM, 'REST server').id);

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
        assert.strictEqual(trust(EC_CA_PEM, 'reused').id, existing.id);
        trust(otherCertificate, 'added');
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
    const dto = toCertificateDTO({ ...testData.certificates.list[0], kind: 'trusted', certificate: EC_CA_PEM }, id => ({
      id,
      friendlyName: id
    }));

    assert.strictEqual(dto.kind, 'trusted');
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
    assert.deepStrictEqual(toCertificateDTO(certificate, getUserInfo), {
      id: certificate.id,
      name: certificate.name,
      description: certificate.description,
      publicKey: certificate.publicKey,
      certificate: certificate.certificate,
      certificateChain: certificate.certificateChain,
      expiry: certificate.expiry,
      kind: 'key-pair',
      // not a parsable certificate in the test data
      certificationAuthority: false,
      fingerprint: '',
      keyType: null,
      keySize: null,
      keyCurve: null,
      createdBy: getUserInfo(certificate.createdBy),
      updatedBy: getUserInfo(certificate.updatedBy),
      createdAt: certificate.createdAt,
      updatedAt: certificate.updatedAt
    });
  });
});

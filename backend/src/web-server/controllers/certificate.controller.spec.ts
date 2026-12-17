import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type express from 'express';

import type {
  CertificateAuthorityDTO,
  CertificateCommandDTO,
  CertificatePrivateKeyExportCommandDTO
} from '../../../shared/model/api/certificate.model';

import type CertificateService from '../../service/certificate.service';
import type OIBusService from '../../service/oibus.service';
import type UserService from '../../service/user.service';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import type { CertificateController as CertificateControllerShape } from './certificate.controller';

const nodeRequire = require;

// The DTO mapper returns the entity as is, after asking for the user info like the real one
const createCertificateServiceModuleMocks = () => ({
  toCertificateDTO: mock.fn((cert: unknown, getUserInfo: (id: string) => void, _usages?: unknown) => {
    getUserInfo('');
    return cert;
  })
});
// Same object for the whole file (the controller keeps it): its functions are replaced in beforeEach
const certificateServiceModule = createCertificateServiceModuleMocks();
let CertificateController: typeof CertificateControllerShape;

before(() => {
  mockModule(nodeRequire, '../../service/certificate.service', certificateServiceModule);
  const mod = reloadModule<{ CertificateController: typeof CertificateControllerShape }>(nodeRequire, './certificate.controller');
  CertificateController = mod.CertificateController;
});

const certificateFile = { path: 'certPath' } as Express.Multer.File;
const privateKeyFile = { path: 'keyPath' } as Express.Multer.File;
const certificateChainFile = { path: 'chainPath' } as Express.Multer.File;

describe('CertificateController', () => {
  let controller: CertificateControllerShape;
  let certificateService: Mocked<CertificateService>;
  let userService: Mocked<UserService>;
  let mockRequest: Partial<CustomExpressRequest>;
  let mockRes: Mocked<express.Response>;

  beforeEach(() => {
    certificateService = createMock<CertificateService>({ findAllUsages: () => new Map(), findUsages: () => [] });
    userService = createMock<UserService>();
    mockRes = createMock<express.Response>();
    mockRes.status.mock.mockImplementation(() => mockRes);
    mockRequest = {
      services: createMockServices({ certificateService, userService }),
      user: { id: 'test', login: 'testUser' },
      res: mockRes
    };
    Object.assign(certificateServiceModule, createCertificateServiceModuleMocks());
    controller = new CertificateController();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should return a list of certificates', async () => {
    const mockCertificates = testData.certificates.list;
    certificateService.list.mock.mockImplementation(() => mockCertificates);

    const result = await controller.list(mockRequest as CustomExpressRequest);

    assert.strictEqual(certificateService.list.mock.calls.length, 1);
    assert.deepStrictEqual(result, mockCertificates);
  });

  it('should give each certificate of the list with what uses it', async () => {
    const usages = [{ type: 'south' as const, id: 'southId', name: 'MQTT', purpose: 'trust' as const }];
    certificateService.list.mock.mockImplementation(() => testData.certificates.list);
    certificateService.findAllUsages.mock.mockImplementation(() => new Map([[testData.certificates.list[0].id, usages]]));

    controller.list(mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(
      certificateServiceModule.toCertificateDTO.mock.calls.map(call => call.arguments[2]),
      [usages, []]
    );
  });

  it('should return a certificate by ID', async () => {
    const mockCertificate = testData.certificates.list[0];
    const certificateId = 'test-id';
    certificateService.findById.mock.mockImplementation(() => mockCertificate);

    const result = await controller.findById(certificateId, mockRequest as CustomExpressRequest);

    assert.strictEqual(certificateService.findById.mock.calls.length, 1);
    assert.deepStrictEqual(certificateService.findById.mock.calls[0].arguments[0], certificateId);
    assert.deepStrictEqual(result, mockCertificate);
  });

  it('should create a new certificate', async () => {
    const command: CertificateCommandDTO = testData.certificates.command;
    const createdCertificate = testData.certificates.list[0];
    certificateService.create.mock.mockImplementation(async () => createdCertificate);

    const result = await controller.create(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(certificateService.create.mock.calls.length, 1);
    assert.deepStrictEqual(certificateService.create.mock.calls[0].arguments, [command, 'test']);
    assert.deepStrictEqual(result, createdCertificate);
  });

  it('should update an existing certificate', async () => {
    const certificateId = 'test-id';
    const command: CertificateCommandDTO = testData.certificates.command;
    certificateService.update.mock.mockImplementation(async () => undefined);

    await controller.update(certificateId, command, mockRequest as CustomExpressRequest);

    assert.strictEqual(certificateService.update.mock.calls.length, 1);
    assert.deepStrictEqual(certificateService.update.mock.calls[0].arguments, [certificateId, command, 'test']);
  });

  it('should delete a certificate', async () => {
    const certificateId = 'test-id';
    certificateService.delete.mock.mockImplementation(async () => undefined);

    await controller.delete(certificateId, mockRequest as CustomExpressRequest);

    assert.strictEqual(certificateService.delete.mock.calls.length, 1);
    assert.deepStrictEqual(certificateService.delete.mock.calls[0].arguments, [certificateId, 'test']);
  });

  it('should import a certificate', async () => {
    const importedCertificate = testData.certificates.list[0];
    certificateService.import.mock.mockImplementation(async () => importedCertificate);
    const readFileMock = mock.method(fs, 'readFile', async (path: string) => Buffer.from(`content-of-${path}`));
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);

    const result = await controller.import(
      'my cert',
      'my description',
      'passphrase',
      undefined,
      certificateFile,
      privateKeyFile,
      certificateChainFile,
      mockRequest as CustomExpressRequest
    );

    assert.strictEqual(readFileMock.mock.calls.length, 3);
    assert.strictEqual(certificateService.import.mock.calls.length, 1);
    assert.deepStrictEqual(certificateService.import.mock.calls[0].arguments, [
      {
        name: 'my cert',
        description: 'my description',
        certificateContent: Buffer.from('content-of-certPath'),
        privateKeyContent: Buffer.from('content-of-keyPath'),
        privateKeyPassphrase: 'passphrase',
        certificateChainContent: Buffer.from('content-of-chainPath'),
        purposes: null
      },
      'test'
    ]);
    assert.strictEqual(unlinkMock.mock.calls.length, 3);
    assert.deepStrictEqual(result, importedCertificate);
  });

  it('should import a certificate without a CA chain and default the passphrase to null', async () => {
    certificateService.import.mock.mockImplementation(async () => testData.certificates.list[0]);
    mock.method(fs, 'readFile', async (path: string) => Buffer.from(`content-of-${path}`));
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);

    await controller.import(
      'my cert',
      'my description',
      undefined,
      undefined,
      certificateFile,
      privateKeyFile,
      undefined,
      mockRequest as CustomExpressRequest
    );

    assert.deepStrictEqual(certificateService.import.mock.calls[0].arguments[0], {
      name: 'my cert',
      description: 'my description',
      certificateContent: Buffer.from('content-of-certPath'),
      privateKeyContent: Buffer.from('content-of-keyPath'),
      privateKeyPassphrase: null,
      certificateChainContent: null,
      purposes: null
    });
    assert.strictEqual(unlinkMock.mock.calls.length, 2);
  });

  it('should import a certificate for the purposes given, and refuse unknown ones', async () => {
    certificateService.import.mock.mockImplementation(async () => testData.certificates.list[0]);
    mock.method(fs, 'readFile', async (path: string) => Buffer.from(`content-of-${path}`));
    mock.method(fs, 'unlink', async () => undefined);

    await controller.import(
      'my cert',
      'my description',
      undefined,
      ' client-authentication, server-authentication ',
      certificateFile,
      privateKeyFile,
      undefined,
      mockRequest as CustomExpressRequest
    );
    assert.deepStrictEqual(certificateService.import.mock.calls[0].arguments[0].purposes, [
      'client-authentication',
      'server-authentication'
    ]);

    await assert.rejects(
      controller.import(
        'my cert',
        'my description',
        undefined,
        'client-authentication,signing',
        certificateFile,
        privateKeyFile,
        undefined,
        mockRequest as CustomExpressRequest
      ),
      { message: 'Invalid certificate purposes: signing' }
    );
  });

  it('should import the host key of an SSH server', async () => {
    const command = { name: 'SFTP', description: '', publicKey: 'ssh-ed25519 AAAA' };
    certificateService.importSshHostKey.mock.mockImplementation(async () => testData.certificates.list[0]);

    const result = await controller.importSshHostKey(command, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(certificateService.importSshHostKey.mock.calls[0].arguments, [command, 'test']);
    assert.deepStrictEqual(result, testData.certificates.list[0]);
  });

  it('should revoke a certificate', async () => {
    await controller.revoke('test-id', { reason: 'leaked' }, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(certificateService.revoke.mock.calls[0].arguments, ['test-id', 'leaked', 'test']);
  });

  it('should list the certification authorities of Node.js and of the operating system, as the general settings trust them', () => {
    const oIBusService = createMock<OIBusService>({ getEngineSettings: () => testData.engine.settings });
    mockRequest.services = createMockServices({ certificateService, userService, oIBusService });
    const authorities: Array<CertificateAuthorityDTO> = [
      {
        fingerprint: 'AB:CD',
        subject: 'CN=Root',
        issuer: 'CN=Root',
        expiry: '2030-01-01T00:00:00.000Z',
        sources: ['nodejs'],
        trusted: true,
        revokedCertificateId: null,
        reachedHosts: []
      }
    ];
    certificateService.listAuthorities.mock.mockImplementation(() => authorities);

    assert.strictEqual(controller.listAuthorities(mockRequest as CustomExpressRequest), authorities);
    assert.deepStrictEqual(certificateService.listAuthorities.mock.calls[0].arguments, [
      testData.engine.settings.general.standardCertificateAuthorities
    ]);
  });

  it('should revoke a certification authority of Node.js or of the operating system', async () => {
    await controller.revokeAuthority('AB:CD', { reason: 'compromised' }, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(certificateService.revokeAuthority.mock.calls[0].arguments, ['AB:CD', 'compromised', 'test']);
  });

  it('should export a certification authority of Node.js or of the operating system', () => {
    certificateService.exportAuthority.mock.mockImplementation(() => 'PEM');

    controller.exportAuthority('AB:CD:EF:01:23:45:67:89:AB', mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(certificateService.exportAuthority.mock.calls[0].arguments, ['AB:CD:EF:01:23:45:67:89:AB']);
    assert.deepStrictEqual(mockRes.attachment.mock.calls[0].arguments, ['abcdef0123456789.pem']);
    assert.deepStrictEqual(mockRes.contentType.mock.calls[0].arguments, ['application/x-pem-file']);
    assert.deepStrictEqual(mockRes.send.mock.calls[0].arguments, ['PEM']);
  });

  it('should reinstate a certificate', async () => {
    await controller.reinstate('test-id', mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(certificateService.reinstate.mock.calls[0].arguments, ['test-id', 'test']);
  });

  it('should export an SSH host key as plain text', () => {
    certificateService.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], name: 'sftp' }));
    certificateService.exportCertificate.mock.mockImplementation(() => ({ extension: 'pub', content: 'ssh-ed25519 AAAA\n' }));

    controller.exportCertificate('test-id', 'PEM', false, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(mockRes.attachment.mock.calls[0].arguments, ['sftp.pub']);
    assert.deepStrictEqual(mockRes.contentType.mock.calls[0].arguments, ['text/plain']);
  });

  it('should not import a certificate if the certificate file is missing', async () => {
    await assert.rejects(
      controller.import(
        'my cert',
        'my description',
        undefined,
        undefined,
        undefined!,
        privateKeyFile,
        undefined,
        mockRequest as CustomExpressRequest
      ),
      { message: 'Missing file "certificate"' }
    );
  });

  it('should import a trusted certificate without private key file', async () => {
    certificateService.import.mock.mockImplementation(async () => testData.certificates.list[0]);
    mock.method(fs, 'readFile', async (path: string) => Buffer.from(`content-of-${path}`));
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);

    await controller.import(
      'my CA',
      'my description',
      undefined,
      undefined,
      certificateFile,
      undefined,
      undefined,
      mockRequest as CustomExpressRequest
    );

    assert.deepStrictEqual(certificateService.import.mock.calls[0].arguments[0], {
      name: 'my CA',
      description: 'my description',
      certificateContent: Buffer.from('content-of-certPath'),
      privateKeyContent: null,
      privateKeyPassphrase: null,
      certificateChainContent: null,
      purposes: null
    });
    assert.strictEqual(unlinkMock.mock.calls.length, 1);
  });

  it('should unlink uploaded files even if the import fails', async () => {
    certificateService.import.mock.mockImplementation(async () => {
      throw new Error('import error');
    });
    mock.method(fs, 'readFile', async (path: string) => Buffer.from(`content-of-${path}`));
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);

    await assert.rejects(
      controller.import(
        'my cert',
        'my description',
        undefined,
        undefined,
        certificateFile,
        privateKeyFile,
        undefined,
        mockRequest as CustomExpressRequest
      ),
      { message: 'import error' }
    );

    assert.strictEqual(unlinkMock.mock.calls.length, 2);
  });

  it('should swallow unlink errors for all uploaded files during cleanup', async () => {
    certificateService.import.mock.mockImplementation(async () => testData.certificates.list[0]);
    mock.method(fs, 'readFile', async (path: string) => Buffer.from(`content-of-${path}`));
    const unlinkMock = mock.method(fs, 'unlink', async () => {
      throw new Error('unlink failed');
    });

    const result = await controller.import(
      'my cert',
      'my description',
      'passphrase',
      undefined,
      certificateFile,
      privateKeyFile,
      certificateChainFile,
      mockRequest as CustomExpressRequest
    );

    assert.strictEqual(unlinkMock.mock.calls.length, 3);
    assert.deepStrictEqual(result, testData.certificates.list[0]);
  });

  it('should export a certificate', () => {
    certificateService.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], name: 'my certificate' }));
    certificateService.exportCertificate.mock.mockImplementation(() => ({
      extension: 'pem',
      content: 'pem-content'
    }));

    controller.exportCertificate('test-id', 'PEM', true, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(certificateService.exportCertificate.mock.calls[0].arguments, ['test-id', 'PEM', true]);
    assert.deepStrictEqual(mockRes.attachment.mock.calls[0].arguments, ['my-certificate.pem']);
    assert.deepStrictEqual(mockRes.contentType.mock.calls[0].arguments, ['application/x-pem-file']);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [200]);
    assert.deepStrictEqual(mockRes.send.mock.calls[0].arguments, ['pem-content']);
  });

  it('should export a certificate in DER format', () => {
    certificateService.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], name: 'my certificate' }));
    certificateService.exportCertificate.mock.mockImplementation(() => ({
      extension: 'cer',
      content: Buffer.from('der-content')
    }));

    controller.exportCertificate('test-id', 'DER', false, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(mockRes.attachment.mock.calls[0].arguments, ['my-certificate.cer']);
    assert.deepStrictEqual(mockRes.contentType.mock.calls[0].arguments, ['application/pkix-cert']);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [200]);
    assert.deepStrictEqual(mockRes.send.mock.calls[0].arguments, [Buffer.from('der-content')]);
  });

  it('should export the private key of a certificate', async () => {
    const command: CertificatePrivateKeyExportCommandDTO = { passphrase: 'a-strong-passphrase' };
    certificateService.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], name: 'my certificate' }));
    certificateService.exportPrivateKey.mock.mockImplementation(async () => 'encrypted-key-content');

    await controller.exportPrivateKey('test-id', command, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(certificateService.exportPrivateKey.mock.calls[0].arguments, ['test-id', 'a-strong-passphrase', 'test']);
    assert.deepStrictEqual(mockRes.attachment.mock.calls[0].arguments, ['my-certificate-private-key.pem']);
    assert.deepStrictEqual(mockRes.contentType.mock.calls[0].arguments, ['application/x-pem-file']);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [200]);
    assert.deepStrictEqual(mockRes.send.mock.calls[0].arguments, ['encrypted-key-content']);
  });
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';
import type { ClientSession, DataValue, ReadProcessedDetails, UserIdentityInfoX509, Variant } from 'node-opcua';
import {
  DataType,
  InMemoryCertificateKeyPairProvider,
  MessageSecurityMode,
  OPCUAClient,
  StatusCodes,
  TimestampsToReturn,
  UserTokenType
} from 'node-opcua';
import type { HistoryReadValueIdOptions } from 'node-opcua-types';

import type { NorthOPCUASettings } from '../../shared/model/connector/north-settings.model';
import type { SouthOPCUAItemSettings, SouthOPCUASettings } from '../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type { CertificateKeyPair } from '../model/certificate.model';
import { OPCUA_CERTIFICATE_KEY_TYPES } from '../model/certificate.model';
import { NotFoundError } from '../model/types';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate, type TestCertificate } from '../tests/utils/certificate-utils';
import testData from '../tests/utils/test-data';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import ServerIdentityVerifier from './server-identity-verifier';
import {
  createOPCUASession,
  createSessionConfigs,
  getHistoryReadRequest,
  getOPCUACertificate,
  getOPCUASecurityWarnings,
  getResamplingValue,
  getTimestamp,
  logMessages,
  logOPCUASecurityWarnings,
  MAX_NUMBER_OF_NODE_TO_LOG,
  OPCUAServerTrust,
  parseOPCUAValue,
  retrieveOPCUAServerCertificates,
  ServerIdentityCertificateStore,
  toOPCUASecurityMode,
  toOPCUASecurityPolicy,
  toOPCUASessionError
} from './utils-opcua';
import { getValidityError } from './utils-tls';

describe('Service utils OPCUA', () => {
  const isServerTrusted = (_chain: Array<Buffer>) => true;

  describe('server identity', () => {
    let serverCertificate: Buffer;
    let otherCertificate: Buffer;
    const settings: SouthOPCUASettings = {
      url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
      authentication: { type: 'basic', username: 'user', password: 'password' },
      securityMode: 'sign-and-encrypt',
      securityPolicy: 'basic256-sha256',
      certificateId: 'certificate-id',
      keepSessionAlive: false,
      connectionTimeout: 15_000,
      retryInterval: 10_000,
      readTimeout: 15_000,
      maxParallelRun: 1,
      subscription: { publishingInterval: 150, maxKeepAliveCount: 10, numberOfMessageBeforeFlush: 1000, delayBetweenFlush: 1000 }
    };
    let client: {
      connect: ReturnType<typeof mock.fn>;
      getEndpoints: ReturnType<typeof mock.fn>;
      disconnect: ReturnType<typeof mock.fn>;
    };

    before(async () => {
      const options = {
        commonName: 'OPC UA server',
        countryName: 'FR',
        stateOrProvinceName: '',
        localityName: '',
        organizationName: '',
        keySize: 2048,
        daysBeforeExpiry: 365
      };
      serverCertificate = new crypto.X509Certificate((await encryptionService.generateSelfSignedCertificate(options)).cert).raw;
      otherCertificate = new crypto.X509Certificate(
        (await encryptionService.generateSelfSignedCertificate({ ...options, commonName: 'Other' })).cert
      ).raw;
    });

    beforeEach(() => {
      client = {
        connect: mock.fn(async () => undefined),
        getEndpoints: mock.fn(async () => [
          {
            securityMode: MessageSecurityMode.None,
            securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
            serverCertificate: otherCertificate
          },
          {
            securityMode: MessageSecurityMode.SignAndEncrypt,
            securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256',
            serverCertificate: otherCertificate
          },
          // a chain: the certificate of the server first
          {
            securityMode: MessageSecurityMode.SignAndEncrypt,
            securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
            serverCertificate: Buffer.concat([serverCertificate, otherCertificate])
          }
        ]),
        disconnect: mock.fn(async () => undefined)
      };
      mock.method(OPCUAClient, 'create', () => client);
    });

    afterEach(() => {
      mock.restoreAll();
    });

    it('should ask the connector whether it trusts the certificate of the server, with its chain', async () => {
      const trust = mock.fn((_chain: Array<Buffer>) => true);
      const store = new ServerIdentityCertificateStore(trust);

      assert.strictEqual(await store.checkCertificate(Buffer.concat([serverCertificate, otherCertificate])), StatusCodes.Good);
      assert.deepStrictEqual(trust.mock.calls[0].arguments[0], [serverCertificate, otherCertificate]);

      trust.mock.mockImplementation(() => false);
      assert.strictEqual(await store.checkCertificate([otherCertificate, serverCertificate]), StatusCodes.BadCertificateUntrusted);
      assert.deepStrictEqual(trust.mock.calls[1].arguments[0], [otherCertificate, serverCertificate]);
    });

    it('should not check the certificate of OIBus itself, which node-opcua checks when connecting', async () => {
      const trust = mock.fn((_chain: Array<Buffer>) => false);
      const store = new ServerIdentityCertificateStore(trust, otherCertificate);

      // the sanity check of node-opcua expects its own certificate to be untrusted
      assert.strictEqual(await store.verifyCertificate(otherCertificate), 'BadCertificateUntrusted');
      assert.strictEqual(await store.checkCertificate([otherCertificate, serverCertificate]), StatusCodes.BadCertificateUntrusted);
      assert.strictEqual(trust.mock.calls.length, 0);

      // the certificate of the server is checked by the connector
      await store.checkCertificate(serverCertificate);
      assert.deepStrictEqual(trust.mock.calls[0].arguments[0], [serverCertificate]);
    });

    it('should only trust or reject a certificate through the connector', async () => {
      const store = new ServerIdentityCertificateStore(() => false);

      await store.initialize();
      await store.trustCertificate();
      await store.addIssuer();
      await store.addRevocationList();
      await store.rejectCertificate();
      assert.strictEqual(await store.getTrustStatus(serverCertificate), StatusCodes.BadCertificateUntrusted);
      assert.strictEqual(await store.verifyCertificate(serverCertificate), 'BadCertificateUntrusted');
      await store.dispose();
      assert.strictEqual(store.referenceCounter, 0);
    });

    it('should read the certificate of the server on the endpoint of the security mode and policy, without session', async () => {
      const chain = await retrieveOPCUAServerCertificates(settings);

      // with its chain
      assert.deepStrictEqual(chain, [serverCertificate, otherCertificate]);
      assert.deepStrictEqual(client.connect.mock.calls[0].arguments, [settings.url]);
      assert.strictEqual(client.disconnect.mock.callCount(), 1);
    });

    it('should prefer the endpoint of the URL connected to, which node-opcua checks the certificate of', async () => {
      client.getEndpoints.mock.mockImplementation(async () => [
        {
          endpointUrl: 'opc.tcp://other-host:666/OPCUA/SimulationServer',
          securityMode: MessageSecurityMode.SignAndEncrypt,
          securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
          serverCertificate: otherCertificate
        },
        {
          endpointUrl: 'opc.tcp://LOCALHOST:666/',
          securityMode: MessageSecurityMode.SignAndEncrypt,
          securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
          serverCertificate
        }
      ]);

      assert.deepStrictEqual(await retrieveOPCUAServerCertificates(settings), [serverCertificate]);
    });

    it('should take the first endpoint of the security mode and policy when none has the URL connected to', async () => {
      client.getEndpoints.mock.mockImplementation(async () => [
        {
          endpointUrl: 'opc.tcp://other-host:4840',
          securityMode: MessageSecurityMode.SignAndEncrypt,
          securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
          serverCertificate: otherCertificate
        },
        {
          endpointUrl: 'not an opc.tcp url',
          securityMode: MessageSecurityMode.SignAndEncrypt,
          securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
          serverCertificate
        }
      ]);

      assert.deepStrictEqual(await retrieveOPCUAServerCertificates({ ...settings, url: 'opc.tcp://[::1]' }), [otherCertificate]);
    });

    it('should take the first endpoint of the security mode without security policy', async () => {
      assert.deepStrictEqual(await retrieveOPCUAServerCertificates({ ...settings, securityPolicy: undefined }), [otherCertificate]);
    });

    it('should not read any identity with the security mode None', async () => {
      assert.strictEqual(await retrieveOPCUAServerCertificates({ ...settings, securityMode: 'none' }), null);
      assert.strictEqual(client.connect.mock.callCount(), 0);
    });

    it('should fail without endpoint of the security mode and policy', async () => {
      await assert.rejects(() => retrieveOPCUAServerCertificates({ ...settings, securityMode: 'sign' }), {
        message: 'The server has no endpoint with the security mode "sign" and the security policy "basic256-sha256"'
      });
      assert.strictEqual(client.disconnect.mock.callCount(), 1);
    });

    it('should fail when the server cannot be reached, and disconnect the client', async () => {
      client.connect.mock.mockImplementation(async () => {
        throw new Error('ECONNREFUSED');
      });
      client.disconnect.mock.mockImplementation(async () => {
        throw new Error('already disconnected');
      });

      await assert.rejects(() => retrieveOPCUAServerCertificates(settings), { message: 'ECONNREFUSED' });
    });
  });

  describe('OPCUAServerTrust', () => {
    const settings = {
      url: 'opc.tcp://localhost:666',
      securityMode: 'sign-and-encrypt',
      securityPolicy: 'basic256-sha256',
      connectionTimeout: 15_000,
      trustedCertificateId: 'trustedId'
    } as SouthOPCUASettings;
    let authority: TestCertificate;
    let issued: TestCertificate;
    let other: TestCertificate;
    let presented: Buffer;
    let currentSettings: SouthOPCUASettings;
    let formIdentity: ServerIdentity | null;
    let trusted: string;
    let revoked: Set<string>;
    let logger: PinoLogger;
    let verifier: ServerIdentityVerifier;
    let trust: OPCUAServerTrust;
    const fingerprintOf = (der: Buffer) => new crypto.X509Certificate(der).fingerprint256;
    const expiredDates = { notBefore: new Date(Date.now() - 2 * 86_400_000), notAfter: new Date(Date.now() - 86_400_000) };

    before(async () => {
      authority = await createTestCertificate('OPC UA CA', { ca: true });
      issued = await createTestCertificate('OPC UA server', { issuer: authority });
      other = await createTestCertificate('Other server');
    });

    beforeEach(() => {
      presented = issued.der;
      currentSettings = { ...settings };
      formIdentity = null;
      trusted = authority.certificate;
      revoked = new Set();
      logger = new PinoLogger();
      verifier = new ServerIdentityVerifier(() => logger);
      mock.method(OPCUAClient, 'create', () => ({
        connect: async () => undefined,
        getEndpoints: async () => [
          {
            securityMode: MessageSecurityMode.SignAndEncrypt,
            securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
            serverCertificate: presented
          }
        ],
        disconnect: async () => undefined
      }));
      trust = new OPCUAServerTrust(
        () => currentSettings,
        () => formIdentity,
        createMock<CertificateService>({
          getTrustedCertificate: () => ({ ...testData.certificates.list[0], certificate: trusted }),
          getRevocationList: () => ({ findRevoked: (fingerprint: string) => (revoked.has(fingerprint) ? { name: 'Revoked' } : null) })
        }),
        verifier
      );
    });

    afterEach(() => {
      mock.restoreAll();
    });

    it('should trust a server presenting a certificate the authority of the store issued', async () => {
      const identity = (await trust.retrieveServerIdentity())!;

      assert.strictEqual(identity.fingerprint, fingerprintOf(issued.der));
      assert.strictEqual(trust.status(identity), 'trusted');
      assert.strictEqual(trust.connectionCheck()([issued.der]), true);
      assert.strictEqual(verifier.pendingIdentity, null);
    });

    it('should trust a server presenting the certificate of the store itself', async () => {
      trusted = other.certificate;
      presented = other.der;

      assert.strictEqual(trust.status((await trust.retrieveServerIdentity())!), 'trusted');
      assert.strictEqual(trust.connectionCheck()([other.der]), true);
    });

    it('should refuse another certificate, kept as pending', async () => {
      presented = other.der;
      const identity = (await trust.retrieveServerIdentity())!;

      assert.strictEqual(trust.status(identity), 'changed');
      assert.strictEqual(trust.connectionCheck()([other.der]), false);
      assert.deepStrictEqual(verifier.pendingIdentity, { identity, status: 'changed' });
      // an identity it did not read
      assert.strictEqual(trust.status({ ...identity, fingerprint: 'other' }), 'unknown');

      // a certificate of the store trusted as is, not an authority
      trusted = issued.certificate;
      assert.strictEqual(trust.connectionCheck()([other.der]), false);
      assert.match(logger.error.mock.calls[1].arguments[0] as string, /which is not the trusted one \(certificate /);
    });

    it('should refuse an expired certificate the authority issued, without keeping it as pending, for the connector to retry', async () => {
      const expired = await createTestCertificate('OPC UA server', { issuer: authority, ...expiredDates });

      assert.strictEqual(trust.connectionCheck()([expired.der]), false);
      assert.strictEqual(verifier.pendingIdentity, null);
      assert.match(logger.error.mock.calls[0].arguments[0] as string, /^Connection refused: The certificate of the server .* expired on /);

      // the server renewed its certificate
      assert.strictEqual(trust.connectionCheck()([issued.der]), true);
    });

    it('should tell that the authority trusted expired, rather than that the server changed', async () => {
      trusted = (await createTestCertificate('OPC UA CA', { ca: true, keys: authority.keys, ...expiredDates })).certificate;

      assert.strictEqual(trust.connectionCheck()([issued.der]), false);
      assert.strictEqual(verifier.pendingIdentity, null);
      assert.match(logger.error.mock.calls[0].arguments[0] as string, /The trusted certification authority \(CN=OPC UA CA\) expired on /);
    });

    it('should tell why an expired certificate is not trusted when testing the connection, unless it can be trusted as is', async () => {
      presented = (await createTestCertificate('OPC UA server', { issuer: authority, ...expiredDates })).der;
      const refused = (await trust.retrieveServerIdentity())!;
      assert.strictEqual(trust.status(refused), 'changed');
      assert.match(getValidityError(refused)!.message, /^The certificate of the server .* expired on /);

      // not issued by the authority trusted: the user may trust this very certificate
      const selfSigned = await createTestCertificate('OPC UA server', expiredDates);
      presented = selfSigned.der;
      const reviewable = (await trust.retrieveServerIdentity())!;
      assert.strictEqual(trust.status(reviewable), 'changed');
      assert.strictEqual(getValidityError(reviewable), null);

      trusted = selfSigned.certificate;
      assert.strictEqual(trust.status(reviewable), 'trusted');
      assert.strictEqual(getValidityError(reviewable), null);
    });

    it('should accept an expired certificate trusted as is, with one warning by connection', async () => {
      const expired = await createTestCertificate('OPC UA server', expiredDates);
      trusted = expired.certificate;

      const check = trust.connectionCheck();
      assert.strictEqual(check([expired.der]), true);
      assert.strictEqual(check([expired.der]), true);
      assert.strictEqual(logger.warn.mock.calls.length, 1);
      assert.match(logger.warn.mock.calls[0].arguments[0] as string, /expired on .* OIBus still accepts it/);

      trust.connectionCheck()([expired.der]);
      assert.strictEqual(logger.warn.mock.calls.length, 2);
    });

    it('should refuse every certificate without certificate of the store selected', async () => {
      currentSettings = { ...settings, trustedCertificateId: null };
      const identity = (await trust.retrieveServerIdentity())!;

      assert.strictEqual(trust.status(identity), 'unknown');
      assert.strictEqual(trust.connectionCheck()([issued.der]), false);
      assert.deepStrictEqual(verifier.pendingIdentity, { identity, status: 'unknown' });
    });

    it('should trust the certificate trusted in the form, not saved yet', async () => {
      currentSettings = { ...settings, trustedCertificateId: null };
      presented = other.der;
      formIdentity = (await trust.retrieveServerIdentity())!;

      assert.strictEqual(trust.status(formIdentity), 'trusted');
      assert.strictEqual(trust.connectionCheck()([other.der]), true);
    });

    it('should refuse a certificate revoked in the store, or issued by a revoked authority', async () => {
      revoked.add(fingerprintOf(issued.der));

      await assert.rejects(trust.retrieveServerIdentity(), {
        message: `The server presents the certificate ${fingerprintOf(issued.der)}, revoked in the certificate store ("Revoked")`
      });
      assert.strictEqual(trust.connectionCheck()([issued.der]), false);
      // not kept for review: it cannot be trusted
      assert.strictEqual(verifier.pendingIdentity, null);

      revoked = new Set([fingerprintOf(authority.der)]);
      assert.strictEqual(trust.connectionCheck()([issued.der, authority.der]), false);
    });

    it('should read no identity and trust no certificate with the security mode None', async () => {
      currentSettings = { ...settings, securityMode: 'none' };
      // the certificate selected is not read: it is not checked
      trusted = 'not a certificate';

      assert.strictEqual(await trust.retrieveServerIdentity(), null);
      assert.strictEqual(trust.connectionCheck()([issued.der]), false);
    });
  });

  describe('createOPCUASession', () => {
    const userIdentity = { type: UserTokenType.UserName, userName: 'oibus', password: 'pass' } as const;
    let closeSession: ReturnType<typeof mock.fn>;
    let client: {
      connect: ReturnType<typeof mock.fn>;
      createSession2: ReturnType<typeof mock.fn>;
      disconnect: ReturnType<typeof mock.fn>;
    };

    beforeEach(() => {
      closeSession = mock.fn(async () => undefined);
      client = {
        connect: mock.fn(async () => undefined),
        createSession2: mock.fn(async () => ({ close: closeSession })),
        disconnect: mock.fn(async () => undefined)
      };
      mock.method(OPCUAClient, 'create', () => client);
    });

    afterEach(() => {
      mock.restoreAll();
    });

    it('should connect, open a session, and disconnect the client once the session is closed', async () => {
      const session = await createOPCUASession('opc.tcp://localhost:50000', userIdentity, { applicationName: 'OIBus' }, 15_000);

      assert.deepStrictEqual(client.connect.mock.calls[0].arguments, ['opc.tcp://localhost:50000']);
      assert.deepStrictEqual(client.createSession2.mock.calls[0].arguments, [userIdentity]);
      assert.strictEqual(client.disconnect.mock.calls.length, 0);

      await session.close();

      assert.deepStrictEqual(closeSession.mock.calls[0].arguments, [true]);
      assert.strictEqual(client.disconnect.mock.calls.length, 1);
    });

    it('should disconnect the client and reject when the connection takes longer than the connection timeout', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      client.connect.mock.mockImplementation(() => new Promise(() => undefined));

      const connection = createOPCUASession('opc.tcp://localhost:50000', userIdentity, {}, 15_000);
      mock.timers.tick(14_999);
      assert.strictEqual(client.disconnect.mock.calls.length, 0);
      mock.timers.tick(1);

      await assert.rejects(() => connection, { message: 'Connection timeout: not connected after 15000 ms' });
      assert.strictEqual(client.createSession2.mock.calls.length, 0);
      assert.strictEqual(client.disconnect.mock.calls.length, 1);
      mock.timers.reset();
    });

    it('should bound the session creation by the connection timeout too', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      client.createSession2.mock.mockImplementation(() => new Promise(() => undefined));

      const connection = createOPCUASession('opc.tcp://localhost:50000', userIdentity, {}, 1000);
      // The connection is done: let the session creation start before the timeout
      await new Promise<void>(resolve => setImmediate(resolve));
      mock.timers.tick(1000);

      await assert.rejects(() => connection, { message: 'Connection timeout: not connected after 1000 ms' });
      assert.strictEqual(client.disconnect.mock.calls.length, 1);
      mock.timers.reset();
    });

    it('should still disconnect the client when closing the session fails', async () => {
      closeSession.mock.mockImplementation(async () => {
        throw new Error('BadSessionClosed');
      });
      const session: ClientSession = await createOPCUASession('opc.tcp://localhost:50000', userIdentity, {}, 15_000);

      await assert.rejects(() => session.close(false), { message: 'BadSessionClosed' });

      assert.deepStrictEqual(closeSession.mock.calls[0].arguments, [false]);
      assert.strictEqual(client.disconnect.mock.calls.length, 1);
    });

    it('should disconnect the client, instead of leaking it, when the session cannot be created', async () => {
      client.createSession2.mock.mockImplementation(async () => {
        throw new Error('BadUserAccessDenied');
      });

      await assert.rejects(() => createOPCUASession('opc.tcp://localhost:50000', userIdentity, {}, 15_000), {
        message: 'BadUserAccessDenied'
      });

      assert.strictEqual(client.disconnect.mock.calls.length, 1);
    });

    it('should report the connection error, not a disconnect error, when connecting fails', async () => {
      client.connect.mock.mockImplementation(async () => {
        throw new Error('ECONNREFUSED');
      });
      client.disconnect.mock.mockImplementation(async () => {
        throw new Error('not connected');
      });

      await assert.rejects(() => createOPCUASession('opc.tcp://localhost:50000', userIdentity, {}, 15_000), { message: 'ECONNREFUSED' });

      assert.strictEqual(client.createSession2.mock.calls.length, 0);
      assert.strictEqual(client.disconnect.mock.calls.length, 1);
    });
  });

  describe('toOPCUASecurityPolicy', () => {
    it('should properly convert into OPCUA SecurityPolicy', () => {
      assert.strictEqual(toOPCUASecurityPolicy('none'), 'none');
      assert.strictEqual(toOPCUASecurityPolicy('basic256'), 'Basic256');
      assert.strictEqual(toOPCUASecurityPolicy('basic128-rsa15'), 'Basic128Rsa15');
      assert.strictEqual(toOPCUASecurityPolicy('basic256-sha256'), 'Basic256Sha256');
      assert.strictEqual(toOPCUASecurityPolicy('aes128-sha256-rsa-oaep'), 'Aes128_Sha256_RsaOaep');
      assert.strictEqual(toOPCUASecurityPolicy('aes256-sha256-rsa-pss'), 'Aes256_Sha256_RsaPss');
      assert.strictEqual(toOPCUASecurityPolicy(null), undefined);
    });
  });

  describe('getOPCUASecurityWarnings', () => {
    it('should warn about the security mode None, whatever the policy and the certificate, and the deprecated policies', () => {
      const certificateId = 'certificateId';
      assert.deepStrictEqual(getOPCUASecurityWarnings({ securityMode: 'none', securityPolicy: 'none', certificateId: null }), [
        'opcua-security-none'
      ]);
      assert.deepStrictEqual(getOPCUASecurityWarnings({ securityMode: 'none', securityPolicy: 'basic256', certificateId }), [
        'opcua-security-none'
      ]);
      assert.deepStrictEqual(getOPCUASecurityWarnings({ securityMode: 'sign', securityPolicy: 'basic256', certificateId }), [
        'opcua-deprecated-policy'
      ]);
      assert.deepStrictEqual(
        getOPCUASecurityWarnings({ securityMode: 'sign-and-encrypt', securityPolicy: 'basic128-rsa15', certificateId }),
        ['opcua-deprecated-policy']
      );
      for (const securityPolicy of ['basic256-sha256', 'aes128-sha256-rsa-oaep', 'aes256-sha256-rsa-pss', undefined] as const) {
        assert.deepStrictEqual(getOPCUASecurityWarnings({ securityMode: 'sign-and-encrypt', securityPolicy, certificateId }), []);
      }
    });

    it('should warn about the Sign modes without certificate to present', () => {
      for (const securityMode of ['sign', 'sign-and-encrypt'] as const) {
        for (const certificateId of [null, undefined, '']) {
          assert.deepStrictEqual(getOPCUASecurityWarnings({ securityMode, securityPolicy: 'basic256-sha256', certificateId }), [
            'opcua-certificate-missing'
          ]);
        }
      }
      assert.deepStrictEqual(getOPCUASecurityWarnings({ securityMode: 'sign', securityPolicy: 'basic256', certificateId: null }), [
        'opcua-deprecated-policy',
        'opcua-certificate-missing'
      ]);
    });

    it('should warn about the user authentication by certificate without certificate, whatever the security mode', () => {
      for (const certificateId of [null, undefined, '']) {
        assert.deepStrictEqual(
          getOPCUASecurityWarnings({
            securityMode: 'none',
            securityPolicy: 'none',
            certificateId: null,
            authentication: { type: 'cert', certificateId }
          }),
          ['opcua-security-none', 'opcua-user-certificate-missing']
        );
        assert.deepStrictEqual(
          getOPCUASecurityWarnings({
            securityMode: 'sign-and-encrypt',
            securityPolicy: 'basic256-sha256',
            certificateId: 'certificateId',
            authentication: { type: 'cert', certificateId }
          }),
          ['opcua-user-certificate-missing']
        );
      }
      for (const authentication of [
        { type: 'cert', certificateId: 'userCertificateId' },
        { type: 'basic', username: 'user', password: 'password' },
        { type: 'none' }
      ] as const) {
        assert.deepStrictEqual(
          getOPCUASecurityWarnings({
            securityMode: 'sign-and-encrypt',
            securityPolicy: 'basic256-sha256',
            certificateId: 'certificateId',
            authentication
          }),
          []
        );
      }
    });

    it('should log the warnings', () => {
      const logger = new PinoLogger();
      const settings = { ...testData.south.list[2].settings, certificateId: 'certificateId' } as SouthOPCUASettings;
      logOPCUASecurityWarnings({ ...settings, securityMode: 'none', certificateId: null }, logger);
      logOPCUASecurityWarnings({ ...settings, securityMode: 'sign', securityPolicy: 'basic128-rsa15' }, logger);
      logOPCUASecurityWarnings({ ...settings, securityMode: 'sign', securityPolicy: 'aes256-sha256-rsa-pss' }, logger);
      logOPCUASecurityWarnings(
        { ...settings, securityMode: 'sign-and-encrypt', securityPolicy: 'basic256-sha256', certificateId: null },
        logger
      );
      // never connected: the connection fails first
      logOPCUASecurityWarnings(
        { ...settings, securityMode: 'sign-and-encrypt', securityPolicy: 'basic256-sha256', authentication: { type: 'cert' } },
        logger
      );

      assert.strictEqual(logger.warn.mock.calls.length, 3);
      assert.match(
        logger.warn.mock.calls[0].arguments[0] as string,
        /^Connected with the security mode None: the messages are neither signed nor encrypted/
      );
      assert.match(logger.warn.mock.calls[1].arguments[0] as string, /^Connected with the deprecated security policy "Basic128Rsa15"/);
      assert.match(
        logger.warn.mock.calls[2].arguments[0] as string,
        /^Connected with a certificate generated at the start of OIBus, as the connector selects none: it changes at each restart/
      );
    });
  });

  describe('toOPCUASecurityMode', () => {
    it('should properly convert into OPCUA SecurityMode', () => {
      assert.strictEqual(toOPCUASecurityMode('none'), 1);
      assert.strictEqual(toOPCUASecurityMode('sign'), 2);
      assert.strictEqual(toOPCUASecurityMode('sign-and-encrypt'), 3);
    });
  });

  describe('OPC UA certificate', () => {
    let certificate: CertificateKeyPair;
    let otherCertificate: { cert: string };
    let certificateService: Mocked<CertificateService>;

    const baseSettings: SouthOPCUASettings = {
      url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
      authentication: { type: 'none' },
      securityMode: 'sign',
      securityPolicy: 'basic256-sha256',
      certificateId: 'certificate-id',
      keepSessionAlive: false,
      connectionTimeout: 15_000,
      retryInterval: 10_000,
      readTimeout: 15_000,
      maxParallelRun: 1,
      subscription: {
        publishingInterval: 150,
        maxKeepAliveCount: 10,
        numberOfMessageBeforeFlush: 1000,
        delayBetweenFlush: 1000
      }
    };
    const options = {
      commonName: 'OIBus',
      countryName: 'FR',
      stateOrProvinceName: '',
      localityName: '',
      organizationName: '',
      keySize: 2048,
      daysBeforeExpiry: 365
    };

    before(async () => {
      const generated = await encryptionService.generateSelfSignedCertificate(options);
      otherCertificate = await encryptionService.generateSelfSignedCertificate({ ...options, commonName: 'CA' });
      // as the certificate service gives it: its private key decrypted
      certificate = {
        name: 'OIBus OPC UA',
        privateKey: generated.private,
        certificate: generated.cert,
        certificateChain: null
      };
    });

    beforeEach(() => {
      certificateService = createMock<CertificateService>({ getKeyPair: () => certificate });
    });

    afterEach(() => {
      mock.restoreAll();
    });

    it('should give the certificate of the store and its key to node-opcua, with its applicationUri', async () => {
      const { provider, applicationUri } = await getOPCUACertificate(certificate);

      assert.ok(provider.getCertificate().equals(new crypto.X509Certificate(certificate.certificate).raw));
      assert.strictEqual(provider.getCertificateChain().length, 1);
      const privateKey = provider.getPrivateKey() as { hidden: crypto.KeyObject };
      assert.ok(new crypto.X509Certificate(certificate.certificate).checkPrivateKey(privateKey.hidden));
      // the URI of the subjectAltName of the certificate, which the server checks
      assert.strictEqual(applicationUri, `urn:${os.hostname()}:OIBus`);
    });

    it('should add the chain of the certificate', async () => {
      const { provider } = await getOPCUACertificate({ ...certificate, certificateChain: otherCertificate.cert });

      const chain = provider.getCertificateChain();
      assert.strictEqual(chain.length, 2);
      assert.ok(chain[1].equals(new crypto.X509Certificate(otherCertificate.cert).raw));
    });

    it('should generate one certificate in memory for the connectors without certificate', async () => {
      const { provider, applicationUri } = await getOPCUACertificate(null);
      const { provider: sameProvider } = await getOPCUACertificate(null);

      assert.ok(provider instanceof InMemoryCertificateKeyPairProvider);
      assert.strictEqual(sameProvider, provider);
      assert.ok(provider.getCertificate().length > 0);
      assert.strictEqual(applicationUri, `urn:${os.hostname()}:OIBus`);
    });

    it('should create session configs with the certificate selected in the settings', async () => {
      const { options: sessionOptions } = await createSessionConfigs(
        'connectorId',
        'connectorName',
        baseSettings,
        15_000,
        certificateService,
        isServerTrusted
      );

      assert.deepStrictEqual(certificateService.getKeyPair.mock.calls[0].arguments, [
        'certificate-id',
        'client-authentication',
        OPCUA_CERTIFICATE_KEY_TYPES
      ]);
      const provider = sessionOptions.certificateKeyPairProvider as InMemoryCertificateKeyPairProvider;
      assert.ok(provider.getCertificate().equals(new crypto.X509Certificate(certificate.certificate).raw));
      assert.strictEqual(sessionOptions.applicationUri, `urn:${os.hostname()}:OIBus`);
      assert.strictEqual(sessionOptions.certificateFile, undefined);
      assert.strictEqual(sessionOptions.privateKeyFile, undefined);
    });

    it('should tell which certificates OIBus presents have expired when the session cannot be opened', () => {
      const expired = (id: string) => ({ ...testData.certificates.list[0], id, name: id, expiry: '2020-01-01T00:00:00.000Z' });
      certificateService.list.mock.mockImplementation(() => [expired('certificate-id'), expired('user-id'), expired('other')]);
      const error = new Error('BadCertificateTimeInvalid');
      const messageOf = (settings: SouthOPCUASettings) => (toOPCUASessionError(error, settings, certificateService) as Error).message;

      assert.strictEqual(
        messageOf(baseSettings),
        'BadCertificateTimeInvalid. The certificate "certificate-id" that OIBus presents expired on 2020-01-01T00:00:00.000Z: renew it'
      );
      assert.match(
        messageOf({ ...baseSettings, authentication: { type: 'cert', certificateId: 'user-id' } }),
        /"certificate-id" that OIBus presents .* "user-id" that OIBus presents/
      );
      assert.strictEqual(messageOf({ ...baseSettings, certificateId: null }), 'BadCertificateTimeInvalid');
    });

    it('should not create session configs when the selected certificate no longer exists', async () => {
      certificateService.getKeyPair.mock.mockImplementation(() => {
        throw new NotFoundError('Certificate "certificate-id" not found');
      });

      await assert.rejects(
        () => createSessionConfigs('connectorId', 'connectorName', baseSettings, 15_000, certificateService, isServerTrusted),
        {
          message: 'Certificate "certificate-id" not found'
        }
      );
    });
  });

  describe('createSessionConfigs', () => {
    let decryptTextMock: ReturnType<typeof mock.fn>;
    let userCertificate: { cert: string; private: string };

    let certificateService: Mocked<CertificateService>;
    let ephemeralProvider: InMemoryCertificateKeyPairProvider;

    beforeEach(async () => {
      decryptTextMock = mock.method(encryptionService, 'decryptText', (text: unknown) => text) as ReturnType<typeof mock.fn>;
      userCertificate ??= await encryptionService.generateSelfSignedCertificate({
        commonName: 'OIBus user',
        countryName: 'FR',
        stateOrProvinceName: '',
        localityName: '',
        organizationName: '',
        keySize: 2048,
        daysBeforeExpiry: 365
      });
      certificateService = createMock<CertificateService>({
        getKeyPair: () => ({ name: 'user', certificate: userCertificate.cert, certificateChain: null, privateKey: userCertificate.private })
      });
      // without certificate, the one generated in memory
      ephemeralProvider = (await getOPCUACertificate(null)).provider;
    });

    afterEach(() => {
      mock.restoreAll();
    });

    it('should properly create session configs without auth', async () => {
      const southSettings: SouthOPCUASettings = {
        url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
        authentication: { type: 'none' },
        securityMode: 'none',
        securityPolicy: 'none',
        keepSessionAlive: false,
        connectionTimeout: 15_000,
        retryInterval: 10_000,
        readTimeout: 15_000,
        maxParallelRun: 1,
        subscription: {
          publishingInterval: 150,
          maxKeepAliveCount: 10,
          numberOfMessageBeforeFlush: 1000,
          delayBetweenFlush: 1000
        }
      };
      assert.deepStrictEqual(
        await createSessionConfigs('connectorId', 'connectorName', southSettings, 15_000, certificateService, isServerTrusted),
        {
          options: {
            applicationName: 'OIBus',
            applicationUri: `urn:${os.hostname()}:OIBus`,
            certificateKeyPairProvider: ephemeralProvider,
            clientCertificateManager: new ServerIdentityCertificateStore(isServerTrusted, ephemeralProvider.getCertificate()),
            clientName: 'connectorName-connectorId',
            connectionStrategy: { initialDelay: 1000, maxRetry: 1 },
            endpointMustExist: false,
            keepPendingSessionsOnDisconnect: false,
            keepSessionAlive: false,
            transportTimeout: 15000,
            defaultTransactionTimeout: 15000,
            securityMode: 1,
            securityPolicy: 'none'
          },
          userIdentity: { type: UserTokenType.Anonymous }
        }
      );
    });

    it('should properly create session configs with basic auth', async () => {
      const southSettings: SouthOPCUASettings = {
        url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
        authentication: { type: 'basic', username: 'user', password: 'password' },
        securityMode: 'none',
        securityPolicy: 'none',
        keepSessionAlive: false,
        connectionTimeout: 15_000,
        retryInterval: 10_000,
        readTimeout: 15_000,
        maxParallelRun: 1,
        subscription: {
          publishingInterval: 150,
          maxKeepAliveCount: 10,
          numberOfMessageBeforeFlush: 1000,
          delayBetweenFlush: 1000
        }
      };
      assert.deepStrictEqual(
        await createSessionConfigs('connectorId', 'connectorName', southSettings, 15_000, certificateService, isServerTrusted),
        {
          options: {
            applicationName: 'OIBus',
            applicationUri: `urn:${os.hostname()}:OIBus`,
            certificateKeyPairProvider: ephemeralProvider,
            clientCertificateManager: new ServerIdentityCertificateStore(isServerTrusted, ephemeralProvider.getCertificate()),
            clientName: 'connectorName-connectorId',
            connectionStrategy: { initialDelay: 1000, maxRetry: 1 },
            endpointMustExist: false,
            keepPendingSessionsOnDisconnect: false,
            keepSessionAlive: false,
            transportTimeout: 15000,
            defaultTransactionTimeout: 15000,
            securityMode: 1,
            securityPolicy: 'none'
          },
          userIdentity: {
            type: UserTokenType.UserName,
            userName: southSettings.authentication.username!,
            password: southSettings.authentication.password!
          }
        }
      );
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, [southSettings.authentication.password!]);
    });

    it('should properly create session configs with cert auth', async () => {
      const northSettings: NorthOPCUASettings = {
        url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
        authentication: { type: 'cert', certificateId: 'user-certificate-id' },
        securityMode: 'none',
        securityPolicy: 'none',
        keepSessionAlive: false,
        connectionTimeout: 20_000,
        writeTimeout: 5000,
        retryInterval: 10_000
      };
      const { options, userIdentity } = await createSessionConfigs(
        'connectorId',
        'connectorName',
        northSettings,
        northSettings.writeTimeout,
        certificateService,
        isServerTrusted
      );
      const { keyOperations, ...identity } = userIdentity as UserIdentityInfoX509;
      assert.deepStrictEqual(
        { options, userIdentity: identity },
        {
          options: {
            applicationName: 'OIBus',
            applicationUri: `urn:${os.hostname()}:OIBus`,
            certificateKeyPairProvider: ephemeralProvider,
            clientCertificateManager: new ServerIdentityCertificateStore(isServerTrusted, ephemeralProvider.getCertificate()),
            clientName: 'connectorName-connectorId',
            connectionStrategy: { initialDelay: 1000, maxRetry: 1 },
            endpointMustExist: false,
            keepPendingSessionsOnDisconnect: false,
            keepSessionAlive: false,
            transportTimeout: 20000,
            defaultTransactionTimeout: 5000,
            securityMode: 1,
            securityPolicy: 'none'
          },
          userIdentity: {
            type: UserTokenType.Certificate,
            certificateData: new crypto.X509Certificate(userCertificate.cert).raw
          }
        }
      );
      // the user token is signed with the key of the user certificate, which is not handed to node-opcua as a raw PEM
      const data = Buffer.from('user token');
      const signature = await keyOperations!.sign(data, { padding: 'RSA-PKCS1-v1_5', hash: 'SHA-256' });
      assert.ok(crypto.verify('sha256', data, new crypto.X509Certificate(userCertificate.cert).publicKey, signature));
      // the certificate of the user, from the store, and not the one securing the connection (none here)
      assert.deepStrictEqual(
        certificateService.getKeyPair.mock.calls.map(call => call.arguments),
        [['user-certificate-id', 'client-authentication', OPCUA_CERTIFICATE_KEY_TYPES]]
      );
    });

    it('should refuse the cert auth without a certificate selected', async () => {
      const northSettings: NorthOPCUASettings = {
        url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
        authentication: { type: 'cert', certificateId: null },
        securityMode: 'none',
        securityPolicy: 'none',
        keepSessionAlive: false,
        connectionTimeout: 20_000,
        writeTimeout: 5000,
        retryInterval: 10_000
      };
      await assert.rejects(
        createSessionConfigs('connectorId', 'connectorName', northSettings, 5000, certificateService, isServerTrusted),
        new Error(
          'The user authentication by certificate selects no certificate: select the certificate identifying the user, from ' +
            'the certificate store, in the authentication settings'
        )
      );
      assert.strictEqual(certificateService.getKeyPair.mock.calls.length, 0);
    });
  });

  describe('getHistoryReadRequest', () => {
    const startTime = '2025-09-01T00:00:00.000Z';
    const endTime = '2025-09-02T00:00:00.000Z';
    const nodesToRead: Array<HistoryReadValueIdOptions> = [
      { nodeId: 'ns=1;s=node1', indexRange: undefined, dataEncoding: undefined },
      { nodeId: 'ns=1;s=node2', indexRange: undefined, dataEncoding: undefined }
    ];

    it('should return a HistoryReadRequest with ReadProcessedDetails for "average" aggregate', () => {
      const result = getHistoryReadRequest(startTime, endTime, 'average', '10s', nodesToRead);
      assert.strictEqual(result.constructor.name, 'HistoryReadRequest');
      assert.strictEqual(result.historyReadDetails!.constructor.name, 'ReadProcessedDetails');
      assert.strictEqual((result.historyReadDetails as ReadProcessedDetails).processingInterval, 10000);
      assert.strictEqual(result.nodesToRead!.length, nodesToRead.length);
      assert.strictEqual(result.timestampsToReturn, TimestampsToReturn.Both);
      assert.strictEqual(result.releaseContinuationPoints, false);
    });

    it('should return a HistoryReadRequest with ReadProcessedDetails for "minimum" aggregate', () => {
      const result = getHistoryReadRequest(startTime, endTime, 'minimum', '10s', nodesToRead);
      assert.strictEqual(result.constructor.name, 'HistoryReadRequest');
      assert.strictEqual(result.historyReadDetails!.constructor.name, 'ReadProcessedDetails');
    });

    it('should return a HistoryReadRequest with ReadProcessedDetails for "maximum" aggregate', () => {
      const result = getHistoryReadRequest(startTime, endTime, 'maximum', '10s', nodesToRead);
      assert.strictEqual(result.constructor.name, 'HistoryReadRequest');
      assert.strictEqual(result.historyReadDetails!.constructor.name, 'ReadProcessedDetails');
    });

    it('should return a HistoryReadRequest with ReadProcessedDetails for "count" aggregate', () => {
      const result = getHistoryReadRequest(startTime, endTime, 'count', '10s', nodesToRead);
      assert.strictEqual(result.constructor.name, 'HistoryReadRequest');
      assert.strictEqual(result.historyReadDetails!.constructor.name, 'ReadProcessedDetails');
    });

    it('should return a HistoryReadRequest with ReadRawModifiedDetails for "raw" aggregate', () => {
      const result = getHistoryReadRequest(startTime, endTime, 'raw', undefined, nodesToRead);
      assert.strictEqual(result.constructor.name, 'HistoryReadRequest');
      assert.strictEqual(result.historyReadDetails!.constructor.name, 'ReadRawModifiedDetails');
    });

    it('should return a HistoryReadRequest with ReadRawModifiedDetails by default', () => {
      const result = getHistoryReadRequest(startTime, endTime, 'unknown', undefined, nodesToRead);
      assert.strictEqual(result.historyReadDetails!.constructor.name, 'ReadRawModifiedDetails');
    });
  });

  describe('getResamplingValue', () => {
    it('should return 1000 for "1s"', () => {
      assert.strictEqual(getResamplingValue('1s'), 1000);
    });
    it('should return 10000 for "10s"', () => {
      assert.strictEqual(getResamplingValue('10s'), 10000);
    });
    it('should return 30000 for "30s"', () => {
      assert.strictEqual(getResamplingValue('30s'), 30000);
    });
    it('should return 60000 for "1min"', () => {
      assert.strictEqual(getResamplingValue('1min'), 60000);
    });
    it('should return 3600000 for "1h"', () => {
      assert.strictEqual(getResamplingValue('1h'), 3600000);
    });
    it('should return 86400000 for "1d"', () => {
      assert.strictEqual(getResamplingValue('1d'), 86400000);
    });
    it('should return undefined for "none"', () => {
      assert.strictEqual(getResamplingValue('none'), undefined);
    });
    it('should return undefined for undefined input', () => {
      assert.strictEqual(getResamplingValue(undefined), undefined);
    });
    it('should return undefined for unknown input', () => {
      assert.strictEqual(getResamplingValue('unknown'), undefined);
    });
  });

  describe('getTimestamp', () => {
    const oibusTimestamp = '2025-09-04T12:00:00.000Z';

    it('should return sourceTimestamp when timestampOrigin is "point" and sourceTimestamp exists', () => {
      const dataValue = { sourceTimestamp: new Date('2025-09-04T10:00:00.000Z') } as DataValue;
      const settings: SouthOPCUAItemSettings = { timestampOrigin: 'point' } as SouthOPCUAItemSettings;
      assert.strictEqual(getTimestamp(dataValue, settings, oibusTimestamp), dataValue.sourceTimestamp!.toISOString());
    });

    it('should return oibusTimestamp when timestampOrigin is "point" and sourceTimestamp is missing', () => {
      const dataValue = {} as DataValue;
      const settings: SouthOPCUAItemSettings = { timestampOrigin: 'point' } as SouthOPCUAItemSettings;
      assert.strictEqual(getTimestamp(dataValue, settings, oibusTimestamp), oibusTimestamp);
    });

    it('should return serverTimestamp when timestampOrigin is "server" and serverTimestamp exists', () => {
      const dataValue = { serverTimestamp: new Date('2025-09-04T11:00:00.000Z') } as DataValue;
      const settings: SouthOPCUAItemSettings = { timestampOrigin: 'server' } as SouthOPCUAItemSettings;
      assert.strictEqual(getTimestamp(dataValue, settings, oibusTimestamp), dataValue.serverTimestamp!.toISOString());
    });

    it('should return oibusTimestamp when timestampOrigin is "server" and serverTimestamp is missing', () => {
      const dataValue = {} as DataValue;
      const settings: SouthOPCUAItemSettings = { timestampOrigin: 'server' } as SouthOPCUAItemSettings;
      assert.strictEqual(getTimestamp(dataValue, settings, oibusTimestamp), oibusTimestamp);
    });

    it('should return oibusTimestamp when timestampOrigin is not specified', () => {
      const dataValue = {
        sourceTimestamp: new Date('2025-09-04T10:00:00.000Z'),
        serverTimestamp: new Date('2025-09-04T11:00:00.000Z')
      } as DataValue;
      const settings = {} as SouthOPCUAItemSettings;
      assert.strictEqual(getTimestamp(dataValue, settings, oibusTimestamp), oibusTimestamp);
    });

    it('should return oibusTimestamp when timestampOrigin is neither "point" nor "server"', () => {
      const dataValue = {
        sourceTimestamp: new Date('2025-09-04T10:00:00.000Z'),
        serverTimestamp: new Date('2025-09-04T11:00:00.000Z')
      } as DataValue;
      const settings: SouthOPCUAItemSettings = { timestampOrigin: 'other' as unknown } as SouthOPCUAItemSettings;
      assert.strictEqual(getTimestamp(dataValue, settings, oibusTimestamp), oibusTimestamp);
    });
  });

  describe('parseOPCUAValue', () => {
    let logger: PinoLogger;

    beforeEach(() => {
      logger = new PinoLogger();
    });

    it('should return the string value without null terminator for DataType.String', () => {
      const opcuaVariant = { dataType: DataType.String, value: 'test\0string' } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), 'test');
    });

    it('should return empty string if DataType.String has a null value', () => {
      const opcuaVariant = { dataType: DataType.String, value: null } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), '');
    });

    it('should return the string representation for numeric DataTypes', () => {
      const testCases = [
        { dataType: DataType.Float, value: 3.14 },
        { dataType: DataType.Double, value: 3.14159 },
        { dataType: DataType.SByte, value: -128 },
        { dataType: DataType.Int16, value: -32768 },
        { dataType: DataType.Int32, value: -2147483648 },
        { dataType: DataType.Byte, value: 255 },
        { dataType: DataType.UInt16, value: 65535 },
        { dataType: DataType.UInt32, value: 4294967295 }
      ];
      testCases.forEach(({ dataType, value }) => {
        const opcuaVariant = { dataType, value } as Variant;
        assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), value.toString());
      });
    });

    it('should return the correct string representation for DataType.UInt64', () => {
      const opcuaVariant = { dataType: DataType.UInt64, value: [0x12345678, 0x9abcdef0] } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), '1311768467463790320');
    });

    it('should return the correct string representation for DataType.Int64', () => {
      const opcuaVariant = { dataType: DataType.Int64, value: [0x12345678, 0x9abcdef0] } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), '1311768467463790320');
    });

    it('should return the hex string for DataType.ByteString', () => {
      const opcuaVariant = { dataType: DataType.ByteString, value: Buffer.from([0x01, 0x02, 0x03]) } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), '010203');
    });

    it('should return "1" for true and "0" for false for DataType.Boolean', () => {
      const trueVariant = { dataType: DataType.Boolean, value: true } as Variant;
      const falseVariant = { dataType: DataType.Boolean, value: false } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', trueVariant, logger), '1');
      assert.strictEqual(parseOPCUAValue('item1', falseVariant, logger), '0');
    });

    it('should return the ISO string for DataType.DateTime', () => {
      const date = new Date('2025-09-04T12:00:00.000Z');
      const opcuaVariant = { dataType: DataType.DateTime, value: date } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), DateTime.fromJSDate(date).toUTC().toISO());
    });

    it('should return an empty string for DataType.Null', () => {
      const opcuaVariant = { dataType: DataType.Null, value: null } as Variant;
      assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, logger), '');
    });

    it('should log a debug message and return an empty string for unsupported DataTypes', () => {
      const debugLogger = new PinoLogger();
      const testCases = [
        DataType.Variant,
        DataType.DataValue,
        DataType.DiagnosticInfo,
        DataType.ExpandedNodeId,
        DataType.ExtensionObject,
        DataType.XmlElement,
        DataType.NodeId,
        DataType.LocalizedText,
        DataType.QualifiedName,
        DataType.Guid,
        DataType.StatusCode
      ];
      testCases.forEach(dataType => {
        const opcuaVariant = { dataType, value: {} } as Variant;
        assert.strictEqual(parseOPCUAValue('item1', opcuaVariant, debugLogger), '');
        assert.ok(
          (debugLogger.debug as ReturnType<typeof mock.fn>).mock.calls.some(
            c =>
              typeof c.arguments[0] === 'string' &&
              (c.arguments[0] as string).includes(`Item item1 with value [object Object] of type ${dataType} could not be parsed`)
          )
        );
      });
    });
  });

  describe('logMessages', () => {
    let logger: PinoLogger;

    beforeEach(() => {
      logger = new PinoLogger();
    });

    it('should log all affected nodes if their number is less than or equal to MAX_NUMBER_OF_NODE_TO_LOG', () => {
      const logs = new Map<string, { description: string; affectedNodes: Array<string> }>();
      logs.set('200', { description: 'Success', affectedNodes: ['node1', 'node2'] });
      logMessages(logs, logger);
      assert.deepStrictEqual((logger.debug as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        {},
        'Success with status code 200: [node1,node2]'
      ]);
    });

    it('should log first and last affected nodes if their number exceeds MAX_NUMBER_OF_NODE_TO_LOG', () => {
      const logs = new Map<string, { description: string; affectedNodes: Array<string> }>();
      const nodes = Array.from({ length: MAX_NUMBER_OF_NODE_TO_LOG + 1 }, (_, i) => `node${i + 1}`);
      logs.set('500', { description: 'Error', affectedNodes: nodes });
      logMessages(logs, logger);
      assert.deepStrictEqual((logger.debug as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        {},
        `500 status code (Error): [node1..node${MAX_NUMBER_OF_NODE_TO_LOG + 1}]`
      ]);
    });

    it('should log nothing if logs map is empty', () => {
      const logs = new Map<string, { description: string; affectedNodes: Array<string> }>();
      logMessages(logs, logger);
      assert.strictEqual((logger.debug as ReturnType<typeof mock.fn>).mock.calls.length, 0);
    });

    it('should attach the given logCtx to every log line', () => {
      const logs = new Map<string, { description: string; affectedNodes: Array<string> }>();
      logs.set('200', { description: 'Success', affectedNodes: ['node1', 'node2'] });
      logMessages(logs, logger, { groupId: 'group1', groupName: 'Group 1' });
      assert.deepStrictEqual((logger.debug as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        { groupId: 'group1', groupName: 'Group 1' },
        'Success with status code 200: [node1,node2]'
      ]);
    });

    it('should handle multiple status codes in the logs map', () => {
      const logs = new Map<string, { description: string; affectedNodes: Array<string> }>();
      logs.set('200', { description: 'Success', affectedNodes: ['node1', 'node2'] });
      logs.set('500', {
        description: 'Error',
        affectedNodes: Array.from({ length: MAX_NUMBER_OF_NODE_TO_LOG + 1 }, (_, i) => `node${i + 1}`)
      });
      logMessages(logs, logger);
      assert.strictEqual((logger.debug as ReturnType<typeof mock.fn>).mock.calls.length, 2);
      assert.ok(
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some(c => c.arguments[1] === 'Success with status code 200: [node1,node2]')
      );
      assert.ok(
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some(
          c => c.arguments[1] === `500 status code (Error): [node1..node${MAX_NUMBER_OF_NODE_TO_LOG + 1}]`
        )
      );
    });
  });
});

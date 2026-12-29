import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { beforeEach, describe, it, mock } from 'node:test';

import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type {
  PresentedServerIdentity,
  ServerIdentity,
  ServerIdentityTrustStatus,
  TrustedServerIdentity,
  X509ServerIdentityDetails
} from '../../shared/model/domain/server-identity.model';

import type { OIBusError } from '../model/engine.model';
import { OIBusValidationError } from '../model/types';
import { createTestCertificate } from '../tests/utils/certificate-utils';
import testData from '../tests/utils/test-data';
import { createMock } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import type { StoreTrustSettings } from './server-trust.utils';
import {
  explainExpiredCertificates,
  getStoreTrustSettings,
  getTrustedEntryId,
  resolveFormServerIdentity,
  retrievePresentedServerIdentity,
  retrieveServerIdentityToTrust,
  testConnectionWithServerIdentity,
  toServerNotTrustedError,
  toServerTrustDTO,
  toServerTrustStateDTO,
  toStoreServerTrust,
  toTrustedEntrySettings,
  toTrustSettingsUpdate,
  trustFormIdentityInStore
} from './server-trust.utils';
import type { TrustedStoreEntry } from './utils-server-identity';
import { setValidityError } from './utils-tls';

const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
const trusted: TrustedServerIdentity = {
  ...identity,
  certificateId: 'certificateId',
  certificateName: 'Server',
  trustedBy: 'admin',
  trustedAt: '2026-01-01T00:00:00.000Z'
};
const other: ServerIdentity = { ...identity, fingerprint: 'EF:01' };
// the host key of an SSH server (`ssh-ed25519` and 32 bytes of key), in the OpenSSH format
const HOST_KEY = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 1)]);
const PUBLIC_KEY = `ssh-ed25519 ${HOST_KEY.toString('base64')}`;

const objectAttribute = (
  attributes: Array<string>,
  enablingConditions: OIBusObjectAttribute['enablingConditions'] = [],
  key = 'settings'
): OIBusObjectAttribute => ({
  type: 'object',
  key,
  translationKey: '',
  displayProperties: { visible: true, wrapInBox: false },
  enablingConditions,
  validators: [],
  attributes: attributes.map(attribute => ({
    type: 'string',
    key: attribute,
    translationKey: '',
    defaultValue: null,
    validators: [],
    displayProperties: { row: 0, columns: 4, displayInViewMode: true }
  }))
});

describe('Server trust utils', () => {
  describe('resolveFormServerIdentity', () => {
    const saved = { identity: trusted };

    it('should trust no identity in the form without fingerprint, or with the saved one, without asking the server', async () => {
      const retrieve = mock.fn(async () => other);

      assert.strictEqual(await resolveFormServerIdentity(saved, null, retrieve), null);
      assert.strictEqual(await resolveFormServerIdentity(saved, identity.fingerprint, retrieve), null);
      assert.strictEqual(retrieve.mock.callCount(), 0);
    });

    it('should trust the identity of the fingerprint trusted in the form when the server presents it', async () => {
      assert.strictEqual(await resolveFormServerIdentity(saved, other.fingerprint, async () => other), other);
      assert.strictEqual(await resolveFormServerIdentity({ identity: null }, other.fingerprint, async () => other), other);
    });

    it('should compare the fingerprints of certificates whatever their case and separators', async () => {
      const retrieve = mock.fn(async () => other);

      assert.strictEqual(await resolveFormServerIdentity(saved, 'ab:cd', retrieve), null);
      assert.strictEqual(await resolveFormServerIdentity(saved, 'ef01', retrieve), other);
      assert.strictEqual(await retrieveServerIdentityToTrust({ retrieveServerIdentity: async () => other }, 'ef-01'), other);
    });

    it('should trust no identity in the form when the server does not present the fingerprint trusted in the form', async () => {
      assert.strictEqual(await resolveFormServerIdentity(saved, 'other', async () => other), null);
      assert.strictEqual(await resolveFormServerIdentity(saved, 'other', async () => null), null);
    });
  });

  describe('testConnectionWithServerIdentity', () => {
    let connector: {
      retrieveServerIdentity: ReturnType<typeof mock.fn<() => Promise<ServerIdentity | null>>>;
      getServerIdentityTrustStatus: ReturnType<typeof mock.fn<(presented: ServerIdentity) => ServerIdentityTrustStatus>>;
      testConnection: ReturnType<typeof mock.fn<() => Promise<OIBusConnectionTestResult>>>;
    };

    beforeEach(() => {
      connector = {
        retrieveServerIdentity: mock.fn(async (): Promise<ServerIdentity | null> => identity),
        getServerIdentityTrustStatus: mock.fn((_presented: ServerIdentity): ServerIdentityTrustStatus => 'trusted'),
        testConnection: mock.fn(async () => ({ items: [{ key: 'State', value: 'Running' }] }))
      };
    });

    it('should test the connection of a connector which does not check its server', async () => {
      connector.retrieveServerIdentity.mock.mockImplementation(async () => null);

      assert.deepStrictEqual(await testConnectionWithServerIdentity(connector, false), {
        items: [{ key: 'State', value: 'Running' }]
      });
      assert.strictEqual(connector.getServerIdentityTrustStatus.mock.callCount(), 0);
    });

    it('should test the connection to a trusted server, with its identity', async () => {
      assert.deepStrictEqual(await testConnectionWithServerIdentity(connector, false), {
        items: [{ key: 'State', value: 'Running' }],
        serverIdentity: { identity, status: 'trusted' }
      });
      assert.deepStrictEqual(connector.getServerIdentityTrustStatus.mock.calls[0].arguments, [identity]);
    });

    it('should not test further the connection to a server not trusted', async () => {
      connector.getServerIdentityTrustStatus.mock.mockImplementation(() => 'unknown');
      assert.deepStrictEqual(await testConnectionWithServerIdentity(connector, true), {
        items: [],
        serverIdentity: { identity, status: 'unknown' }
      });
      connector.getServerIdentityTrustStatus.mock.mockImplementation(() => 'changed');
      assert.deepStrictEqual(await testConnectionWithServerIdentity(connector, true), {
        items: [],
        serverIdentity: { identity, status: 'changed' }
      });
      assert.strictEqual(connector.testConnection.mock.callCount(), 0);
    });

    it('should fail the test of a server not trusted for a caller which does not show its identity', async () => {
      connector.getServerIdentityTrustStatus.mock.mockImplementation(() => 'unknown');
      await assert.rejects(
        testConnectionWithServerIdentity(connector, false),
        new Error(
          'The server presents the certificate AB:CD, which is not trusted: the connection was not tested further. Review its identity and trust it to connect'
        )
      );
      connector.getServerIdentityTrustStatus.mock.mockImplementation(() => 'changed');
      await assert.rejects(
        testConnectionWithServerIdentity(connector, false),
        new Error(
          'The server presents the certificate AB:CD, which is not the trusted one: the connection was not tested further. Review its identity and trust it to connect'
        )
      );
      assert.strictEqual(connector.testConnection.mock.callCount(), 0);
    });
  });

  describe('getStoreTrustSettings', () => {
    const enabledWithoutModule = objectAttribute(
      ['useOiaModule', 'specificSettings'],
      [{ referralPathFromRoot: 'useOiaModule', targetPathFromRoot: 'specificSettings', values: [false] }]
    );
    enabledWithoutModule.attributes[1] = objectAttribute(['certificateValidation', 'trustedCertificateId'], [], 'specificSettings');

    it('should give no settings for a connector which does not check the identity of its server', () => {
      assert.strictEqual(getStoreTrustSettings({ settings: objectAttribute([]) }, { trustedCertificateId: 'id' }), null);
    });

    it('should give the settings themselves, with the key of the entry of the kind of identity of the server', () => {
      const settings = { trustedCertificateId: 'id' };
      assert.deepStrictEqual(
        getStoreTrustSettings({ serverIdentity: 'x509', settings: objectAttribute(['trustedCertificateId']) }, settings),
        {
          values: settings,
          entryKey: 'trustedCertificateId',
          withValidation: false
        }
      );
      assert.deepStrictEqual(
        getStoreTrustSettings({ serverIdentity: 'ssh-host-key', settings: objectAttribute(['trustedHostKeyId']) }, settings),
        { values: settings, entryKey: 'trustedHostKeyId', withValidation: false }
      );
      assert.deepStrictEqual(
        getStoreTrustSettings(
          { serverIdentity: 'x509', settings: objectAttribute(['certificateValidation', 'trustedCertificateId']) },
          settings
        ),
        { values: settings, entryKey: 'trustedCertificateId', withValidation: true }
      );
    });

    it('should give their object attribute named by the manifest, while it is enabled', () => {
      const manifest = { serverIdentity: 'x509' as const, serverTrustSettingsKey: 'specificSettings', settings: enabledWithoutModule };
      const specificSettings = { certificateValidation: 'trusted' };

      assert.deepStrictEqual(getStoreTrustSettings(manifest, { useOiaModule: false, specificSettings }), {
        values: specificSettings,
        entryKey: 'trustedCertificateId',
        withValidation: true
      });
      assert.strictEqual(getStoreTrustSettings(manifest, { useOiaModule: true, specificSettings }), null);
      assert.strictEqual(getStoreTrustSettings(manifest, { useOiaModule: false, specificSettings: null }), null);
      // an attribute which is not an object
      assert.strictEqual(getStoreTrustSettings({ ...manifest, serverTrustSettingsKey: 'useOiaModule' }, { useOiaModule: {} }), null);
    });

    it('should give no settings while the attribute selecting the entry is disabled, its certificate validation aside', () => {
      const opcua = {
        serverIdentity: 'x509' as const,
        settings: objectAttribute(
          ['securityMode', 'trustedCertificateId'],
          [{ referralPathFromRoot: 'securityMode', targetPathFromRoot: 'trustedCertificateId', values: ['sign', 'sign-and-encrypt'] }]
        )
      };
      const tls = {
        serverIdentity: 'x509' as const,
        settings: objectAttribute(
          ['certificateValidation', 'trustedCertificateId'],
          [{ referralPathFromRoot: 'certificateValidation', targetPathFromRoot: 'trustedCertificateId', values: ['trusted'] }]
        )
      };

      // OPC UA does not check the certificate of its server with the security mode None
      assert.strictEqual(getStoreTrustSettings(opcua, { securityMode: 'none', trustedCertificateId: 'id' }), null);
      assert.strictEqual(
        getStoreTrustSettings(opcua, { securityMode: 'sign', trustedCertificateId: 'id' })?.entryKey,
        'trustedCertificateId'
      );
      // a TLS connector trusting an identity in its form selects the trusted validation
      assert.strictEqual(getStoreTrustSettings(tls, { certificateValidation: 'standard' })?.withValidation, true);
    });
  });

  describe('getTrustedEntryId', () => {
    it('should give the entry the settings select', () => {
      assert.strictEqual(
        getTrustedEntryId({ values: { trustedHostKeyId: 'hostKey' }, entryKey: 'trustedHostKeyId', withValidation: false }),
        'hostKey'
      );
      assert.strictEqual(
        getTrustedEntryId({
          values: { certificateValidation: 'trusted', trustedCertificateId: 'id' },
          entryKey: 'trustedCertificateId',
          withValidation: true
        }),
        'id'
      );
    });

    it('should give none without entry selected, or with the standard validation', () => {
      assert.strictEqual(getTrustedEntryId(null), null);
      assert.strictEqual(
        getTrustedEntryId({ values: { trustedHostKeyId: '' }, entryKey: 'trustedHostKeyId', withValidation: false }),
        null
      );
      assert.strictEqual(getTrustedEntryId({ values: {}, entryKey: 'trustedHostKeyId', withValidation: false }), null);
      assert.strictEqual(
        getTrustedEntryId({
          values: { certificateValidation: 'standard', trustedCertificateId: 'id' },
          entryKey: 'trustedCertificateId',
          withValidation: true
        }),
        null
      );
    });
  });

  describe('toTrustedEntrySettings', () => {
    it('should select the entry, with the trusted validation of a TLS connector', () => {
      assert.deepStrictEqual(toTrustedEntrySettings({ values: {}, entryKey: 'trustedHostKeyId', withValidation: false }, 'id'), {
        trustedHostKeyId: 'id'
      });
      assert.deepStrictEqual(toTrustedEntrySettings({ values: {}, entryKey: 'trustedCertificateId', withValidation: true }, 'id'), {
        certificateValidation: 'trusted',
        trustedCertificateId: 'id'
      });
    });
  });

  describe('toTrustSettingsUpdate', () => {
    it('should set the values in the settings, or in their object attribute', () => {
      assert.deepStrictEqual(toTrustSettingsUpdate('settings', undefined, { trustedHostKeyId: 'id' }), {
        expression: "json_set(settings, '$.trustedHostKeyId', ?)",
        parameters: ['id']
      });
      assert.deepStrictEqual(
        toTrustSettingsUpdate('north_settings', 'specificSettings', { certificateValidation: 'trusted', trustedCertificateId: 'id' }),
        {
          expression:
            "json_set(north_settings, '$.specificSettings.certificateValidation', ?, '$.specificSettings.trustedCertificateId', ?)",
          parameters: ['trusted', 'id']
        }
      );
    });

    it('should refuse keys which are not identifiers', () => {
      assert.throws(() => toTrustSettingsUpdate('settings', "a'b", { trustedHostKeyId: 'id' }), new Error(`Invalid settings key "a'b"`));
      assert.throws(() => toTrustSettingsUpdate('settings', undefined, { 'a.b': 'id' }), new Error('Invalid settings key "a.b"'));
    });
  });

  describe('trustFormIdentityInStore', () => {
    const certificateIdentity: ServerIdentity = {
      type: 'x509',
      fingerprint: 'AB:CD',
      details: { certificate: '-----BEGIN CERTIFICATE-----' } as ServerIdentity['details']
    };

    it('should add the identity trusted in the form to the store, and select it', () => {
      const settings: Record<string, unknown> = { certificateValidation: 'standard', trustedCertificateId: null };
      const trustIdentity = mock.fn((_identity: ServerIdentity) => ({ id: 'trustedId' }));

      trustFormIdentityInStore(
        { values: settings, entryKey: 'trustedCertificateId', withValidation: true },
        { identity: certificateIdentity },
        trustIdentity
      );
      assert.deepStrictEqual(trustIdentity.mock.calls[0].arguments, [certificateIdentity]);
      assert.deepStrictEqual(settings, { certificateValidation: 'trusted', trustedCertificateId: 'trustedId' });
    });

    it('should select the host key trusted in the form of an SFTP connector', () => {
      const settings: Record<string, unknown> = { host: 'host', trustedHostKeyId: null };
      const hostKey: ServerIdentity = {
        type: 'ssh-host-key',
        fingerprint: 'SHA256:abc',
        details: { keyType: 'ssh-ed25519', publicKey: PUBLIC_KEY }
      };

      trustFormIdentityInStore({ values: settings, entryKey: 'trustedHostKeyId', withValidation: false }, { identity: hostKey }, () => ({
        id: 'hostKeyId'
      }));
      assert.deepStrictEqual(settings, { host: 'host', trustedHostKeyId: 'hostKeyId' });
    });

    it('should keep the entry the settings select without identity trusted in the form', () => {
      const trustIdentity = mock.fn((_identity: ServerIdentity) => ({ id: 'trustedId' }));
      const trustSettings: StoreTrustSettings = {
        values: { certificateValidation: 'trusted', trustedCertificateId: 'selected' },
        entryKey: 'trustedCertificateId',
        withValidation: true
      };

      trustFormIdentityInStore(trustSettings, undefined, trustIdentity);
      trustFormIdentityInStore(trustSettings, { identity: null }, trustIdentity);
      assert.deepStrictEqual(trustSettings.values, { certificateValidation: 'trusted', trustedCertificateId: 'selected' });
      assert.strictEqual(trustIdentity.mock.callCount(), 0);
    });

    it('should trust nothing when the settings selecting the entry are disabled', () => {
      const trustIdentity = mock.fn((_identity: ServerIdentity) => ({ id: 'trustedId' }));

      trustFormIdentityInStore(null, { identity: certificateIdentity }, trustIdentity);
      assert.strictEqual(trustIdentity.mock.callCount(), 0);
    });
  });

  describe('toStoreServerTrust', () => {
    const toEntry = (certificate: string): TrustedStoreEntry => ({
      id: 'trustedId',
      name: 'Server',
      format: 'x509',
      status: 'active',
      certificate,
      publicKey: '',
      createdBy: 'admin',
      createdAt: '2026-01-01T00:00:00.000Z'
    });
    const x509Settings = (certificateValidation: string): StoreTrustSettings => ({
      values: { certificateValidation, trustedCertificateId: 'trustedId' },
      entryKey: 'trustedCertificateId',
      withValidation: true
    });

    it('should tell the certificate of the store a connector trusts is a certification authority', async () => {
      const pem = (await createTestCertificate('CA', { ca: true })).certificate;

      const serverTrust = toStoreServerTrust(x509Settings('trusted'), () => toEntry(pem));

      assert.strictEqual((serverTrust.identity!.details as X509ServerIdentityDetails).certificationAuthority, true);
    });

    it('should show the certificate of the store a connector trusts as the identity it trusts', async () => {
      const pem = (await createTestCertificate('server')).certificate;
      const findEntry = mock.fn((_id: string): TrustedStoreEntry | null => toEntry(pem));

      const serverTrust = toStoreServerTrust(x509Settings('trusted'), findEntry);
      assert.strictEqual(serverTrust.identity!.fingerprint, new crypto.X509Certificate(pem).fingerprint256);
      assert.strictEqual(serverTrust.identity!.certificateId, 'trustedId');
      assert.strictEqual(serverTrust.identity!.certificateName, 'Server');
      assert.strictEqual(serverTrust.identity!.trustedBy, 'admin');
      assert.strictEqual(serverTrust.identity!.trustedAt, '2026-01-01T00:00:00.000Z');
      assert.strictEqual((serverTrust.identity!.details as X509ServerIdentityDetails).certificationAuthority, undefined);
      assert.deepStrictEqual(findEntry.mock.calls[0].arguments, ['trustedId']);
      assert.deepStrictEqual(toStoreServerTrust(null, findEntry), { identity: null });
      assert.deepStrictEqual(toStoreServerTrust(x509Settings('standard'), findEntry), { identity: null });
    });

    it('should show the host key of the store an SFTP connector trusts as the identity it trusts', () => {
      const serverTrust = toStoreServerTrust(
        { values: { trustedHostKeyId: 'hostKeyId' }, entryKey: 'trustedHostKeyId', withValidation: false },
        () => ({
          ...toEntry(''),
          id: 'hostKeyId',
          format: 'ssh',
          publicKey: PUBLIC_KEY
        })
      );

      assert.strictEqual(serverTrust.identity!.type, 'ssh-host-key');
      assert.strictEqual(
        serverTrust.identity!.fingerprint,
        `SHA256:${crypto.createHash('sha256').update(HOST_KEY).digest('base64').replace(/=+$/, '')}`
      );
      assert.deepStrictEqual(serverTrust.identity!.details, { keyType: 'ssh-ed25519', publicKey: PUBLIC_KEY });
    });

    it('should trust no identity when the entry selected was deleted or revoked', async () => {
      const pem = (await createTestCertificate('server')).certificate;

      assert.deepStrictEqual(
        toStoreServerTrust(x509Settings('trusted'), () => null),
        { identity: null }
      );
      assert.deepStrictEqual(
        toStoreServerTrust(x509Settings('trusted'), () => ({ ...toEntry(pem), status: 'revoked' })),
        {
          identity: null
        }
      );
    });
  });

  describe('retrievePresentedServerIdentity', () => {
    it('should give the identity the server presents and how it compares with the trusted one', async () => {
      assert.deepStrictEqual(
        await retrievePresentedServerIdentity({
          retrieveServerIdentity: async () => identity,
          getServerIdentityTrustStatus: () => 'changed'
        }),
        { identity, status: 'changed' }
      );
      assert.strictEqual(
        await retrievePresentedServerIdentity({ retrieveServerIdentity: async () => null, getServerIdentityTrustStatus: () => 'trusted' }),
        null
      );
    });
  });

  describe('with a certificate out of its validity period', () => {
    const expiredIdentity = async (): Promise<ServerIdentity> => {
      const { certificate } = await createTestCertificate('server', {
        notBefore: new Date(Date.now() - 2 * 86_400_000),
        notAfter: new Date(Date.now() - 86_400_000)
      });
      const presented = { ...identity };
      setValidityError(presented, { role: 'server', certificate: new crypto.X509Certificate(certificate) });
      return presented;
    };
    const message = /^The certificate of the server \(CN=server\) expired on .*: renew it on the server$/;

    it('should tell which one to renew, rather than propose to trust the server', async () => {
      const presented = await expiredIdentity();
      const testConnection = mock.fn(async (): Promise<OIBusConnectionTestResult> => ({ items: [] }));
      for (const status of ['unknown', 'changed'] as const) {
        const connector = {
          retrieveServerIdentity: async () => presented,
          getServerIdentityTrustStatus: (): ServerIdentityTrustStatus => status,
          testConnection
        };

        await assert.rejects(testConnectionWithServerIdentity(connector, true), { message });
        await assert.rejects(testConnectionWithServerIdentity(connector, false), { message });
        await assert.rejects(retrievePresentedServerIdentity(connector), { message });
      }
      assert.strictEqual(testConnection.mock.calls.length, 0);
    });

    it('should go on when the server is trusted nevertheless', async () => {
      const presented = await expiredIdentity();
      const connector = {
        retrieveServerIdentity: async () => presented,
        getServerIdentityTrustStatus: (): ServerIdentityTrustStatus => 'trusted',
        testConnection: async (): Promise<OIBusConnectionTestResult> => ({ items: [] })
      };

      assert.deepStrictEqual(await testConnectionWithServerIdentity(connector, true), {
        items: [],
        serverIdentity: { identity: presented, status: 'trusted' }
      });
      assert.deepStrictEqual(await retrievePresentedServerIdentity(connector), { identity: presented, status: 'trusted' });
    });

    it('should tell which one to renew once the connection is refused', async () => {
      const presented = await expiredIdentity();

      const error = toServerNotTrustedError(
        { isServerNotTrusted: () => false, getPendingServerIdentity: () => null },
        presented
      ) as OIBusError;

      assert.match(error.message, message);
      assert.strictEqual(error.forceRetry, true);
    });
  });

  describe('explainExpiredCertificates', () => {
    const certificateService = createMock<CertificateService>({
      list: () => [
        { ...testData.certificates.list[0], id: 'expired', name: 'Expired', expiry: '2020-01-01T00:00:00.000Z' },
        { ...testData.certificates.list[0], id: 'valid', name: 'Valid', expiry: new Date(Date.now() + 400 * 86_400_000).toISOString() }
      ]
    });
    const error = new Error('Connection closed by the broker.');

    it('should add the certificates OIBus presents which have expired to the error, keeping the content of the norths', () => {
      const explained = explainExpiredCertificates(error, ['valid', 'expired', null], certificateService) as OIBusError;

      assert.strictEqual(
        explained.message,
        'Connection closed by the broker. The certificate "Expired" that OIBus presents expired on 2020-01-01T00:00:00.000Z: renew it'
      );
      assert.strictEqual(explained.forceRetry, true);
    });

    it('should keep the error when none has expired, or none is presented', () => {
      assert.strictEqual(explainExpiredCertificates(error, ['valid', 'deleted'], certificateService), error);
      certificateService.list.mock.resetCalls();
      assert.strictEqual(explainExpiredCertificates(error, [null, undefined], certificateService), error);
      assert.strictEqual(certificateService.list.mock.calls.length, 0);
    });
  });

  describe('retrieveServerIdentityToTrust', () => {
    it('should give the identity the server presents when it has the fingerprint to trust', async () => {
      assert.strictEqual(
        await retrieveServerIdentityToTrust({ retrieveServerIdentity: async () => identity }, identity.fingerprint),
        identity
      );
    });

    it('should refuse an identity of another fingerprint', async () => {
      await assert.rejects(
        () => retrieveServerIdentityToTrust({ retrieveServerIdentity: async () => other }, identity.fingerprint),
        new OIBusValidationError('The server presents the certificate EF:01, not the one to trust (AB:CD): test the connection again')
      );
    });

    it('should refuse to trust an identity for a connector which does not check it', async () => {
      await assert.rejects(
        () => retrieveServerIdentityToTrust({ retrieveServerIdentity: async () => null }, identity.fingerprint),
        new OIBusValidationError('The connector does not check the identity of its server with its current settings')
      );
    });
  });

  describe('toServerNotTrustedError', () => {
    const error = new Error('server Certificate verification failed');

    it('should tell how to trust the server when the connection was refused', () => {
      const pending: PresentedServerIdentity = { identity, status: 'unknown' };

      assert.deepStrictEqual(
        toServerNotTrustedError({ isServerNotTrusted: () => true, getPendingServerIdentity: () => pending }, error),
        new Error(
          'The server presents the certificate AB:CD, which is not trusted: test the connection to review its identity and trust it'
        )
      );
    });

    it('should keep any other error', () => {
      assert.strictEqual(toServerNotTrustedError({ isServerNotTrusted: () => false, getPendingServerIdentity: () => null }, error), error);
    });
  });

  it('should give the trust with the user who trusted the identity', () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: `${id} name` });

    assert.deepStrictEqual(toServerTrustDTO({ identity: trusted }, getUserInfo), {
      identity: { ...trusted, trustedBy: { id: 'admin', friendlyName: 'admin name' } }
    });
    assert.deepStrictEqual(toServerTrustDTO({ identity: null }, getUserInfo), {
      identity: null
    });
    assert.deepStrictEqual(toServerTrustStateDTO({ identity: null, pending: { identity, status: 'unknown' } }, getUserInfo), {
      identity: null,
      pending: { identity, status: 'unknown' }
    });
  });
});

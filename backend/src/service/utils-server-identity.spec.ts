import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import { before, describe, it } from 'node:test';

import type { ServerIdentity, X509ServerIdentityDetails } from '../../shared/model/domain/server-identity.model';

import { createTestCertificate, type TestCertificate } from '../tests/utils/certificate-utils';
import { encryptionService } from './encryption.service';
import {
  checkServerNotRevoked,
  describeOutOfValidity,
  describeServerIdentity,
  getServerIdentityTrustStatus,
  NO_SERVER_TRUST,
  sameFingerprint,
  SERVER_REVOKED_ERROR_CODE,
  toCertificateKeyFingerprint,
  toKeyFingerprint,
  toSshHostKeyServerIdentity,
  toTrustedServerIdentity,
  toX509ServerIdentity,
  validateChain
} from './utils-server-identity';

/** A certificate of `commonName` issued by a certificate authority, with a URI holding a comma in its subject alternative names. */
const issueCertificate = async (commonName: string): Promise<Buffer> => {
  const authority = await createTestCertificate('My CA');
  const certificate = await createTestCertificate(commonName, {
    issuer: authority,
    serialNumber: '0a1b',
    notBefore: new Date('2026-01-01T00:00:00.000Z'),
    notAfter: new Date('2027-01-01T00:00:00.000Z'),
    uris: ['urn:server,with:comma'],
    dnsNames: ['server.local']
  });
  return certificate.der;
};

/** An SSH host key in the wire format: the length of its type, its type, then the key. */
const toHostKey = (keyType: string, key: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(keyType.length);
  return Buffer.concat([length, Buffer.from(keyType, 'ascii'), key]);
};

describe('Service utils server identity', () => {
  let selfSignedCertificate: Buffer;
  let issuedCertificate: Buffer;

  before(async () => {
    const { cert } = await encryptionService.generateSelfSignedCertificate({
      commonName: 'OPC UA server',
      countryName: 'FR',
      stateOrProvinceName: '',
      localityName: '',
      organizationName: 'Optimistik',
      keySize: 2048,
      daysBeforeExpiry: 365
    });
    selfSignedCertificate = new crypto.X509Certificate(cert).raw;
    issuedCertificate = await issueCertificate('Issued server');
  });

  describe('toX509ServerIdentity', () => {
    it('should give the identity of a self-signed certificate', () => {
      const identity = toX509ServerIdentity(selfSignedCertificate);
      const x509 = new crypto.X509Certificate(selfSignedCertificate);

      assert.deepStrictEqual(identity, {
        type: 'x509',
        fingerprint: x509.fingerprint256,
        details: {
          subject: x509.subject,
          issuer: x509.issuer,
          serialNumber: x509.serialNumber,
          validFrom: x509.validFromDate.toISOString(),
          validTo: x509.validToDate.toISOString(),
          uris: [`urn:${os.hostname()}:OIBus`],
          dnsNames: [os.hostname(), 'localhost'],
          ipAddresses: ['127.0.0.1', '0:0:0:0:0:0:0:1'],
          selfSigned: true,
          certificate: x509.toString()
        }
      });
    });

    it('should give the identity of a certificate issued by a certificate authority', () => {
      const details = toX509ServerIdentity(issuedCertificate).details as X509ServerIdentityDetails;

      assert.strictEqual(details.subject, 'CN=Issued server');
      assert.strictEqual(details.issuer, 'CN=My CA');
      assert.strictEqual(details.validFrom, '2026-01-01T00:00:00.000Z');
      assert.strictEqual(details.validTo, '2027-01-01T00:00:00.000Z');
      // a name holding a comma is quoted by Node
      assert.deepStrictEqual(details.uris, ['urn:server,with:comma']);
      assert.deepStrictEqual(details.dnsNames, ['server.local']);
      assert.deepStrictEqual(details.ipAddresses, []);
      assert.strictEqual(details.selfSigned, false);
    });

    it('should not consider self-signed a certificate whose signature cannot be checked', () => {
      const x509 = new crypto.X509Certificate(selfSignedCertificate);
      const verify = x509.verify;
      Object.defineProperty(crypto.X509Certificate.prototype, 'verify', {
        configurable: true,
        value: () => {
          throw new Error('unsupported');
        }
      });
      try {
        assert.strictEqual((toX509ServerIdentity(selfSignedCertificate).details as X509ServerIdentityDetails).selfSigned, false);
      } finally {
        Object.defineProperty(crypto.X509Certificate.prototype, 'verify', { configurable: true, value: verify });
      }
    });

    it('should not give the identity of what is not a certificate', () => {
      assert.throws(() => toX509ServerIdentity(Buffer.from('not a certificate')));
    });
  });

  describe('toSshHostKeyServerIdentity', () => {
    it('should give the identity of an SSH host key, with the fingerprint ssh-keygen shows', () => {
      const hostKey = toHostKey('ssh-ed25519', crypto.randomBytes(36));

      assert.deepStrictEqual(toSshHostKeyServerIdentity(hostKey), {
        type: 'ssh-host-key',
        fingerprint: `SHA256:${crypto.createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`,
        details: { keyType: 'ssh-ed25519', publicKey: `ssh-ed25519 ${hostKey.toString('base64')}` }
      });
    });

    it('should give an unknown key type for a malformed host key', () => {
      assert.deepStrictEqual(toSshHostKeyServerIdentity(Buffer.from([0, 0, 0, 50, 1])).details, {
        keyType: 'unknown',
        publicKey: 'unknown AAAAMgE='
      });
      assert.strictEqual((toSshHostKeyServerIdentity(Buffer.from([1])).details as { keyType: string }).keyType, 'unknown');
    });
  });

  describe('getServerIdentityTrustStatus', () => {
    const identity: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:abc', details: { keyType: 'ssh-ed25519' } };

    it('should compare the type and the fingerprint only', () => {
      assert.strictEqual(getServerIdentityTrustStatus(identity, null), 'unknown');
      assert.strictEqual(getServerIdentityTrustStatus(identity, { ...identity, details: { keyType: 'other' } }), 'trusted');
      assert.strictEqual(getServerIdentityTrustStatus(identity, { ...identity, fingerprint: 'SHA256:def' }), 'changed');
      assert.strictEqual(getServerIdentityTrustStatus(identity, { ...identity, type: 'x509' }), 'changed');
    });

    it('should compare the fingerprints of certificates whatever their case and separators', () => {
      const certificate: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD:EF', details: identity.details };

      assert.strictEqual(getServerIdentityTrustStatus(certificate, { ...certificate, fingerprint: 'ab:cd:ef' }), 'trusted');
      assert.strictEqual(getServerIdentityTrustStatus(certificate, { ...certificate, fingerprint: 'abcdef' }), 'trusted');
      assert.strictEqual(getServerIdentityTrustStatus(certificate, { ...certificate, fingerprint: 'AB:CD:00' }), 'changed');
    });
  });

  describe('sameFingerprint', () => {
    it('should compare SSH fingerprints exactly, base64 being case-sensitive', () => {
      assert.strictEqual(sameFingerprint('SHA256:AbC', 'SHA256:AbC'), true);
      assert.strictEqual(sameFingerprint('SHA256:AbC', 'SHA256:abc'), false);
      assert.strictEqual(sameFingerprint('SHA256:abc', 'abc'), false);
    });

    it('should not match a missing fingerprint', () => {
      assert.strictEqual(sameFingerprint(null, 'AB'), false);
      assert.strictEqual(sameFingerprint('AB', undefined), false);
      assert.strictEqual(sameFingerprint('', ''), false);
    });
  });

  describe('toTrustedServerIdentity', () => {
    const entry = { id: 'id', name: 'Server', createdBy: 'admin', createdAt: '2026-01-01T00:00:00.000Z', publicKey: '', certificate: '' };

    it('should give the identity a certificate of the store trusts, with who added it to the store', () => {
      const pem = new crypto.X509Certificate(issuedCertificate).toString();

      assert.deepStrictEqual(toTrustedServerIdentity({ ...entry, format: 'x509', certificate: pem }), {
        ...toX509ServerIdentity(issuedCertificate),
        certificateId: 'id',
        certificateName: 'Server',
        trustedBy: 'admin',
        trustedAt: '2026-01-01T00:00:00.000Z'
      });
    });

    it('should tell a certification authority of the store validates the certificate of the server', async () => {
      const authority = await createTestCertificate('My CA', { ca: true });

      const identity = toTrustedServerIdentity({ ...entry, format: 'x509', certificate: authority.certificate });
      assert.strictEqual((identity.details as X509ServerIdentityDetails).certificationAuthority, true);
      assert.strictEqual(identity.fingerprint, new crypto.X509Certificate(authority.certificate).fingerprint256);
    });

    it('should give the identity a host key of the store trusts', () => {
      const hostKey = toHostKey('ssh-ed25519', crypto.randomBytes(36));

      assert.deepStrictEqual(toTrustedServerIdentity({ ...entry, format: 'ssh', publicKey: `ssh-ed25519 ${hostKey.toString('base64')}` }), {
        ...toSshHostKeyServerIdentity(hostKey),
        certificateId: 'id',
        certificateName: 'Server',
        trustedBy: 'admin',
        trustedAt: '2026-01-01T00:00:00.000Z'
      });
    });
  });

  describe('validateChain', () => {
    const isChainTrusted = (...args: Parameters<typeof validateChain>) => validateChain(...args).trusted;
    const day = 24 * 3600_000;
    let root: TestCertificate;
    let intermediate: TestCertificate;
    let leaf: TestCertificate;
    let other: TestCertificate;

    before(async () => {
      root = await createTestCertificate('Root CA', { ca: true });
      intermediate = await createTestCertificate('Intermediate CA', { ca: true, issuer: root });
      leaf = await createTestCertificate('server', { issuer: intermediate });
      other = await createTestCertificate('server');
    });

    it('should trust the certificate of the server itself', () => {
      assert.strictEqual(isChainTrusted([leaf.der], leaf.certificate), true);
      assert.strictEqual(isChainTrusted([other.der], leaf.certificate), false);
      // whatever its chain
      assert.strictEqual(isChainTrusted([leaf.der, intermediate.der], leaf.certificate), true);
    });

    it('should trust the certificates a certification authority issued, directly or through the chain presented', () => {
      assert.strictEqual(isChainTrusted([leaf.der], intermediate.certificate), true);
      assert.strictEqual(isChainTrusted([leaf.der, intermediate.der], root.certificate), true);
      assert.strictEqual(isChainTrusted([intermediate.der], root.certificate), true);
      // the intermediate authority is missing from the chain
      assert.strictEqual(isChainTrusted([leaf.der], root.certificate), false);
      assert.strictEqual(isChainTrusted([other.der], root.certificate), false);
      assert.strictEqual(isChainTrusted([], root.certificate), false);
    });

    it('should not trust a certificate presented as an authority which is not one', async () => {
      // the certificate of a server is not an authority, even when its key signed another certificate
      const notAuthority = await createTestCertificate('not a CA', { ca: false, issuer: root });
      const issuedByIt = await createTestCertificate('server', { issuer: notAuthority });

      assert.strictEqual(isChainTrusted([issuedByIt.der, notAuthority.der], root.certificate), false);
      assert.strictEqual(isChainTrusted([issuedByIt.der], notAuthority.certificate), false);
    });

    it('should not trust a chain with a certificate out of its validity period', async () => {
      const now = new Date();
      assert.strictEqual(isChainTrusted([leaf.der], intermediate.certificate, new Date(now.getTime() + 2 * 365 * day)), false);
      const expired = await createTestCertificate('expired', {
        issuer: intermediate,
        notBefore: new Date(now.getTime() - 3 * day),
        notAfter: new Date(now.getTime() - day)
      });
      assert.strictEqual(isChainTrusted([expired.der], intermediate.certificate), false);
    });

    it('should tell which certificate is out of its validity period, when it is the only reason not to trust the server', async () => {
      const past = { notBefore: new Date(Date.now() - 3 * day), notAfter: new Date(Date.now() - day) };
      const expiredRoot = await createTestCertificate('Root CA', { ca: true, keys: root.keys, ...past });
      const expiredIntermediate = await createTestCertificate('Intermediate CA', {
        ca: true,
        issuer: root,
        keys: intermediate.keys,
        ...past
      });
      const expiredLeaf = await createTestCertificate('server', { issuer: intermediate, ...past });
      const roleOf = (chain: Array<TestCertificate>, trusted: TestCertificate) => {
        const { trusted: isTrusted, outOfValidity } = validateChain(
          chain.map(({ der }) => der),
          trusted.certificate
        );
        return [isTrusted, outOfValidity?.role ?? null];
      };

      assert.deepStrictEqual(roleOf([leaf, intermediate], root), [true, null]);
      assert.deepStrictEqual(roleOf([leaf, intermediate], expiredRoot), [false, 'trusted']);
      assert.deepStrictEqual(roleOf([leaf, expiredIntermediate], root), [false, 'intermediate']);
      assert.deepStrictEqual(roleOf([expiredLeaf, intermediate], root), [false, 'server']);
      // the trusted one first, as it is the one to renew in OIBus
      assert.deepStrictEqual(roleOf([expiredLeaf, intermediate], expiredRoot), [false, 'trusted']);
      // trusted as is
      assert.deepStrictEqual(roleOf([expiredLeaf], expiredLeaf), [true, 'server']);
      // the server renewed its self-signed certificate with the same key: another certificate to review, nothing to renew
      const selfSigned = await createTestCertificate('server', { ca: true, ...past });
      const renewed = await createTestCertificate('server', { ca: true, keys: selfSigned.keys });
      assert.deepStrictEqual(roleOf([renewed], selfSigned), [false, null]);
      // another server: its validity is not the reason
      assert.deepStrictEqual(roleOf([other], expiredRoot), [false, null]);
      assert.deepStrictEqual(roleOf([expiredLeaf], other), [false, null]);
    });

    it('should describe a certificate out of its validity period, and where to renew it', () => {
      const certificate = new crypto.X509Certificate(leaf.certificate);
      const later = new Date(certificate.validToDate.getTime() + day);
      const expired = `(CN=server) expired on ${certificate.validToDate.toISOString()}`;

      assert.strictEqual(
        describeOutOfValidity({ role: 'trusted', certificate }, later),
        `The trusted certification authority ${expired}: import its renewed certificate in the certificate store and select it`
      );
      assert.strictEqual(
        describeOutOfValidity({ role: 'server', certificate }, later),
        `The certificate of the server ${expired}: renew it on the server`
      );
      assert.strictEqual(
        describeOutOfValidity({ role: 'intermediate', certificate }, new Date(certificate.validFromDate.getTime() - day)),
        `The certification authority presented by the server (CN=server) is not valid before ${certificate.validFromDate.toISOString()}: renew it on the server`
      );
    });
  });

  describe('checkServerNotRevoked', () => {
    const revocationList = { findRevoked: (fingerprint: string) => (fingerprint.startsWith('RE') ? { name: 'Revoked' } : null) };

    it('should refuse a server presenting a certificate or a host key revoked in the store', () => {
      assert.deepStrictEqual(
        checkServerNotRevoked(['RE:01'], revocationList),
        Object.assign(new Error('The server presents the certificate RE:01, revoked in the certificate store ("Revoked")'), {
          code: SERVER_REVOKED_ERROR_CODE
        })
      );
      assert.strictEqual(
        checkServerNotRevoked(['AB:CD', 'RE:02'], revocationList)!.message,
        'The server presents the certificate of the authority RE:02, revoked in the certificate store ("Revoked")'
      );
      assert.strictEqual(
        checkServerNotRevoked(['SHA256:x'], { findRevoked: () => ({ name: 'Key' }) })!.message,
        'The server presents the host key SHA256:x, revoked in the certificate store ("Key")'
      );
    });

    it('should accept a server presenting nothing revoked', () => {
      assert.strictEqual(checkServerNotRevoked(['AB:CD', 'EF:01'], revocationList), null);
      assert.strictEqual(checkServerNotRevoked([], revocationList), null);
    });

    it('should refuse a server presenting a certification authority whose key is revoked in the store', () => {
      const byKey = { ...revocationList, findRevokedKey: (keyFingerprint: string) => (keyFingerprint === 'KE:01' ? { name: 'CA' } : null) };

      assert.strictEqual(
        checkServerNotRevoked(['AB:CD', 'EF:01'], byKey, [null, 'KE:01'])!.message,
        'The server presents the certificate of the authority EF:01, revoked in the certificate store ("CA")'
      );
      assert.strictEqual(checkServerNotRevoked(['AB:CD', 'EF:01'], byKey, ['KE:02', null]), null);
      // a revocation list without keys
      assert.strictEqual(checkServerNotRevoked(['AB:CD'], revocationList, ['KE:01']), null);
    });

    it('should give the fingerprint of a key, as the one of a certificate', async () => {
      const certificate = new crypto.X509Certificate((await createTestCertificate('CA', { ca: true })).certificate);
      const der = certificate.publicKey.export({ type: 'spki', format: 'der' });
      const expected = crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/../g)!.join(':');

      assert.strictEqual(toKeyFingerprint(der), expected);
      assert.strictEqual(toCertificateKeyFingerprint(certificate), expected);
    });
  });

  it('should describe an identity for the logs', () => {
    assert.strictEqual(describeServerIdentity({ type: 'x509', fingerprint: 'AB:CD', details: { keyType: '' } }), 'certificate AB:CD');
    assert.strictEqual(
      describeServerIdentity({ type: 'ssh-host-key', fingerprint: 'SHA256:abc', details: { keyType: '' } }),
      'host key SHA256:abc'
    );
  });

  it('should not trust any identity by default', () => {
    assert.deepStrictEqual(NO_SERVER_TRUST, { identity: null });
    assert.ok(Object.isFrozen(NO_SERVER_TRUST));
  });
});

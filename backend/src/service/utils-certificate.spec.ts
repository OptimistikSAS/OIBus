import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, describe, it } from 'node:test';

import { OIBusValidationError } from '../model/types';
import { createTestCertificate, type TestCertificate } from '../tests/utils/certificate-utils';
import {
  assertKeyMatchesCertificate,
  assertTlsCredentials,
  certificateContentToPem,
  certificatePemToDer,
  certificationAuthorityKeyFingerprint,
  describeCertificate,
  describeCertificateSubject,
  fingerprintOfEntry,
  getFirstExpiry,
  isSelfSignedCertificate,
  keyTypeOf,
  privateKeyContentToPem,
  privateKeyToEncryptedPkcs8Pem,
  readCertificate,
  splitPemChain,
  toRevocationList
} from './utils-certificate';
import { toCertificateKeyFingerprint } from './utils-server-identity';

/** A legacy PKCS#1 key encrypted with DES-CBC (passphrase legacy-pass), which Node.js decrypts only with the legacy OpenSSL provider */
const DES_ENCRYPTED_PEM = `-----BEGIN RSA PRIVATE KEY-----
Proc-Type: 4,ENCRYPTED
DEK-Info: DES-CBC,CF6BC724DCA917DA

pBvgk28/fE54/Tm3vXuwh9Cf9i/dGjqXxJA3DCBntR3iXG1u17V2Kgjnz/DjjTRZ
HDw0P7E6lg4EYeGgzeq91lfVpzQgI+AHEjJOSp5VZoviC9+i3pV7DojhvWvOGhEj
2pwXd1aHcBSfl/33vAu93Q9dEL+HBKA3F1yJPXQJj09+XYC2TKA8EowgCSucjiwL
WlIOjWJ1ujSxpud7vRgBsEU+z5zJWu2UOg9ppnEzu0HnvenRnNU1qAXQrVzxpyK+
oP8shQ7wfsAqwlScGsUepJg9UbH7OBNohHTMfkZCbj8ZruwlusJ2gKrUMQRWvozi
RsgiSJQ533LYIgrMuNOtOEkEf2pK/hEzkD90mMSMcUnL/7ddHfCZTLLEg0JlgtSg
HOehPRg5QzbbSVO7YVEg566Mll7CPyhIhRZ0RTa1j9A=
-----END RSA PRIVATE KEY-----
`;

describe('utils-certificate', () => {
  let certificate: TestCertificate;
  let other: TestCertificate;
  let ecCertificate: TestCertificate;
  let ed25519Certificate: TestCertificate;
  let certPem: string;
  let privateKeyPkcs1Pem: string;
  let privateKey: crypto.KeyObject;

  before(async () => {
    certificate = await createTestCertificate('oibus-test');
    other = await createTestCertificate('oibus-test-2');
    ecCertificate = await createTestCertificate('oibus-ec', { keyType: 'ec' });
    ed25519Certificate = await createTestCertificate('oibus-ed25519', { keyType: 'ed25519' });
    certPem = certificate.certificate;
    privateKeyPkcs1Pem = certificate.privateKey;
    privateKey = crypto.createPrivateKey(privateKeyPkcs1Pem);
  });

  const serialNumberOf = (pem: string) => new crypto.X509Certificate(pem).serialNumber;

  describe('certificateContentToPem', () => {
    it('returns the PEM as-is when the content is already PEM', () => {
      const result = certificateContentToPem(Buffer.from(certPem, 'utf8'));
      assert.strictEqual(result, certPem);
    });

    it('converts a DER certificate to PEM', () => {
      const result = certificateContentToPem(certificate.der);
      assert.ok(result.startsWith('-----BEGIN CERTIFICATE-----'));
      assert.deepStrictEqual(new crypto.X509Certificate(result).raw, certificate.der);
    });

    it('round-trips PEM -> DER -> PEM', () => {
      const der = certificatePemToDer(certPem);
      assert.deepStrictEqual(der, certificate.der);
      assert.strictEqual(serialNumberOf(certificateContentToPem(der)), serialNumberOf(certPem));
    });

    it('throws an OIBusValidationError for garbage content', () => {
      assert.throws(() => certificateContentToPem(Buffer.from([1, 2, 3, 4, 5])), OIBusValidationError);
    });
  });

  describe('splitPemChain', () => {
    it('splits a bundle of two certificates into individual PEMs', () => {
      const result = splitPemChain(`${certPem}\n${other.certificate}`);

      assert.strictEqual(result.length, 2);
      assert.strictEqual(serialNumberOf(result[0]), serialNumberOf(certPem));
      assert.strictEqual(serialNumberOf(result[1]), serialNumberOf(other.certificate));
    });
  });

  describe('readCertificate', () => {
    it('extracts the public key and the real expiry from the certificate', () => {
      const result = readCertificate(certPem);
      assert.strictEqual(result.publicKeyPem, crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }));
      assert.strictEqual(result.expiry, new crypto.X509Certificate(certPem).validToDate.toISOString());
    });

    it('reduces a bundle to its first certificate', () => {
      const result = readCertificate(`${certPem}\n${other.certificate}`);
      assert.strictEqual(splitPemChain(result.pem).length, 1);
      assert.strictEqual(serialNumberOf(result.pem), serialNumberOf(certPem));
    });

    it('throws an OIBusValidationError when the certificate cannot be parsed', () => {
      assert.throws(() => readCertificate('not a certificate'), OIBusValidationError);
    });

    it('reads an EC certificate', () => {
      const result = readCertificate(ecCertificate.certificate);
      assert.strictEqual(serialNumberOf(result.pem), serialNumberOf(ecCertificate.certificate));
      assert.strictEqual(result.publicKeyPem, crypto.createPublicKey(ecCertificate.privateKey).export({ type: 'spki', format: 'pem' }));
    });

    it('throws an OIBusValidationError when the certificate public key is neither RSA nor EC', () => {
      assert.throws(
        () => readCertificate(ed25519Certificate.certificate),
        new OIBusValidationError('Only RSA and EC certificates are supported')
      );
    });
  });

  describe('describeCertificateSubject', () => {
    it('describes the subject, the issuer, the alternative names and the chain of a certificate', async () => {
      const authority = await createTestCertificate('Test CA', { ca: true });
      const leaf = await createTestCertificate('opcua.example.com', {
        issuer: authority,
        dnsNames: ['opcua.example.com', 'opcua'],
        uris: ['urn:example:opcua']
      });

      assert.deepStrictEqual(describeCertificateSubject(leaf.certificate, `${authority.certificate}\nnot a certificate`), {
        subject: 'CN=opcua.example.com',
        issuer: 'CN=Test CA',
        subjectAltNames: ['URI:urn:example:opcua', 'DNS:opcua.example.com', 'DNS:opcua'],
        chain: [
          {
            subject: 'CN=Test CA',
            issuer: 'CN=Test CA',
            expiry: new Date(new crypto.X509Certificate(authority.certificate).validToDate).toISOString(),
            fingerprint: new crypto.X509Certificate(authority.certificate).fingerprint256
          }
        ]
      });
    });

    it('describes a certificate without alternative names nor chain', () => {
      assert.deepStrictEqual(describeCertificateSubject(certPem, null), {
        subject: 'CN=oibus-test',
        issuer: 'CN=oibus-test',
        subjectAltNames: [],
        chain: []
      });
    });

    it('describes nothing of a certificate it cannot read', () => {
      assert.deepStrictEqual(describeCertificateSubject('', 'chain'), { subject: null, issuer: null, subjectAltNames: [], chain: [] });
    });
  });

  describe('isSelfSignedCertificate', () => {
    it('tells a self-signed certificate', () => {
      assert.strictEqual(isSelfSignedCertificate(certPem), true);
      assert.strictEqual(isSelfSignedCertificate(ecCertificate.certificate), true);
    });

    it('tells a certificate issued by a certification authority, followed by its chain or not', async () => {
      const authority = await createTestCertificate('Test CA', { ca: true });
      const leaf = await createTestCertificate('oibus.example.com', { issuer: authority });

      assert.strictEqual(isSelfSignedCertificate(leaf.certificate), false);
      assert.strictEqual(isSelfSignedCertificate(`${leaf.certificate}\n${authority.certificate}`), false);
    });

    it('tells a certificate it cannot read is not self-signed', () => {
      assert.strictEqual(isSelfSignedCertificate(''), false);
    });
  });

  describe('getFirstExpiry', () => {
    it('tells when the first certificate of a chain expires', async () => {
      const day = 24 * 3600_000;
      const authority = await createTestCertificate('Test CA', { ca: true, notAfter: new Date(Date.now() + 10 * day) });
      const leaf = await createTestCertificate('oibus.example.com', { issuer: authority, notAfter: new Date(Date.now() + 20 * day) });
      const expiryOf = (pem: string) => new crypto.X509Certificate(pem).validToDate.getTime();

      assert.strictEqual(getFirstExpiry(leaf.certificate)!.toMillis(), expiryOf(leaf.certificate));
      assert.strictEqual(getFirstExpiry(`${leaf.certificate}\n${authority.certificate}`)!.toMillis(), expiryOf(authority.certificate));
      assert.strictEqual(getFirstExpiry(''), null);
    });
  });

  describe('describeCertificate', () => {
    it('describes an RSA certificate', () => {
      assert.deepStrictEqual(describeCertificate(certPem), {
        certificationAuthority: false,
        fingerprint: new crypto.X509Certificate(certPem).fingerprint256,
        keyType: 'rsa',
        keySize: 2048,
        keyCurve: null
      });
    });

    it('describes an EC certificate by the NIST name of its curve, and a certification authority', async () => {
      const authority = await createTestCertificate('EC CA', { keyType: 'ec', ca: true });

      assert.deepStrictEqual(describeCertificate(authority.certificate), {
        certificationAuthority: true,
        fingerprint: new crypto.X509Certificate(authority.certificate).fingerprint256,
        keyType: 'ec',
        keySize: 256,
        keyCurve: 'P-256'
      });
    });

    it('describes a certificate of another key type, without size nor curve', () => {
      assert.deepStrictEqual(describeCertificate(ed25519Certificate.certificate), {
        certificationAuthority: false,
        fingerprint: new crypto.X509Certificate(ed25519Certificate.certificate).fingerprint256,
        keyType: 'ed25519',
        keySize: null,
        keyCurve: null
      });
    });

    it('describes nothing of a certificate it cannot read', () => {
      assert.deepStrictEqual(describeCertificate(''), {
        certificationAuthority: false,
        fingerprint: '',
        keyType: null,
        keySize: null,
        keyCurve: null
      });
    });
  });

  describe('keyTypeOf', () => {
    it('gives the type of the key of a certificate', () => {
      assert.strictEqual(keyTypeOf(certPem), 'rsa');
      assert.strictEqual(keyTypeOf(ecCertificate.certificate), 'ec');
      assert.strictEqual(keyTypeOf('not a certificate'), undefined);
    });
  });

  describe('privateKeyContentToPem', () => {
    it('normalizes a PKCS#1 private key', () => {
      assert.strictEqual(privateKeyContentToPem(Buffer.from(privateKeyPkcs1Pem, 'utf8'), null), privateKeyPkcs1Pem);
    });

    it('normalizes a PKCS#8 private key', () => {
      const pkcs8Pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

      assert.strictEqual(privateKeyContentToPem(Buffer.from(pkcs8Pem), null), privateKeyPkcs1Pem);
    });

    describe('encrypted PKCS#8 private key', () => {
      let encryptedPem: string;

      before(() => {
        encryptedPem = privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'right-pass' });
      });

      it('decrypts it with the correct passphrase', () => {
        assert.strictEqual(privateKeyContentToPem(Buffer.from(encryptedPem), 'right-pass'), privateKeyPkcs1Pem);
      });

      it('throws an OIBusValidationError with the wrong passphrase', () => {
        assert.throws(
          () => privateKeyContentToPem(Buffer.from(encryptedPem), 'wrong-pass'),
          new OIBusValidationError('Unable to decrypt the private key: wrong passphrase or corrupted key')
        );
      });

      it('throws an OIBusValidationError with no passphrase provided', () => {
        assert.throws(
          () => privateKeyContentToPem(Buffer.from(encryptedPem), null),
          new OIBusValidationError('The private key is encrypted: a passphrase is required')
        );
      });
    });

    it('decrypts a legacy PKCS#1 key with DEK-Info using the correct passphrase', () => {
      const legacyPem = privateKey.export({ type: 'pkcs1', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'legacy-pass' });
      assert.match(legacyPem.toString(), /DEK-Info/);

      assert.strictEqual(privateKeyContentToPem(Buffer.from(legacyPem), 'legacy-pass'), privateKeyPkcs1Pem);
    });

    it('throws an OIBusValidationError telling to encrypt again a key encrypted with a legacy algorithm', () => {
      assert.throws(
        () => privateKeyContentToPem(Buffer.from(DES_ENCRYPTED_PEM), 'legacy-pass'),
        new OIBusValidationError(
          'The private key is encrypted with a legacy algorithm (such as DES or RC2): encrypt it again with AES, for instance with ' +
            '"openssl pkcs8 -topk8 -v2 aes-256-cbc"'
        )
      );
    });

    it('converts a DER-encoded PKCS#1 private key to PEM', () => {
      const der = privateKey.export({ type: 'pkcs1', format: 'der' });

      assert.strictEqual(privateKeyContentToPem(der, null), privateKeyPkcs1Pem);
    });

    it('converts a DER-encoded PKCS#8 private key to PEM', () => {
      const der = privateKey.export({ type: 'pkcs8', format: 'der' });

      assert.strictEqual(privateKeyContentToPem(der, null), privateKeyPkcs1Pem);
    });

    describe('EC private key', () => {
      let ecPrivateKey: crypto.KeyObject;

      before(() => {
        ecPrivateKey = crypto.createPrivateKey(ecCertificate.privateKey);
      });

      it('normalizes it to PKCS#8, which holds EC keys, from PKCS#8 or SEC1 PEM', () => {
        const sec1Pem = ecPrivateKey.export({ type: 'sec1', format: 'pem' });
        assert.match(sec1Pem.toString(), /BEGIN EC PRIVATE KEY/);

        assert.strictEqual(privateKeyContentToPem(Buffer.from(ecCertificate.privateKey), null), ecCertificate.privateKey);
        assert.strictEqual(privateKeyContentToPem(Buffer.from(sec1Pem), null), ecCertificate.privateKey);
      });

      it('converts it from SEC1 DER', () => {
        assert.strictEqual(privateKeyContentToPem(ecPrivateKey.export({ type: 'sec1', format: 'der' }), null), ecCertificate.privateKey);
      });

      it('decrypts it from an encrypted PKCS#8 PEM', () => {
        const encryptedPem = ecPrivateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'ec-pass' });

        assert.strictEqual(privateKeyContentToPem(Buffer.from(encryptedPem), 'ec-pass'), ecCertificate.privateKey);
      });
    });

    it('throws an OIBusValidationError for a private key which is neither RSA nor EC', () => {
      assert.throws(
        () => privateKeyContentToPem(Buffer.from(ed25519Certificate.privateKey), null),
        new OIBusValidationError('Only RSA and EC private keys are supported')
      );
    });

    it('throws an OIBusValidationError for an unencrypted PEM block that is not a valid private key', () => {
      const bogusPem = '-----BEGIN RSA PRIVATE KEY-----\nbm90IGEga2V5\n-----END RSA PRIVATE KEY-----';
      assert.throws(() => privateKeyContentToPem(Buffer.from(bogusPem, 'utf8'), null), OIBusValidationError);
    });

    it('throws an OIBusValidationError for garbage DER content that is not a valid private key', () => {
      assert.throws(
        () => privateKeyContentToPem(Buffer.from([1, 2, 3, 4, 5]), null),
        new OIBusValidationError('Unable to parse the private key: neither a PKCS#8, a PKCS#1 nor a SEC1 DER private key')
      );
    });
  });

  describe('assertKeyMatchesCertificate', () => {
    it('does not throw when the private key matches the certificate public key', () => {
      assert.doesNotThrow(() => assertKeyMatchesCertificate(certPem, privateKeyPkcs1Pem));
    });

    it('throws an OIBusValidationError when the private key does not match the certificate public key', () => {
      assert.throws(
        () => assertKeyMatchesCertificate(certPem, other.privateKey),
        new OIBusValidationError('The private key does not match the certificate public key')
      );
    });

    it('does not throw for an EC certificate and its private key', () => {
      assert.doesNotThrow(() => assertKeyMatchesCertificate(ecCertificate.certificate, ecCertificate.privateKey));
    });

    it('throws an OIBusValidationError when the certificate is neither RSA nor EC', () => {
      assert.throws(
        () => assertKeyMatchesCertificate(ed25519Certificate.certificate, ed25519Certificate.privateKey),
        new OIBusValidationError('Only RSA and EC certificates are supported')
      );
    });
  });

  describe('assertTlsCredentials', () => {
    it('does not throw when the private key matches the certificate, followed by its CA chain', () => {
      assert.doesNotThrow(() => assertTlsCredentials(`${certPem}\n${other.certificate}`, privateKeyPkcs1Pem));
    });

    it('accepts a non RSA key pair', () => {
      assert.doesNotThrow(() => assertTlsCredentials(ecCertificate.certificate, ecCertificate.privateKey));
    });

    it('throws an OIBusValidationError when the private key does not match the certificate', () => {
      assert.throws(
        () => assertTlsCredentials(certPem, other.privateKey),
        new OIBusValidationError('The private key does not match the certificate public key')
      );
    });

    it('throws an OIBusValidationError when the certificate or the private key cannot be parsed', () => {
      assert.throws(
        () => assertTlsCredentials('not a certificate', privateKeyPkcs1Pem),
        (error: Error) => error instanceof OIBusValidationError && error.message.startsWith('Unable to parse the certificate')
      );
      assert.throws(
        () => assertTlsCredentials(certPem, 'not a key'),
        (error: Error) => error instanceof OIBusValidationError && error.message.startsWith('Unable to parse the private key')
      );
    });
  });

  describe('privateKeyToEncryptedPkcs8Pem', () => {
    let encrypted: string;

    before(() => {
      encrypted = privateKeyToEncryptedPkcs8Pem(privateKeyPkcs1Pem, 'the-passphrase');
    });

    it('produces an encrypted PKCS#8 PEM, loadable by node crypto with the right passphrase', () => {
      assert.ok(encrypted.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----\n'));
      assert.ok(encrypted.endsWith('\n-----END ENCRYPTED PRIVATE KEY-----\n'));
      const key = crypto.createPrivateKey({ key: encrypted, format: 'pem', passphrase: 'the-passphrase' });
      assert.strictEqual(key.export({ type: 'pkcs1', format: 'pem' }), privateKeyPkcs1Pem);
      assert.strictEqual(privateKeyContentToPem(Buffer.from(encrypted), 'the-passphrase'), privateKeyPkcs1Pem);
    });

    it('fails to load with node crypto when the passphrase is wrong', () => {
      assert.throws(() => crypto.createPrivateKey({ key: encrypted, format: 'pem', passphrase: 'wrong-passphrase' }));
    });

    it('derives the key with PBKDF2-HMAC-SHA256 and 100 000 iterations, and encrypts it with AES-256-CBC', () => {
      const der = Buffer.from(encrypted.replace(/-----[A-Z ]+-----|\n/g, ''), 'base64');
      const contains = (hex: string) => der.includes(Buffer.from(hex, 'hex'));
      assert.ok(contains('06092a864886f70d01050d'), 'PBES2');
      assert.ok(contains('06092a864886f70d01050c'), 'PBKDF2');
      assert.ok(contains('0203' + '0186a0'), '100 000 iterations');
      assert.ok(contains('06082a864886f70d0209'), 'HMAC-SHA256');
      assert.ok(contains('060960864801650304012a'), 'AES-256-CBC');
    });

    it('encodes the length of the encrypted key, longer than 127 bytes, in the long form', () => {
      const der = Buffer.from(encrypted.replace(/-----[A-Z ]+-----|\n/g, ''), 'base64');
      // SEQUENCE whose length takes two bytes
      assert.strictEqual(der[0], 0x30);
      assert.strictEqual(der[1], 0x82);
      assert.strictEqual(der.readUInt16BE(2), der.length - 4);
    });
  });

  describe('revocation list', () => {
    const hostKey = Buffer.concat([
      Buffer.from([0, 0, 0, 11]),
      Buffer.from('ssh-ed25519'),
      Buffer.from([0, 0, 0, 32]),
      Buffer.alloc(32, 7)
    ]);
    const publicKey = `ssh-ed25519 ${hostKey.toString('base64')}`;
    const hostKeyFingerprint = `SHA256:${crypto.createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`;

    it('should give the fingerprint of an entry of the store, in the format of its kind', async () => {
      const certificate = (await createTestCertificate('server')).certificate;

      assert.strictEqual(
        fingerprintOfEntry({ format: 'x509', certificate, publicKey: '' }),
        new crypto.X509Certificate(certificate).fingerprint256
      );
      assert.strictEqual(fingerprintOfEntry({ format: 'ssh', certificate: '', publicKey }), hostKeyFingerprint);
    });

    it('should find the entries revoked by their fingerprint', async () => {
      const certificate = (await createTestCertificate('server')).certificate;
      const revocationList = toRevocationList([
        { name: 'Certificate', format: 'x509', certificate, publicKey: '' },
        { name: 'Host key', format: 'ssh', certificate: '', publicKey },
        // a certificate imported from a configuration file without its content
        { name: 'Empty', format: 'x509', certificate: '', publicKey: '' }
      ]);

      assert.deepStrictEqual(revocationList.findRevoked(new crypto.X509Certificate(certificate).fingerprint256), {
        name: 'Certificate',
        fingerprint: new crypto.X509Certificate(certificate).fingerprint256
      });
      assert.strictEqual(revocationList.findRevoked(hostKeyFingerprint)?.name, 'Host key');
      assert.strictEqual(revocationList.findRevoked(''), null);
      assert.strictEqual(revocationList.findRevoked('AB:CD'), null);
    });

    it('should find the certification authorities revoked by their key, the other certificates by their fingerprint only', async () => {
      const authority = await createTestCertificate('CA', { ca: true });
      const server = (await createTestCertificate('server', { issuer: authority, ca: false })).certificate;
      const authorityX509 = new crypto.X509Certificate(authority.certificate);
      const revocationList = toRevocationList([
        { name: 'CA', format: 'x509', certificate: authority.certificate, publicKey: '' },
        { name: 'Server', format: 'x509', certificate: server, publicKey: '' },
        { name: 'Host key', format: 'ssh', certificate: '', publicKey }
      ]);

      assert.deepStrictEqual(revocationList.findRevokedKey!(toCertificateKeyFingerprint(authorityX509)), {
        name: 'CA',
        fingerprint: authorityX509.fingerprint256
      });
      assert.strictEqual(revocationList.findRevokedKey!(toCertificateKeyFingerprint(new crypto.X509Certificate(server))), null);
      assert.strictEqual(certificationAuthorityKeyFingerprint(authority.certificate), toCertificateKeyFingerprint(authorityX509));
      assert.strictEqual(certificationAuthorityKeyFingerprint(server), null);
      assert.strictEqual(certificationAuthorityKeyFingerprint('not a certificate'), null);
    });
  });
});

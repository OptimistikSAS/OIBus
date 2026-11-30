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
  privateKeyContentToPem,
  privateKeyToEncryptedPkcs8Pem,
  readCertificate,
  splitPemChain
} from './utils-certificate';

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
  let certPem: string;
  let privateKeyPkcs1Pem: string;
  let privateKey: crypto.KeyObject;

  before(async () => {
    certificate = await createTestCertificate('oibus-test');
    other = await createTestCertificate('oibus-test-2');
    ecCertificate = await createTestCertificate('oibus-ec', { keyType: 'ec' });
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

    it('throws an OIBusValidationError when the certificate public key is not RSA', () => {
      assert.throws(() => readCertificate(ecCertificate.certificate), new OIBusValidationError('Only RSA certificates are supported'));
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

    it('throws an OIBusValidationError for a private key which is not RSA', () => {
      assert.throws(
        () => privateKeyContentToPem(Buffer.from(ecCertificate.privateKey), null),
        new OIBusValidationError('Only RSA private keys are supported')
      );
    });

    it('throws an OIBusValidationError for an unencrypted PEM block that is not a valid private key', () => {
      const bogusPem = '-----BEGIN RSA PRIVATE KEY-----\nbm90IGEga2V5\n-----END RSA PRIVATE KEY-----';
      assert.throws(() => privateKeyContentToPem(Buffer.from(bogusPem, 'utf8'), null), OIBusValidationError);
    });

    it('throws an OIBusValidationError for garbage DER content that is not a valid private key', () => {
      assert.throws(
        () => privateKeyContentToPem(Buffer.from([1, 2, 3, 4, 5]), null),
        new OIBusValidationError('Unable to parse the private key: neither a PKCS#8 nor a PKCS#1 DER private key')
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

    it('throws an OIBusValidationError when the certificate is not RSA', () => {
      assert.throws(
        () => assertKeyMatchesCertificate(ecCertificate.certificate, ecCertificate.privateKey),
        new OIBusValidationError('Only RSA certificates are supported')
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
});

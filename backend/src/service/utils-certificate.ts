import type { KeyObject } from 'node:crypto';
import { createCipheriv, createPrivateKey, pbkdf2Sync, randomBytes, X509Certificate } from 'node:crypto';

import { DateTime } from 'luxon';

import type { Instant } from '../../shared/model/common/types';
import type {
  CertificateChainEntry,
  CertificateKeyType,
  CertificatePurpose,
  CertificateValidity
} from '../../shared/model/domain/certificate.model';
import {
  CERTIFICATE_EXPIRING_DAYS,
  CERTIFICATE_KEY_TYPES,
  KEY_PAIR_CERTIFICATE_PURPOSES
} from '../../shared/model/domain/certificate.model';

import { OIBusValidationError } from '../model/types';
import type { RevocationList } from './utils-server-identity';
import { isSelfSigned, sameFingerprint, toCertificateKeyFingerprint, toSshHostKeyServerIdentity } from './utils-server-identity';

const PEM_CERT_HEADER = '-----BEGIN CERTIFICATE-----';

/**
 * Accepts a PEM or DER certificate file content and normalizes it to PEM.
 */
export const certificateContentToPem = (content: Buffer): string => {
  const text = content.toString('utf8');
  if (text.includes(PEM_CERT_HEADER)) {
    return text;
  }
  try {
    return new X509Certificate(content).toString();
  } catch (error) {
    throw new OIBusValidationError(`Unable to parse the certificate: ${(error as Error).message}`);
  }
};

/**
 * Splits a PEM bundle into individual certificate PEMs (leaf first).
 */
export const splitPemChain = (pem: string): Array<string> =>
  pem
    .split(PEM_CERT_HEADER)
    .filter(part => part.trim() !== '')
    .map(part => `${PEM_CERT_HEADER}${part}`.trim());

export const certificatePemToDer = (pem: string): Buffer => new X509Certificate(pem).raw;

export interface ParsedCertificate {
  pem: string;
  publicKeyPem: string;
  expiry: Instant;
}

/** Whether a key type is one of the certificates OIBus presents (RSA, EC) */
const isPresentedKeyType = (keyType: string | undefined): keyType is CertificateKeyType =>
  (CERTIFICATE_KEY_TYPES as ReadonlyArray<string | undefined>).includes(keyType);

/**
 * Parses a PEM certificate OIBus presents, asserts its key is RSA or EC, and extracts its public key and real notAfter.
 */
export const readCertificate = (pem: string): ParsedCertificate => {
  const certificate = parseCertificate(pem);
  if (!isPresentedKeyType(certificate.publicKey.asymmetricKeyType)) {
    throw new OIBusValidationError('Only RSA and EC certificates are supported');
  }
  return toParsedCertificate(certificate);
};

/**
 * Parses a certificate OIBus trusts (the first one of the PEM): of any key algorithm, as the certificates of servers are
 * (RSA, EC...), unlike the certificates OIBus presents.
 */
export const readTrustedCertificate = (pem: string): ParsedCertificate => toParsedCertificate(parseCertificate(pem));

/** The first certificate of a PEM (a bundle included) */
const parseCertificate = (pem: string): X509Certificate => {
  try {
    return new X509Certificate(pem);
  } catch (error) {
    throw new OIBusValidationError(`Unable to parse the certificate: ${(error as Error).message}`);
  }
};

const toParsedCertificate = (certificate: X509Certificate): ParsedCertificate => ({
  // re-serialize so that a bundle is reduced to its first certificate
  pem: certificate.toString(),
  publicKeyPem: certificate.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  expiry: DateTime.fromJSDate(certificate.validToDate).toUTC().toISO()!
});

/** The NIST names of the curves OpenSSL names otherwise, with their size */
const NIST_CURVES: Record<string, { name: string; size: number }> = {
  prime256v1: { name: 'P-256', size: 256 },
  secp384r1: { name: 'P-384', size: 384 },
  secp521r1: { name: 'P-521', size: 521 }
};

export interface CertificateDescription {
  certificationAuthority: boolean;
  fingerprint: string;
  keyType: string | null;
  keySize: number | null;
  keyCurve: string | null;
}

/**
 * What the DTO of a certificate of the store tells about it: whether it is a certification authority, its SHA-256
 * fingerprint, and its key (type, size, curve)
 */
export const describeCertificate = (pem: string): CertificateDescription => {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    // a certificate imported from a configuration file without its content
    return { certificationAuthority: false, fingerprint: '', keyType: null, keySize: null, keyCurve: null };
  }
  const { asymmetricKeyType, asymmetricKeyDetails } = certificate.publicKey;
  const namedCurve = asymmetricKeyDetails?.namedCurve;
  const curve = namedCurve ? (NIST_CURVES[namedCurve] ?? { name: namedCurve, size: null }) : null;
  return {
    certificationAuthority: certificate.ca,
    fingerprint: certificate.fingerprint256,
    keyType: asymmetricKeyType ?? null,
    keySize: curve ? curve.size : (asymmetricKeyDetails?.modulusLength ?? null),
    keyCurve: curve?.name ?? null
  };
};

/**
 * Whether the first certificate of a PEM (a certificate followed by its chain included) is self-signed: no certification
 * authority vouches for it, so a client can only trust it as is. `false` when it can't be parsed.
 */
export const isSelfSignedCertificate = (pem: string): boolean => {
  try {
    return isSelfSigned(new X509Certificate(pem));
  } catch {
    return false;
  }
};

export interface CertificateSubjectDescription {
  subject: string | null;
  issuer: string | null;
  subjectAltNames: Array<string>;
  chain: Array<CertificateChainEntry>;
}

/** A distinguished name as Node.js gives it (one attribute per line, least specific first), most specific first on one line */
const toDistinguishedName = (name: string): string =>
  name
    .split('\n')
    .filter(attribute => attribute)
    .reverse()
    .join(', ');

/**
 * What the DTO of a certificate of the store tells about whom it identifies: its subject, its issuer, its subject alternative
 * names, and the certificates of its chain. Kept apart from `describeCertificate`, whose fields are also exported with the
 * configuration.
 */
export const describeCertificateSubject = (pem: string, chainPem: string | null): CertificateSubjectDescription => {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    return { subject: null, issuer: null, subjectAltNames: [], chain: [] };
  }
  return {
    subject: toDistinguishedName(certificate.subject),
    issuer: toDistinguishedName(certificate.issuer),
    // `DNS:a.example.com, IP Address:10.0.0.1`: a value holding a comma is quoted, so only a comma followed by a type splits
    subjectAltNames: certificate.subjectAltName ? certificate.subjectAltName.split(/, (?=[A-Za-z ]+:)/) : [],
    chain: chainPem
      ? splitPemChain(chainPem).flatMap(part => {
          try {
            const chainCertificate = new X509Certificate(part);
            return [
              {
                subject: toDistinguishedName(chainCertificate.subject),
                issuer: toDistinguishedName(chainCertificate.issuer),
                expiry: DateTime.fromJSDate(chainCertificate.validToDate).toUTC().toISO()!,
                fingerprint: chainCertificate.fingerprint256
              }
            ];
          } catch {
            return [];
          }
        })
      : []
  };
};

/** The OIDs of the extended key usages of a certificate presented by a server, and by a client */
const SERVER_AUTH_OID = '1.3.6.1.5.5.7.3.1';
const CLIENT_AUTH_OID = '1.3.6.1.5.5.7.3.2';

/**
 * The purposes of a certificate presented with its private key, from its extended key usages: both without any (a
 * certificate without the extension may be presented as a server and as a client), or when it has neither of them
 */
export const purposesFromExtendedKeyUsages = (pem: string): Array<CertificatePurpose> => {
  let extendedKeyUsages: Array<string> | undefined;
  try {
    extendedKeyUsages = new X509Certificate(pem).keyUsage;
  } catch {
    extendedKeyUsages = undefined;
  }
  const purposes: Array<CertificatePurpose> = [];
  if (extendedKeyUsages?.includes(SERVER_AUTH_OID)) {
    purposes.push('server-authentication');
  }
  if (extendedKeyUsages?.includes(CLIENT_AUTH_OID)) {
    purposes.push('client-authentication');
  }
  return purposes.length > 0 ? purposes : [...KEY_PAIR_CERTIFICATE_PURPOSES];
};

/** When the first of the certificates of a PEM (a certificate followed by its chain) to expire does, `null` without any */
export const getFirstExpiry = (pem: string): DateTime | null => {
  const certificates = pem.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
  return DateTime.min(...certificates.map(certificate => DateTime.fromJSDate(new X509Certificate(certificate).validToDate))) ?? null;
};

/**
 * The validity of a certificate of the store at this time, from its expiry (`null` for a host key, which does not expire)
 */
export const getCertificateValidity = (expiry: Instant | null, now: DateTime = DateTime.now()): CertificateValidity => {
  if (!expiry) {
    return 'no-expiry';
  }
  const expiryDate = DateTime.fromISO(expiry);
  if (!expiryDate.isValid) {
    return 'no-expiry';
  }
  if (expiryDate <= now) {
    return 'expired';
  }
  return expiryDate <= now.plus({ days: CERTIFICATE_EXPIRING_DAYS }) ? 'expiring' : 'valid';
};

/** The host key of an SSH server, read from the OpenSSH format */
export interface ParsedSshPublicKey {
  /** The key in the OpenSSH format, without comment: `<algorithm> <base64 key>` */
  publicKey: string;
  /** The algorithm of the key (`ssh-ed25519`, `ecdsa-sha2-nistp256`, `ssh-rsa`...) */
  keyType: string;
  /** Its SHA-256 fingerprint, as `ssh-keygen -l` shows it */
  fingerprint: string;
}

/** The algorithms of the SSH keys: `ssh-ed25519`, `ssh-rsa`, `ecdsa-sha2-nistp256`, `sk-ssh-ed25519@openssh.com`... */
const SSH_KEY_ALGORITHM = /^(ssh-|ecdsa-|sk-)[A-Za-z0-9@.+_-]+$/;

/**
 * Reads the host key of an SSH server, in the OpenSSH format (`<algorithm> <base64 key> [comment]`, as in a `.pub` file) or
 * as a line of a `known_hosts` file (`<hosts> <algorithm> <base64 key> [comment]`). The algorithm must be the one the key
 * itself names.
 */
export const parseSshPublicKey = (text: string): ParsedSshPublicKey => {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  if (lines.length !== 1) {
    throw new OIBusValidationError(lines.length === 0 ? 'No SSH host key given' : 'Give a single SSH host key, on one line');
  }
  const tokens = lines[0].split(/\s+/);
  if (tokens[0] === '@cert-authority' || tokens[0] === '@revoked') {
    throw new OIBusValidationError(`A ${tokens[0]} line of a known_hosts file is not a host key to trust`);
  }
  const algorithmIndex = tokens.findIndex(token => SSH_KEY_ALGORITHM.test(token));
  if (algorithmIndex < 0 || algorithmIndex > 1 || algorithmIndex + 1 >= tokens.length) {
    throw new OIBusValidationError('The SSH host key must be in the OpenSSH format: "<algorithm> <base64 key>"');
  }
  const keyType = tokens[algorithmIndex];
  const base64 = tokens[algorithmIndex + 1];
  const blob = Buffer.from(base64, 'base64');
  if (blob.length === 0 || blob.toString('base64').replace(/=+$/, '') !== base64.replace(/=+$/, '')) {
    throw new OIBusValidationError('The SSH host key is not valid base64');
  }
  const identity = toSshHostKeyServerIdentity(blob);
  const blobKeyType = (identity.details as { keyType: string }).keyType;
  if (blobKeyType !== keyType) {
    throw new OIBusValidationError(`The SSH host key is a ${blobKeyType} key, not a ${keyType} key`);
  }
  return { publicKey: `${keyType} ${blob.toString('base64')}`, keyType, fingerprint: identity.fingerprint };
};

/** What the DTO of the host key of an SSH server tells about it (see `describeCertificate`) */
export const describeSshPublicKey = (publicKey: string): CertificateDescription => {
  try {
    const { keyType, fingerprint } = parseSshPublicKey(publicKey);
    return { certificationAuthority: false, fingerprint, keyType, keySize: null, keyCurve: null };
  } catch {
    return { certificationAuthority: false, fingerprint: '', keyType: null, keySize: null, keyCurve: null };
  }
};

/** The fingerprint of an entry of the store, in the format of its kind: the host key of an SSH server, or a certificate */
export const fingerprintOfEntry = (entry: { format: 'x509' | 'ssh'; certificate: string; publicKey: string }): string =>
  entry.format === 'ssh' ? describeSshPublicKey(entry.publicKey).fingerprint : describeCertificate(entry.certificate).fingerprint;

/** The fingerprint of the key of a certification authority (PEM), `null` for another certificate or one which cannot be read */
export const certificationAuthorityKeyFingerprint = (pem: string): string | null => {
  try {
    const certificate = new X509Certificate(pem);
    return certificate.ca ? toCertificateKeyFingerprint(certificate) : null;
  } catch {
    return null;
  }
};

/**
 * The entries of the store revoked, refused whatever the trust (see `checkServerNotRevoked`): by their fingerprint, and a
 * certification authority by its key too
 */
export const toRevocationList = (
  revoked: Array<{ name: string; format: 'x509' | 'ssh'; certificate: string; publicKey: string }>
): RevocationList => {
  const entries = revoked.map(entry => ({
    name: entry.name,
    fingerprint: fingerprintOfEntry(entry),
    keyFingerprint: entry.format === 'x509' ? certificationAuthorityKeyFingerprint(entry.certificate) : null
  }));
  const toFound = (entry: (typeof entries)[number] | undefined) => (entry ? { name: entry.name, fingerprint: entry.fingerprint } : null);
  return {
    findRevoked: fingerprint => toFound(entries.find(entry => entry.fingerprint && sameFingerprint(entry.fingerprint, fingerprint))),
    findRevokedKey: keyFingerprint => toFound(entries.find(entry => entry.keyFingerprint === keyFingerprint))
  };
};

/** The type of the key of a certificate (RSA, EC...), as Node.js names it: undefined when it cannot be read */
export const keyTypeOf = (pem: string): string | undefined => {
  try {
    return new X509Certificate(pem).publicKey.asymmetricKeyType;
  } catch {
    return undefined;
  }
};

/**
 * PEM (PKCS#1 / PKCS#8 / SEC1 / encrypted) or DER (PKCS#8 / PKCS#1 / SEC1) RSA or EC key content -> canonical PEM (the
 * at-rest format): PKCS#1 for an RSA key, PKCS#8 for an EC key.
 */
export const privateKeyContentToPem = (content: Buffer, passphrase: string | null): string => {
  const text = content.toString('utf8');
  let key: KeyObject;
  if (text.includes('-----BEGIN')) {
    if (text.includes('ENCRYPTED PRIVATE KEY') || text.includes('DEK-Info')) {
      if (!passphrase) {
        throw new OIBusValidationError('The private key is encrypted: a passphrase is required');
      }
      try {
        key = createPrivateKey({ key: text, format: 'pem', passphrase });
      } catch (error: unknown) {
        // OpenSSL 3 decrypts the legacy algorithms (DES, RC2...) only with its legacy provider, not loaded
        if ((error as NodeJS.ErrnoException).code === 'ERR_OSSL_EVP_UNSUPPORTED') {
          throw new OIBusValidationError(
            'The private key is encrypted with a legacy algorithm (such as DES or RC2): encrypt it again with AES, for instance with ' +
              '"openssl pkcs8 -topk8 -v2 aes-256-cbc"'
          );
        }
        throw new OIBusValidationError('Unable to decrypt the private key: wrong passphrase or corrupted key');
      }
    } else {
      key = parsePrivateKey(() => createPrivateKey({ key: text, format: 'pem' }));
    }
  } else {
    key = parsePrivateKey(() => {
      try {
        return createPrivateKey({ key: content, format: 'der', type: 'pkcs8' });
      } catch {
        try {
          return createPrivateKey({ key: content, format: 'der', type: 'pkcs1' });
        } catch {
          try {
            return createPrivateKey({ key: content, format: 'der', type: 'sec1' });
          } catch {
            // The error of any format would point to the wrong one
            throw new Error('neither a PKCS#8, a PKCS#1 nor a SEC1 DER private key');
          }
        }
      }
    });
  }
  if (!isPresentedKeyType(key.asymmetricKeyType)) {
    throw new OIBusValidationError('Only RSA and EC private keys are supported');
  }
  // PKCS#1 holds RSA keys only
  return key.export({ type: key.asymmetricKeyType === 'rsa' ? 'pkcs1' : 'pkcs8', format: 'pem' }).toString();
};

const parsePrivateKey = (parse: () => KeyObject): KeyObject => {
  try {
    return parse();
  } catch (error) {
    throw new OIBusValidationError(`Unable to parse the private key: ${(error as Error).message}`);
  }
};

export const assertKeyMatchesCertificate = (certificatePem: string, privateKeyPem: string): void => {
  readCertificate(certificatePem);
  assertTlsCredentials(certificatePem, privateKeyPem);
};

const PBKDF2_ITERATIONS = 100_000;

const DER_SEQUENCE = 0x30;
const DER_OCTET_STRING = 0x04;
const DER_INTEGER = 0x02;
const DER_OBJECT_IDENTIFIER = 0x06;
const DER_NULL = Buffer.from([0x05, 0x00]);

/** A DER element: its tag, its length, then its content */
const der = (tag: number, ...content: Array<Buffer>): Buffer => {
  const value = Buffer.concat(content);
  if (value.length < 0x80) {
    return Buffer.concat([Buffer.from([tag, value.length]), value]);
  }
  // long form: the number of bytes of the length, then the length (big-endian)
  const hex = value.length.toString(16);
  const length = Buffer.from(hex.padStart(hex.length + (hex.length % 2), '0'), 'hex');
  return Buffer.concat([Buffer.from([tag, 0x80 | length.length]), length, value]);
};
/** A non-negative DER INTEGER: big-endian and minimal, with a leading 0x00 when its first bit is set (it would be negative) */
const derInteger = (value: number): Buffer => {
  const hex = value.toString(16);
  const bytes = Buffer.from(hex.padStart(hex.length + (hex.length % 2), '0'), 'hex');
  return der(DER_INTEGER, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), bytes]) : bytes);
};
// Object identifiers, DER-encoded: 1.2.840.113549.1.5.13, 1.2.840.113549.1.5.12, 1.2.840.113549.2.9, 2.16.840.1.101.3.4.1.42
const OID_PBES2 = der(DER_OBJECT_IDENTIFIER, Buffer.from('2a864886f70d01050d', 'hex'));
const OID_PBKDF2 = der(DER_OBJECT_IDENTIFIER, Buffer.from('2a864886f70d01050c', 'hex'));
const OID_HMAC_WITH_SHA256 = der(DER_OBJECT_IDENTIFIER, Buffer.from('2a864886f70d0209', 'hex'));
const OID_AES256_CBC = der(DER_OBJECT_IDENTIFIER, Buffer.from('60864801650304012a', 'hex'));

/**
 * Passphrase-protected PKCS#8 PEM ("BEGIN ENCRYPTED PRIVATE KEY"), PBES2 / PBKDF2-HMAC-SHA256 / AES-256-CBC. Built by hand:
 * Node.js encrypts a PKCS#8 key with the PBKDF2 iteration count of OpenSSL (2048), without a way to raise it.
 */
export const privateKeyToEncryptedPkcs8Pem = (privateKeyPem: string, passphrase: string): string => {
  const privateKeyInfo = createPrivateKey(privateKeyPem).export({ type: 'pkcs8', format: 'der' });
  const salt = randomBytes(16);
  const iv = randomBytes(16);
  const key = pbkdf2Sync(passphrase, salt, PBKDF2_ITERATIONS, 32, 'sha256');
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encryptedData = Buffer.concat([cipher.update(privateKeyInfo), cipher.final()]);
  const encryptedPrivateKeyInfo = der(
    DER_SEQUENCE,
    der(
      DER_SEQUENCE,
      OID_PBES2,
      der(
        DER_SEQUENCE,
        der(
          DER_SEQUENCE,
          OID_PBKDF2,
          der(DER_SEQUENCE, der(DER_OCTET_STRING, salt), derInteger(PBKDF2_ITERATIONS), der(DER_SEQUENCE, OID_HMAC_WITH_SHA256, DER_NULL))
        ),
        der(DER_SEQUENCE, OID_AES256_CBC, der(DER_OCTET_STRING, iv))
      )
    ),
    der(DER_OCTET_STRING, encryptedData)
  );
  const base64 = encryptedPrivateKeyInfo.toString('base64').replace(/.{64}/g, '$&\n').trimEnd();
  return `-----BEGIN ENCRYPTED PRIVATE KEY-----\n${base64}\n-----END ENCRYPTED PRIVATE KEY-----\n`;
};

/**
 * Asserts that a PEM certificate (optionally followed by its CA chain) and a PEM private key can secure a TLS server: both
 * parse and the key matches the certificate. Unlike readCertificate, any key algorithm Node.js supports is accepted (RSA, EC...).
 */
export const assertTlsCredentials = (certificatePem: string, privateKeyPem: string): void => {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(certificatePem);
  } catch (error) {
    throw new OIBusValidationError(`Unable to parse the certificate: ${(error as Error).message}`);
  }
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(privateKeyPem);
  } catch (error) {
    throw new OIBusValidationError(`Unable to parse the private key: ${(error as Error).message}`);
  }
  if (!certificate.checkPrivateKey(privateKey)) {
    throw new OIBusValidationError('The private key does not match the certificate public key');
  }
};

import 'reflect-metadata';

import crypto, { type webcrypto } from 'node:crypto';

import * as x509 from '@peculiar/x509';

export interface TestCertificate {
  /** The certificate, in PEM */
  certificate: string;
  /** The certificate, in DER */
  der: Buffer;
  /** The private key, in PEM: PKCS#1 for RSA, PKCS#8 for the others */
  privateKey: string;
  /** The keys, to issue other certificates with */
  keys: webcrypto.CryptoKeyPair;
}

export interface TestCertificateOptions {
  /** The certificate issuing this one: self-signed without */
  issuer?: TestCertificate;
  /** Whether it is a certification authority (basic constraints): no basic constraints without */
  ca?: boolean;
  dnsNames?: Array<string>;
  uris?: Array<string>;
  /** One day ago by default */
  notBefore?: Date;
  /** In one year by default */
  notAfter?: Date;
  /** Hexadecimal, random by default */
  serialNumber?: string;
  keyType?: 'rsa' | 'ec' | 'ed25519';
  /** The OIDs of its extended key usages: no extension without */
  extendedKeyUsages?: Array<string>;
  /** The keys of another certificate, to re-issue it: new ones without */
  keys?: webcrypto.CryptoKeyPair;
}

const RSA_ALGORITHM: webcrypto.RsaHashedKeyGenParams = {
  name: 'RSASSA-PKCS1-v1_5',
  hash: 'SHA-256',
  publicExponent: new Uint8Array([1, 0, 1]),
  modulusLength: 2048
};
const EC_ALGORITHM: webcrypto.EcKeyGenParams & { hash: string } = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const ED25519_ALGORITHM: webcrypto.Algorithm = { name: 'Ed25519' };
const ALGORITHMS = { rsa: RSA_ALGORITHM, ec: EC_ALGORITHM, ed25519: ED25519_ALGORITHM };

/**
 * A certificate of `commonName` and its private key, for the tests: self-signed, or issued by `options.issuer`
 */
export const createTestCertificate = async (commonName: string, options: TestCertificateOptions = {}): Promise<TestCertificate> => {
  const algorithm = ALGORITHMS[options.keyType ?? 'rsa'];
  const keys =
    options.keys ?? ((await crypto.webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair);
  const altNames: Array<x509.JsonGeneralName> = [
    ...(options.uris ?? []).map(value => ({ type: 'url' as const, value })),
    ...(options.dnsNames ?? []).map(value => ({ type: 'dns' as const, value }))
  ];
  const extensions: Array<x509.Extension> = [
    ...(options.ca === undefined ? [] : [new x509.BasicConstraintsExtension(options.ca)]),
    ...(altNames.length ? [new x509.SubjectAlternativeNameExtension(altNames)] : []),
    ...(options.extendedKeyUsages ? [new x509.ExtendedKeyUsageExtension(options.extendedKeyUsages)] : [])
  ];
  const subject = [{ CN: [commonName] }];
  const issuerAlgorithm = options.issuer ? (options.issuer.keys.privateKey.algorithm as webcrypto.KeyAlgorithm) : algorithm;
  const certificate = await x509.X509CertificateGenerator.create(
    {
      serialNumber: options.serialNumber ?? '01' + crypto.randomBytes(8).toString('hex'),
      subject,
      issuer: options.issuer ? new x509.X509Certificate(options.issuer.der).subjectName : subject,
      notBefore: options.notBefore ?? new Date(Date.now() - 24 * 3600_000),
      notAfter: options.notAfter ?? new Date(Date.now() + 365 * 24 * 3600_000),
      publicKey: keys.publicKey,
      signingKey: options.issuer ? options.issuer.keys.privateKey : keys.privateKey,
      // Ed25519 hashes what it signs itself
      signingAlgorithm: issuerAlgorithm.name === 'Ed25519' ? issuerAlgorithm : { ...issuerAlgorithm, hash: 'SHA-256' },
      extensions
    },
    crypto.webcrypto as Crypto
  );
  const privateKey = crypto.KeyObject.from(keys.privateKey);
  return {
    certificate: certificate.toString('pem'),
    der: Buffer.from(certificate.rawData),
    privateKey: privateKey.export({ type: (options.keyType ?? 'rsa') === 'rsa' ? 'pkcs1' : 'pkcs8', format: 'pem' }).toString(),
    keys
  };
};

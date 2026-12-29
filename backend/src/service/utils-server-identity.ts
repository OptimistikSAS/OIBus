import crypto from 'node:crypto';

import type { Instant } from '../../shared/model/common/types';
import type {
  ServerIdentity,
  ServerIdentityTrustStatus,
  ServerTrust,
  TrustedServerIdentity,
  X509ServerIdentityDetails
} from '../../shared/model/domain/server-identity.model';

/** The trust of a connector which trusts no identity: it refuses its server until a user trusts the identity it presents. */
export const NO_SERVER_TRUST: ServerTrust = Object.freeze({ identity: null });

/**
 * The subject alternative names of a certificate, as Node shows them (`DNS:host, URI:urn:..., IP Address:10.0.0.1`), a
 * value being quoted as a JSON string when it holds a comma or a quote.
 */
const parseSubjectAltName = (
  subjectAltName: string | undefined
): { uris: Array<string>; dnsNames: Array<string>; ipAddresses: Array<string> } => {
  const names = { uris: [] as Array<string>, dnsNames: [] as Array<string>, ipAddresses: [] as Array<string> };
  for (const match of (subjectAltName ?? '').matchAll(/(DNS|URI|IP Address):("(?:[^"\\]|\\.)*"|[^,]*)/g)) {
    const value = match[2].startsWith('"') ? (JSON.parse(match[2]) as string) : match[2].trim();
    if (match[1] === 'DNS') names.dnsNames.push(value);
    else if (match[1] === 'URI') names.uris.push(value);
    else names.ipAddresses.push(value);
  }
  return names;
};

/** Whether a certificate is self-signed: issued by its own subject, and signed with its own key */
export const isSelfSigned = (certificate: crypto.X509Certificate): boolean => {
  try {
    return certificate.checkIssued(certificate) && certificate.verify(certificate.publicKey);
  } catch {
    return false;
  }
};

/**
 * The identity of a server presenting this X.509 certificate (DER), with the certificate itself (PEM), to be added to the
 * store. With a chain, the identity is the one of its first certificate, the certificate of the server.
 */
export const toX509ServerIdentity = (certificate: Buffer): ServerIdentity => {
  const x509 = new crypto.X509Certificate(certificate);
  return {
    type: 'x509',
    fingerprint: x509.fingerprint256,
    details: {
      subject: x509.subject,
      issuer: x509.issuer,
      serialNumber: x509.serialNumber,
      validFrom: x509.validFromDate.toISOString(),
      validTo: x509.validToDate.toISOString(),
      ...parseSubjectAltName(x509.subjectAltName),
      selfSigned: isSelfSigned(x509),
      certificate: x509.toString()
    }
  };
};

/**
 * The identity of an SSH server presenting this host key, in the SSH wire format (a string naming the algorithm, then the
 * key), with the key in the OpenSSH format, to be added to the store. Its fingerprint is the one `ssh-keygen -l` shows.
 */
export const toSshHostKeyServerIdentity = (hostKey: Buffer): ServerIdentity => {
  const keyTypeLength = hostKey.length >= 4 ? hostKey.readUInt32BE(0) : 0;
  const keyType =
    keyTypeLength > 0 && keyTypeLength <= hostKey.length - 4 ? hostKey.subarray(4, 4 + keyTypeLength).toString('ascii') : 'unknown';
  return {
    type: 'ssh-host-key',
    fingerprint: `SHA256:${crypto.createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`,
    details: { keyType, publicKey: `${keyType} ${hostKey.toString('base64')}` }
  };
};

/**
 * Whether two fingerprints are the same, in the format of their type: an SSH fingerprint (`SHA256:` then base64, which is
 * case-sensitive) exactly, a certificate fingerprint (hexadecimal) whatever its case and separators.
 */
export const sameFingerprint = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (!a || !b) {
    return false;
  }
  if (a.startsWith('SHA256:') || b.startsWith('SHA256:')) {
    return a === b;
  }
  const toHex = (fingerprint: string) => fingerprint.replace(/[^0-9a-f]/gi, '').toUpperCase();
  return toHex(a) === toHex(b);
};

/**
 * How an identity presented by a server compares with the trusted one: only the type and the fingerprint are compared,
 * the details being what the server says about itself.
 */
export const getServerIdentityTrustStatus = (presented: ServerIdentity, trusted: ServerIdentity | null): ServerIdentityTrustStatus => {
  if (!trusted) {
    return 'unknown';
  }
  return trusted.type === presented.type && sameFingerprint(trusted.fingerprint, presented.fingerprint) ? 'trusted' : 'changed';
};

/** An entry of the certificate store, as a connector trusting it sees it */
export interface TrustedStoreEntry {
  id: string;
  name: string;
  format: 'x509' | 'ssh';
  status?: 'active' | 'revoked';
  certificate: string;
  publicKey: string;
  createdBy: string;
  createdAt: Instant;
}

/**
 * The identity a connector trusts through an entry of the certificate store, trusted by the user who added it to the store:
 * a certificate (a certification authority validating the certificate of the server, rather than being it), or the host
 * key of an SSH server
 */
export const toTrustedServerIdentity = (entry: TrustedStoreEntry): TrustedServerIdentity => {
  let identity: ServerIdentity;
  if (entry.format === 'ssh') {
    identity = toSshHostKeyServerIdentity(Buffer.from(entry.publicKey.split(/\s+/)[1] ?? '', 'base64'));
  } else {
    const x509 = new crypto.X509Certificate(entry.certificate);
    identity = toX509ServerIdentity(x509.raw);
    if (x509.ca) {
      identity = { ...identity, details: { ...(identity.details as X509ServerIdentityDetails), certificationAuthority: true } };
    }
  }
  return {
    ...identity,
    certificateId: entry.id,
    certificateName: entry.name,
    trustedBy: entry.createdBy,
    trustedAt: entry.createdAt
  };
};

/** Which certificate of the validation of a server is out of its validity period */
export interface OutOfValidity {
  /** The trusted certification authority, the certificate of the server, or an authority between them */
  role: 'trusted' | 'server' | 'intermediate';
  certificate: crypto.X509Certificate;
}

export interface ChainValidation {
  trusted: boolean;
  /**
   * The certificate out of its validity period: the reason why the server is not trusted, as it would be otherwise. Or the
   * certificate of the server itself, trusted as is although it expired.
   */
  outOfValidity: OutOfValidity | null;
}

/** Whether a certificate is within its validity period */
export const isWithinValidity = (certificate: crypto.X509Certificate, now: Date = new Date()): boolean =>
  now >= certificate.validFromDate && now <= certificate.validToDate;

/**
 * Validates the certificate chain a server presents (DER, the certificate of the server first) against a trusted certificate
 * (PEM):
 * - a certification authority trusts the certificates it issued, directly or through the intermediate authorities of the
 *   chain, each one within its validity period;
 * - another certificate is trusted as is, even expired: the server must present exactly this certificate.
 * No revocation list is checked: a certificate is revoked in the store (see `CertificateService.findRevoked`).
 */
export const validateChain = (chain: Array<Buffer>, trustedCertificate: string, now: Date = new Date()): ChainValidation => {
  const notTrusted: ChainValidation = { trusted: false, outOfValidity: null };
  if (chain.length === 0) {
    return notTrusted;
  }
  const trusted = new crypto.X509Certificate(trustedCertificate);
  const certificates = chain.map(der => new crypto.X509Certificate(der));
  if (certificates[0].fingerprint256 === trusted.fingerprint256) {
    return { trusted: true, outOfValidity: isWithinValidity(trusted, now) ? null : { role: 'server', certificate: certificates[0] } };
  }
  if (!trusted.ca) {
    return notTrusted;
  }
  // a server which renewed its self-signed certificate with the same key seems issued by the previous one: it is another
  // certificate for the user to review, not an authority to renew
  if (!isWithinValidity(trusted, now) && isSelfSigned(certificates[0])) {
    return notTrusted;
  }
  const isIssuedBy = (certificate: crypto.X509Certificate, issuer: crypto.X509Certificate) => {
    try {
      return certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey);
    } catch {
      return false;
    }
  };
  // the trusted authority first: it is renewed in OIBus, the others on the server
  let outOfValidity: OutOfValidity | null = isWithinValidity(trusted, now) ? null : { role: 'trusted', certificate: trusted };
  let current = certificates[0];
  const intermediates = certificates.slice(1);
  // each certificate of the chain is used once at most: no loop
  for (let depth = 0; depth <= intermediates.length; depth++) {
    if (!outOfValidity && !isWithinValidity(current, now)) {
      outOfValidity = { role: depth === 0 ? 'server' : 'intermediate', certificate: current };
    }
    if (isIssuedBy(current, trusted)) {
      return { trusted: outOfValidity === null, outOfValidity };
    }
    const issuer = intermediates.find(intermediate => intermediate.ca && intermediate !== current && isIssuedBy(current, intermediate));
    if (!issuer) {
      return notTrusted;
    }
    current = issuer;
  }
  return notTrusted;
};

/** Which certificate is out of its validity period, since when, and where to renew it, for the logs and the errors */
export const describeOutOfValidity = ({ role, certificate }: OutOfValidity, now: Date = new Date()): string => {
  const subject = certificate.subject?.split('\n').join(', ') || certificate.fingerprint256;
  const validity =
    now > certificate.validToDate
      ? `expired on ${certificate.validToDate.toISOString()}`
      : `is not valid before ${certificate.validFromDate.toISOString()}`;
  switch (role) {
    case 'trusted':
      return `The trusted certification authority (${subject}) ${validity}: import its renewed certificate in the certificate store and select it`;
    case 'server':
      return `The certificate of the server (${subject}) ${validity}: renew it on the server`;
    case 'intermediate':
      return `The certification authority presented by the server (${subject}) ${validity}: renew it on the server`;
  }
};

/** The entries of the certificate store revoked (certificates, host keys of SSH servers), refused whatever the trust */
export interface RevocationList {
  /** The entry of the store revoked with this fingerprint, `null` when none is */
  findRevoked(fingerprint: string): { name: string } | null;
  /**
   * The certification authority revoked in the store with this key (see `toKeyFingerprint`), `null` when none is: a
   * certification authority re-issued or cross-signed with the same key has another fingerprint, but is refused too
   */
  findRevokedKey?(keyFingerprint: string): { name: string } | null;
}

/**
 * The SHA-256 fingerprint of a public key (its DER SubjectPublicKeyInfo), colon-separated hexadecimal like the fingerprint of
 * a certificate: the certificates of a certification authority re-issued or cross-signed with the same key share it
 */
export const toKeyFingerprint = (publicKeyDer: Buffer): string =>
  crypto
    .createHash('sha256')
    .update(publicKeyDer)
    .digest('hex')
    .toUpperCase()
    .replace(/(.{2})(?!$)/g, '$1:');

/** The fingerprint of the key of a certificate (PEM), see `toKeyFingerprint` */
export const toCertificateKeyFingerprint = (certificate: crypto.X509Certificate): string =>
  toKeyFingerprint(certificate.publicKey.export({ type: 'spki', format: 'der' }));

/**
 * Where the entries revoked are read from (the certificate store), at each check: an entry revoked since a client was built
 * is refused too
 */
export interface RevocationSource {
  /** The entries revoked now */
  getRevocationList(): RevocationList;
}

/** The code of the error of a server presenting a certificate or a host key revoked in the store */
export const SERVER_REVOKED_ERROR_CODE = 'ERR_OIBUS_SERVER_REVOKED';

/**
 * The error of a server presenting a certificate (or one in its chain, an authority which issued it) or a host key revoked in
 * the store, `null` when it presents none: such a server is refused whatever the trust of the connector, even under the
 * standard validation of a TLS connector. `fingerprints` are the ones of the identity presented, the certificate of the
 * server first.
 */
export const checkServerNotRevoked = (
  fingerprints: Array<string>,
  revocationList: RevocationList,
  keyFingerprints: Array<string | null> = []
): Error | null => {
  for (const [index, fingerprint] of fingerprints.entries()) {
    const keyFingerprint = keyFingerprints[index];
    const revoked = revocationList.findRevoked(fingerprint) ?? (keyFingerprint && revocationList.findRevokedKey?.(keyFingerprint)) ?? null;
    if (revoked) {
      const what = fingerprint.startsWith('SHA256:') ? 'host key' : index === 0 ? 'certificate' : 'certificate of the authority';
      return Object.assign(
        new Error(`The server presents the ${what} ${fingerprint}, revoked in the certificate store ("${revoked.name}")`),
        { code: SERVER_REVOKED_ERROR_CODE }
      );
    }
  }
  return null;
};

/** How an identity is named in the logs. */
export const describeServerIdentity = (identity: ServerIdentity): string =>
  `${identity.type === 'x509' ? 'certificate' : 'host key'} ${identity.fingerprint}`;

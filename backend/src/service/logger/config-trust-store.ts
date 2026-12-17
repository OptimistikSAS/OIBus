import type Database from 'better-sqlite3';

import { encryptionService } from '../encryption.service';
import { toRevocationList } from '../utils-certificate';
import type { TrustStore } from '../utils-tls';

/**
 * The certificate store of oibus.db, as the log transports read it in their own thread: the trusted certificates, refused
 * once revoked or when not meant to trust a server (as `CertificateService.getTrustedCertificate` refuses them), and the
 * certificates revoked, read at each check (the HTTP agent of a transport keeps its TLS options, a certificate revoked since
 * being refused too)
 */
export const toConfigTrustStore = (configDatabase: Database.Database): TrustStore => {
  const selectCertificate = configDatabase.prepare<[string], { certificate: string; status: string; purposes: string }>(
    'SELECT certificate, status, purposes FROM certificates WHERE id = ?;'
  );
  const selectRevoked = configDatabase.prepare<[], { name: string; format: 'x509' | 'ssh'; certificate: string; publicKey: string }>(
    "SELECT name, format, certificate, public_key AS publicKey FROM certificates WHERE status = 'revoked';"
  );
  return {
    getTrustedCertificate: certificateId => {
      const row = selectCertificate.get(certificateId);
      if (!row) {
        throw new Error(`Certificate "${certificateId}" not found`);
      }
      if (row.status === 'revoked') {
        throw new Error(`Certificate "${certificateId}" was revoked`);
      }
      if (!(JSON.parse(row.purposes || '[]') as Array<string>).includes('trust')) {
        throw new Error(`Certificate "${certificateId}" is not meant for trusting a server`);
      }
      return row;
    },
    getRevocationList: () => toRevocationList(selectRevoked.all())
  };
};

/**
 * The certificate a log transport presents to its server (mutual TLS), read from the certificate store of oibus.db in its own
 * thread at each connection, followed by its chain, with its private key decrypted (`encryptionService` initialized): refused
 * once revoked, without its private key (imported from another OIBus), or not meant for authenticating OIBus as a client, as
 * `CertificateService.getKeyPair` refuses them.
 */
export const toConfigClientCertificates = (
  configDatabase: Database.Database
): ((certificateId: string) => { cert: string; key: string }) => {
  const selectCertificate = configDatabase.prepare<
    [string],
    {
      name: string;
      kind: string;
      status: string;
      purposes: string;
      certificate: string;
      certificateChain: string | null;
      privateKey: string;
    }
  >(
    'SELECT name, kind, status, purposes, certificate, certificate_chain AS certificateChain, private_key AS privateKey ' +
      'FROM certificates WHERE id = ?;'
  );
  return certificateId => {
    const row = selectCertificate.get(certificateId);
    if (!row) {
      throw new Error(`Certificate "${certificateId}" not found`);
    }
    if (row.kind === 'trusted' || !row.privateKey) {
      throw new Error(`Certificate "${row.name}" has no private key: cannot present it`);
    }
    if (row.status === 'revoked') {
      throw new Error(`Certificate "${row.name}" was revoked`);
    }
    if (!(JSON.parse(row.purposes || '[]') as Array<string>).includes('client-authentication')) {
      throw new Error(`Certificate "${row.name}" is not meant for authenticating OIBus as a client`);
    }
    return {
      cert: [row.certificate, row.certificateChain].filter(Boolean).join('\n'),
      key: encryptionService.decryptText(row.privateKey)
    };
  };
};

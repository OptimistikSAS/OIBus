import type Database from 'better-sqlite3';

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

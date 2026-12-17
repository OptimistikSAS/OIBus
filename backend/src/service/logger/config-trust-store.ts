import Database from 'better-sqlite3';

import type { StandardCertificateAuthorities } from '../../../shared/model/domain/engine.model';

import { encryptionService } from '../encryption.service';
import { toRevocationList } from '../utils-certificate';
import { applyStandardCertificateAuthorities } from '../utils-certificate-authorities';
import type { RevocationList } from '../utils-server-identity';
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

/**
 * Sets the certification authorities the standard validation trusts in the thread of the log transports, which has its own
 * list (see `applyStandardCertificateAuthorities`): the ones of the setting (of Node.js only when omitted), without the ones
 * revoked in the certificate store of oibus.db. Every transport sets the same ones as it starts.
 */
export const applyLogCertificateAuthorities = (
  standardCertificateAuthorities: StandardCertificateAuthorities | undefined,
  configDatabasePath: string | undefined
): void => {
  let revocationList: RevocationList | null = null;
  if (configDatabasePath) {
    let configDatabase: Database.Database | null = null;
    try {
      configDatabase = new Database(configDatabasePath, { readonly: true, fileMustExist: true });
      revocationList = toConfigTrustStore(configDatabase).getRevocationList();
    } catch {
      // not readable: the transport reports it as it reads its certificates
    } finally {
      configDatabase?.close();
    }
  }
  applyStandardCertificateAuthorities(standardCertificateAuthorities ?? 'bundled', revocationList);
};

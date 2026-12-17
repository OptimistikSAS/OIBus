import type { Instant } from '../../shared/model/common/types';
import type {
  CertificateFormat,
  CertificateKind,
  CertificateOrigin,
  CertificatePurpose,
  CertificateStatus
} from '../../shared/model/domain/certificate.model';

import type { BaseEntity } from './types';

export interface Certificate extends BaseEntity {
  name: string;
  description: string;
  /**
   * Whether OIBus presents the certificate (`key-pair`) or trusts it (`trusted`)
   */
  kind: CertificateKind;
  /**
   * An X.509 certificate, or the host key of an SSH server (`ssh`): its public key holds the key in the OpenSSH format, its
   * certificate is empty and it has no expiry
   */
  format: CertificateFormat;
  /**
   * Where the entry comes from: added to the store, or a certification authority of Node.js or of the operating system
   * revoked in OIBus (removed when reinstated)
   */
  origin: CertificateOrigin;
  /**
   * What the certificate is used for, as the user declared it: `trust` for a trusted certificate, the presentation
   * purposes for a key pair
   */
  purposes: Array<CertificatePurpose>;
  status: CertificateStatus;
  revokedAt: Instant | null;
  revokedBy: string | null;
  revocationReason: string | null;
  publicKey: string;
  /**
   * The private key, encrypted: empty for a trusted certificate, and for a certificate imported from a configuration file
   */
  privateKey: string;
  certificate: string;
  certificateChain: string | null;
  expiry: Instant | null;
}

/**
 * A certificate of the store with its private key decrypted, to authenticate with it
 */
export interface CertificateKeyPair {
  name: string;
  certificate: string;
  certificateChain: string | null;
  privateKey: string;
}

export interface CertificateImportCommand {
  name: string;
  description: string;
  certificateContent: Buffer;
  /**
   * The private key of the certificate, `null` to import a trusted certificate (a certification authority, or the
   * certificate of a server)
   */
  privateKeyContent: Buffer | null;
  privateKeyPassphrase: string | null;
  certificateChainContent: Buffer | null;
  /**
   * The purposes of a certificate imported with its private key: read from its extended key usages when omitted. A
   * trusted certificate only has the `trust` purpose.
   */
  purposes?: Array<CertificatePurpose> | null;
}

/** OPC UA presents RSA certificates only: OIBus offers none of the ECC security policies, experimental in node-opcua */
export const OPCUA_CERTIFICATE_KEY_TYPES = { accepted: ['rsa'], usage: 'OPC UA' } as const;

/** Microsoft Entra only accepts RSA certificates as the credentials of an application */
export const AZURE_CERTIFICATE_KEY_TYPES = { accepted: ['rsa'], usage: 'the Azure authentication' } as const;

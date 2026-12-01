import { Pipe, PipeTransform } from '@angular/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

/** How the key types Node.js names are written */
const KEY_TYPE_NAMES: Record<string, string> = {
  rsa: 'RSA',
  'rsa-pss': 'RSA-PSS',
  dsa: 'DSA',
  ec: 'EC',
  ed25519: 'Ed25519',
  ed448: 'Ed448'
};

const SSH_KEY_TYPE = /^(ssh-|ecdsa-|sk-)/;

/**
 * The key of a certificate, readable: its type with its size or its curve (RSA 4096, EC P-256, Ed25519), or the algorithm of an SSH host key. Empty when the
 * certificate cannot be read.
 */
@Pipe({
  name: 'certificateKey'
})
export class CertificateKeyPipe implements PipeTransform {
  transform(certificate: Pick<CertificateDTO, 'keyType' | 'keySize' | 'keyCurve'>): string {
    if (!certificate.keyType) {
      return '';
    }
    // the algorithm of the host key of an SSH server, as OpenSSH names it (ssh-ed25519, ecdsa-sha2-nistp256...)
    if (SSH_KEY_TYPE.test(certificate.keyType)) {
      return certificate.keyType;
    }
    const type = KEY_TYPE_NAMES[certificate.keyType] ?? certificate.keyType.toUpperCase();
    const detail = certificate.keyCurve ?? certificate.keySize;
    return detail ? `${type} ${detail}` : type;
  }
}

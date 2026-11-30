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

/**
 * The key of a certificate, readable: its type with its size or its curve (RSA 4096, EC P-256, Ed25519). Empty when the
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
    const type = KEY_TYPE_NAMES[certificate.keyType] ?? certificate.keyType.toUpperCase();
    const detail = certificate.keyCurve ?? certificate.keySize;
    return detail ? `${type} ${detail}` : type;
  }
}

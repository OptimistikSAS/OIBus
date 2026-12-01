import { Pipe, PipeTransform } from '@angular/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { CertificateUsage, CertificateValidity } from '@oibus/shared/domain/certificate.model';

/**
 * What an entry of the store is, as the store shows it: a certification authority or the certificate of a server trusted,
 * a key pair OIBus presents, or the host key of an SSH server
 */
export type CertificateDisplayKind = 'trusted-ca' | 'trusted-server' | 'key-pair' | 'ssh-host-key';

export const CERTIFICATE_DISPLAY_KINDS: ReadonlyArray<CertificateDisplayKind> = [
  'trusted-ca',
  'trusted-server',
  'key-pair',
  'ssh-host-key'
];

export function certificateDisplayKind(
  certificate: Pick<CertificateDTO, 'format' | 'kind' | 'certificationAuthority'>
): CertificateDisplayKind {
  if (certificate.format === 'ssh') {
    return 'ssh-host-key';
  }
  if (certificate.kind === 'key-pair') {
    return 'key-pair';
  }
  return certificate.certificationAuthority ? 'trusted-ca' : 'trusted-server';
}

/** The page of what uses a certificate */
export function usageLink(usage: CertificateUsage): Array<string> {
  switch (usage.type) {
    case 'south':
      return ['/south', usage.id!];
    case 'north':
      return ['/north', usage.id!];
    case 'history-query':
      return ['/history-queries', usage.id!];
    case 'web-server':
      return ['/engine'];
    case 'registration':
      return ['/engine', 'oianalytics'];
  }
}

/** The page of what uses a certificate, for a `routerLink` (a pure pipe: the same link is not rebuilt at each check) */
@Pipe({ name: 'usageLink' })
export class UsageLinkPipe implements PipeTransform {
  transform(usage: CertificateUsage): Array<string> {
    return usageLink(usage);
  }
}

/** Whether a certificate in use expires soon or has expired: what uses it may soon fail to connect */
export function needsRenewal(certificate: CertificateDTO): boolean {
  return (
    certificate.status === 'active' &&
    (certificate.validity === 'expiring' || certificate.validity === 'expired') &&
    certificate.usages.length > 0
  );
}

/** The class of the badge of a validity */
export const VALIDITY_BADGES: Record<CertificateValidity, string> = {
  valid: 'text-bg-success',
  expiring: 'text-bg-warning',
  expired: 'text-bg-danger',
  'no-expiry': 'text-bg-secondary'
};

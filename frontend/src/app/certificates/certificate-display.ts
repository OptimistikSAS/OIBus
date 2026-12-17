import { CertificateAuthorityDTO, CertificateDTO } from '@oibus/shared/api/certificate.model';
import { CertificateUsage, CertificateValidity } from '@oibus/shared/domain/certificate.model';

import { groupUsages, Usage, usageLink } from '../shared/usages/usage';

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

/**
 * What uses a certificate, as every page shows usages: a connector or history query using it for several purposes is
 * listed once, with each purpose; the web server and the registration are parts of the engine
 */
export function certificateUsages(certificate: Pick<CertificateDTO, 'id' | 'usages'>): Array<Usage> {
  const usages = groupUsages(certificate.usages, () => certificate.id, toUsage);
  return usages.get(certificate.id) ?? [];
}

function toUsage(usage: CertificateUsage): Usage {
  const purpose = { key: `engine.certificate.purposes.${usage.purpose}` };
  switch (usage.type) {
    case 'south':
    case 'north':
    case 'history-query':
      return { category: usage.type, name: usage.name, link: usageLink(usage.type, usage.id!), details: [purpose] };
    case 'web-server':
      return {
        category: 'engine',
        name: usage.name,
        link: ['/engine'],
        details: [{ key: 'engine.certificate.usages.types.web-server' }, purpose]
      };
    case 'proxy-server':
    case 'forward-proxy':
    case 'loki':
    case 'syslog':
      return {
        category: 'engine',
        name: usage.name,
        link: ['/engine'],
        details: [{ key: `engine.certificate.usages.types.${usage.type}` }, purpose]
      };
    case 'registration':
      return {
        category: 'engine',
        name: usage.name,
        link: ['/engine', 'oianalytics'],
        details: [{ key: 'engine.certificate.usages.types.registration' }, purpose]
      };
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

/** The name of a certification authority of Node.js or of the operating system: the common name of its subject, the subject without */
export function authorityName(authority: CertificateAuthorityDTO): string {
  return /(?:^|, )CN=([^,]+)/.exec(authority.subject)?.[1] ?? authority.subject;
}

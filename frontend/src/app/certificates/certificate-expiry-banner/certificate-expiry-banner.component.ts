import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { CertificateService } from '../../services/certificate.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { needsRenewal } from '../certificate-display';

/**
 * Warns when certificates in use expire within 30 days or have expired: what uses them may soon fail to connect, or
 * already does
 */
@Component({
  selector: 'oib-certificate-expiry-banner',
  templateUrl: './certificate-expiry-banner.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, RouterLink, DatetimePipe]
})
export class CertificateExpiryBannerComponent {
  private readonly certificates = toSignal(inject(CertificateService).list(), { initialValue: [] as Array<CertificateDTO> });

  /** The certificates in use to renew, the expired ones first */
  readonly toRenew = computed(() =>
    this.certificates()
      .filter(needsRenewal)
      .sort((a, b) => (a.expiry ?? '').localeCompare(b.expiry ?? ''))
  );
  readonly anyExpired = computed(() => this.toRenew().some(certificate => certificate.validity === 'expired'));
  /** The store, filtered on the certificates in use expiring or expired */
  readonly storeQueryParams = { validity: ['expiring', 'expired'], usage: 'used', status: 'active' };

  usageNames(certificate: CertificateDTO): string {
    return certificate.usages.map(usage => usage.name).join(', ');
  }
}

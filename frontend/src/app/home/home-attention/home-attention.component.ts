import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { HomeMetrics } from '@oibus/shared/internal/engine.model';
import { ServerIdentityReviewDTO } from '@oibus/shared/internal/server-identity.model';

import { needsRenewal } from '../../certificates/certificate-display';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { FileSizePipe } from '../../shared/file-size.pipe';
import { pollMetrics } from '../../shared/polling';

/** The page where a user reviews the identity of the server refused, and trusts it */
function toReviewLink(review: ServerIdentityReviewDTO): Array<string> {
  switch (review.type) {
    case 'south':
      return ['/south', review.id!];
    case 'north':
      return ['/north', review.id!];
    case 'history-query':
      return ['/history-queries', review.id!];
    case 'registration':
      return ['/engine', 'oianalytics'];
  }
}

/**
 * What needs a user on the home page, each with the page where to handle it: the certificates in use to renew, what refuses
 * its server until a user reviews its identity, and the North connectors with data in error. Nothing shows when all is fine.
 */
@Component({
  selector: 'oi-home-attention',
  imports: [TranslateDirective, RouterLink, DatetimePipe, FileSizePipe],
  templateUrl: './home-attention.component.html',
  styleUrl: './home-attention.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HomeAttentionComponent {
  private readonly engineService = inject(EngineService);
  private readonly certificates = toSignal(inject(CertificateService).list(), { initialValue: [] as Array<CertificateDTO> });
  private readonly reviews = toSignal(
    pollMetrics(() => this.engineService.getServerIdentityReviews()),
    { initialValue: [] as Array<ServerIdentityReviewDTO> }
  );

  readonly norths = input.required<Array<NorthConnectorLightDTO>>();
  readonly metrics = input<HomeMetrics | null>(null);

  /** The store, filtered on the certificates in use expiring or expired */
  readonly storeQueryParams = { validity: ['expiring', 'expired'], usage: 'used', status: 'active' };

  /** The certificates in use to renew, the expired ones first */
  readonly certificatesToRenew = computed(() =>
    this.certificates()
      .filter(needsRenewal)
      .sort((a, b) => (a.expiry ?? '').localeCompare(b.expiry ?? ''))
  );

  readonly serverIdentityReviews = computed(() =>
    this.reviews().map(review => ({
      review,
      link: toReviewLink(review),
      labelKey: review.type === 'history-query' ? `home.attention.history-query-${review.side}` : `home.attention.${review.type}`
    }))
  );

  /** The enabled North connectors with data in error, in their cache */
  readonly northsInError = computed(() => {
    const metrics = this.metrics();
    if (!metrics) return [];
    return this.norths()
      .filter(north => north.enabled && (metrics.norths[north.id]?.currentErrorSize ?? 0) > 0)
      .map(north => ({ north, errorSize: metrics.norths[north.id].currentErrorSize }));
  });

  readonly count = computed(() => this.certificatesToRenew().length + this.serverIdentityReviews().length + this.northsInError().length);
  /** An expired certificate already breaks connections */
  readonly critical = computed(() => this.certificatesToRenew().some(certificate => certificate.validity === 'expired'));

  usageNames(certificate: CertificateDTO): string {
    return certificate.usages.map(usage => usage.name).join(', ');
  }
}

import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';
import { catchError, of } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { HomeMetrics, WebServerCertificateDTO } from '@oibus/shared/internal/engine.model';
import { ServerIdentityReviewDTO } from '@oibus/shared/internal/server-identity.model';

import { needsRenewal } from '../../certificates/certificate-display';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { DocsUrlService } from '../../shared/docs-url.service';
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
 * What needs a user on the home page, each with the page where to handle it: the certificates in use to renew, the web server
 * serving HTTPS with a self-signed certificate, what refuses its server until a user reviews its identity, and the North
 * connectors with data in error. Nothing shows when all is fine.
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
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly certificates = toSignal(inject(CertificateService).list(), { initialValue: [] as Array<CertificateDTO> });
  private readonly reviews = toSignal(
    pollMetrics(() => this.engineService.getServerIdentityReviews()),
    { initialValue: [] as Array<ServerIdentityReviewDTO> }
  );

  // a failed read shows no warning, instead of breaking the whole list
  private readonly webServerCertificate = toSignal<WebServerCertificateDTO | null, null>(
    this.engineService.getWebServerCertificate().pipe(catchError(() => of(null))),
    { initialValue: null }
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

  /** The certificate of the web server while it is self-signed: the browsers warn about it until it is replaced */
  readonly selfSignedWebServerCertificate = computed(() => {
    const certificate = this.webServerCertificate();
    return certificate?.selfSigned ? certificate : null;
  });
  readonly webServerCertificateHelpUrl = this.docsUrlService.resolve('guide/engine/engine-settings#replacing-the-self-signed-certificate');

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

  readonly count = computed(
    () =>
      this.certificatesToRenew().length +
      (this.selfSignedWebServerCertificate() ? 1 : 0) +
      this.serverIdentityReviews().length +
      this.northsInError().length
  );
  /** An expired certificate already breaks connections */
  readonly critical = computed(() => this.certificatesToRenew().some(certificate => certificate.validity === 'expired'));

  usageNames(certificate: CertificateDTO): string {
    return certificate.usages.map(usage => usage.name).join(', ');
  }
}

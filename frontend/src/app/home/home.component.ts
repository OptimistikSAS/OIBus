import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';
import { map } from 'rxjs';

import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { ServerIdentityReviewDTO } from '@oibus/shared/api/server-identity.model';
import { SouthConnectorListDTO } from '@oibus/shared/api/south-connector.model';

import { CertificateExpiryBannerComponent } from '../certificates/certificate-expiry-banner/certificate-expiry-banner.component';
import { EngineMetricsComponent } from '../engine/engine-metrics/engine-metrics.component';
import { NorthMetricsComponent } from '../north/north-metrics/north-metrics.component';
import { EngineService } from '../services/engine.service';
import { NorthConnectorService } from '../services/north-connector.service';
import { SouthConnectorService } from '../services/south-connector.service';
import { pollMetrics } from '../shared/polling';
import { SouthMetricsComponent } from '../south/south-detail/south-metrics/south-metrics.component';

const NUMBER_OF_COLUMN = 3;

function toRows<T>(items: Array<T>): Array<Array<T>> {
  return items.reduce<Array<Array<T>>>((rows, item, i) => {
    if (i % NUMBER_OF_COLUMN === 0) rows.push([item]);
    else rows[rows.length - 1].push(item);
    return rows;
  }, []);
}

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

@Component({
  selector: 'oib-home',
  imports: [
    TranslateDirective,
    RouterLink,
    EngineMetricsComponent,
    NorthMetricsComponent,
    SouthMetricsComponent,
    CertificateExpiryBannerComponent
  ],
  templateUrl: './home.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './home.component.scss'
})
export class HomeComponent {
  private readonly engineService = inject(EngineService);
  private readonly souths = toSignal(inject(SouthConnectorService).list(), { initialValue: [] as Array<SouthConnectorListDTO> });
  private readonly norths = toSignal(inject(NorthConnectorService).list(), { initialValue: [] as Array<NorthConnectorLightDTO> });

  readonly southRows = computed(() => toRows(this.souths().filter(s => s.enabled)));
  readonly northRows = computed(() => toRows(this.norths().filter(n => n.enabled)));
  readonly homeMetrics = toSignal(
    pollMetrics(() => this.engineService.getHomeMetrics()),
    { initialValue: null }
  );
  /** What refuses its server until a user reviews its identity and trusts it, each with the page to do so */
  readonly serverIdentityReviews = toSignal(
    pollMetrics(() => this.engineService.getServerIdentityReviews()).pipe(
      map(reviews =>
        reviews.map(review => ({
          review,
          link: toReviewLink(review),
          labelKey:
            review.type === 'history-query'
              ? `home.server-identity-reviews.history-query-${review.side}`
              : `home.server-identity-reviews.${review.type}`
        }))
      )
    ),
    { initialValue: [] }
  );
  readonly copyrightYear = new Date().getFullYear();
}

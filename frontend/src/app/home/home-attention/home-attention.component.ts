import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';
import { catchError, of } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import {
  HomeMetrics,
  SecurityWarningCommandDTO,
  SecurityWarningConnectorDTO,
  SecurityWarningDTO
} from '@oibus/shared/internal/engine.model';
import { ServerIdentityReviewDTO } from '@oibus/shared/internal/server-identity.model';

import { needsRenewal } from '../../certificates/certificate-display';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { DocsUrlService } from '../../shared/docs-url.service';
import { FileSizePipe } from '../../shared/file-size.pipe';
import { NotificationService } from '../../shared/notification.service';
import { pollMetrics } from '../../shared/polling';
import { SECURITY_WARNING_DISPLAY } from '../../shared/security-warning-display';

/** The page where a user reviews the identity of the server refused, and trusts it, or fixes the settings of a connector */
function toReviewLink(review: Pick<ServerIdentityReviewDTO, 'type' | 'id'>): Array<string> {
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

/** The label of a connector, or of a side of a history query, in the list */
function toConnectorLabelKey(connector: SecurityWarningConnectorDTO): string {
  return connector.type === 'history-query' ? `home.attention.history-query-${connector.side}` : `home.attention.${connector.type}`;
}

/** The command ignoring a warning, or showing it again, for the certificate or the connector it is about */
function toSecurityWarningCommand(warning: SecurityWarningDTO): SecurityWarningCommandDTO {
  const connector = warning.connector;
  return {
    warning: warning.warning,
    certificateId: warning.certificateId,
    connector: connector ? { type: connector.type, id: connector.id, side: connector.side } : null
  };
}

/**
 * What needs a user on the home page, each with the page where to handle it: the certificates in use to renew, the security
 * warnings the user does not ignore (the web server or the proxy server serving HTTP, or HTTPS with a self-signed
 * certificate, OIAnalytics reached or the logs exported to Loki with credentials without TLS, the OPC UA connectors with the
 * security mode None or a deprecated security policy), what refuses its server until a user reviews its identity, and the
 * North connectors with data in error. The security warnings the user ignores are listed apart, under a toggle, each of
 * which can be shown again. Nothing shows when all is fine.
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
  private readonly notificationService = inject(NotificationService);
  private readonly certificates = toSignal(inject(CertificateService).list(), { initialValue: [] as Array<CertificateDTO> });
  private readonly reviews = toSignal(
    pollMetrics(() => this.engineService.getServerIdentityReviews()),
    { initialValue: [] as Array<ServerIdentityReviewDTO> }
  );

  private readonly allSecurityWarnings = signal<Array<SecurityWarningDTO>>([]);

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

  private readonly displayedSecurityWarnings = computed(() =>
    this.allSecurityWarnings().map(warning => {
      const display = SECURITY_WARNING_DISPLAY[warning.warning];
      const connector = warning.connector;
      return {
        warning,
        display,
        // several connectors can have the same warning
        key: `${warning.warning}:${warning.certificateId ?? ''}:${connector ? `${connector.type}:${connector.id}:${connector.side ?? ''}` : ''}`,
        // a warning about a connector is labelled with it, and links to its page
        labelKey: connector ? toConnectorLabelKey(connector) : display.serverKey!,
        labelParams: { name: connector?.name ?? '' },
        link: connector ? toReviewLink(connector) : display.link!,
        helpUrl: this.docsUrlService.resolve(display.helpPath)
      };
    })
  );
  /** The security warnings of the engine the user does not ignore */
  readonly securityWarnings = computed(() => this.displayedSecurityWarnings().filter(item => !item.warning.ignored));
  /** The security warnings the user ignores, listed apart, under a toggle, to show them again */
  readonly ignoredSecurityWarnings = computed(() => this.displayedSecurityWarnings().filter(item => item.warning.ignored));
  readonly ignoredShown = signal(false);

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
      this.certificatesToRenew().length + this.securityWarnings().length + this.serverIdentityReviews().length + this.northsInError().length
  );
  /** An expired certificate already breaks connections */
  readonly critical = computed(() => this.certificatesToRenew().some(certificate => certificate.validity === 'expired'));

  constructor() {
    this.loadSecurityWarnings();
  }

  /** Hides the warning from the user, who can show it again from the ignored warnings, under the list */
  ignore(warning: SecurityWarningDTO) {
    this.engineService.ignoreSecurityWarning(toSecurityWarningCommand(warning)).subscribe(() => {
      this.notificationService.success('security-warnings.ignored');
      this.loadSecurityWarnings();
    });
  }

  /** Shows again in the list a warning the user ignored */
  restore(warning: SecurityWarningDTO) {
    this.engineService.restoreSecurityWarning(toSecurityWarningCommand(warning)).subscribe(() => {
      this.notificationService.success('security-warnings.restored');
      this.loadSecurityWarnings();
    });
  }

  toggleIgnored() {
    this.ignoredShown.update(shown => !shown);
  }

  usageNames(certificate: CertificateDTO): string {
    return certificate.usages.map(usage => usage.name).join(', ');
  }

  private loadSecurityWarnings() {
    // a failed read shows no warning, instead of breaking the whole list
    this.engineService
      .getSecurityWarnings()
      .pipe(catchError(() => of([])))
      .subscribe(warnings => this.allSecurityWarnings.set(warnings));
  }
}

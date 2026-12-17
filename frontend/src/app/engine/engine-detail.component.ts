import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import {
  NgbDropdown,
  NgbDropdownButtonItem,
  NgbDropdownItem,
  NgbDropdownMenu,
  NgbDropdownToggle,
  NgbTooltip
} from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { catchError, combineLatest, firstValueFrom, map, Observable, of, switchMap } from 'rxjs';

import { AuditEntityType } from '@oibus/shared/domain/audit.model';
import { ANY_DESTINATION_HOST, AuthTokenDuration, WebServerHttpsSettings } from '@oibus/shared/domain/engine.model';
import { ConfigImportResponseDTO } from '@oibus/shared/oia/config-transfer.model';

import { CERTIFICATE_DISPLAY_KINDS, certificateDisplayKind, needsRenewal } from '../certificates/certificate-display';
import { CertificateService } from '../services/certificate.service';
import { ConfigTransferService } from '../services/config-transfer.service';
import { EngineService } from '../services/engine.service';
import { ScanModeService } from '../services/scan-mode.service';
import { TransformerService } from '../services/transformer.service';
import { AuditHistoryModalComponent } from '../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../shared/confirmation.service';
import { LogLevelsEnumPipe } from '../shared/log-levels-enum.pipe';
import { isLogRetentionUsed, LOG_RETENTIONS } from '../shared/log-retention';
import { ModalService } from '../shared/modal.service';
import { NotificationService } from '../shared/notification.service';
import { pollMetrics } from '../shared/polling';
import { PortRedirectModalComponent } from '../shared/port-redirect-modal/port-redirect-modal.component';
import { ObservableState } from '../shared/save-button/save-button.component';
import { WindowService } from '../shared/window.service';
import { ImportConfigModalComponent } from './config-transfer/import-config-modal/import-config-modal.component';
import { EditEngineGeneralModalComponent } from './edit-engine-general-modal/edit-engine-general-modal.component';
import { EditEngineLoggerModalComponent } from './edit-engine-logger-modal/edit-engine-logger-modal.component';
import { EditEngineProxyModalComponent } from './edit-engine-proxy-modal/edit-engine-proxy-modal.component';
import { EditEngineWebServerModalComponent } from './edit-engine-web-server-modal/edit-engine-web-server-modal.component';
import { EngineMetricsComponent } from './engine-metrics/engine-metrics.component';

/** The values of a request, or the fallback when it fails (the error is already notified) */
function orFallback<T>(values: Observable<T>, fallback: T): Observable<T> {
  return values.pipe(catchError(() => of(fallback)));
}

/** The loggers of the engine, in the order they are displayed */
const LOGGERS = ['database', 'oia', 'file', 'loki', 'syslog', 'console'] as const;

@Component({
  selector: 'oi-engine-detail',
  imports: [
    TranslateDirective,
    AsyncPipe,
    LogLevelsEnumPipe,
    EngineMetricsComponent,
    RouterLink,
    NgbTooltip,
    TranslatePipe,
    NgTemplateOutlet,
    NgbDropdown,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    NgbDropdownButtonItem
  ],
  templateUrl: './engine-detail.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './engine-detail.component.scss'
})
export class EngineDetailComponent {
  private readonly engineService = inject(EngineService);
  private readonly windowService = inject(WindowService);
  private readonly notificationService = inject(NotificationService);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly modalService = inject(ModalService);
  private readonly configTransferService = inject(ConfigTransferService);
  private readonly certificateService = inject(CertificateService);
  private readonly scanModeService = inject(ScanModeService);
  private readonly transformerService = inject(TransformerService);

  private readonly engineSettingsResource = rxResource({ stream: () => this.engineService.getEngineSettings() });
  /** The engine settings, kept while they are reloaded after an edition */
  readonly engineSettings = computed(() => (this.engineSettingsResource.hasValue() ? this.engineSettingsResource.value() : undefined));
  readonly metrics = toSignal(
    pollMetrics(() => this.engineService.getEngineMetrics()),
    { initialValue: null }
  );
  // the page shows its settings even when what it sums up of the other pages cannot be loaded
  private readonly certificates = toSignal(orFallback(this.certificateService.list(), []), { initialValue: [] });
  /** The active certificates: the revoked ones stay in the store, but are not used any more */
  private readonly activeCertificates = computed(() => this.certificates().filter(certificate => certificate.status === 'active'));
  /** The registration with OIAnalytics, to show its status */
  readonly registration = toSignal(orFallback(this.engineService.getRegistrationSettings(), null), { initialValue: null });
  /** The number of active entries of the certificate store of each kind, the kinds without entry left out */
  readonly certificateCounts = computed(() => {
    const certificates = this.activeCertificates();
    return CERTIFICATE_DISPLAY_KINDS.map(kind => ({
      kind,
      count: certificates.filter(certificate => certificateDisplayKind(certificate) === kind).length
    })).filter(({ count }) => count > 0);
  });
  /** The host of OIAnalytics, once OIBus is (being) registered */
  readonly registeredHost = computed(() => {
    const registration = this.registration();
    return registration && registration.status !== 'NOT_REGISTERED' ? registration.host : null;
  });
  readonly certificateTotal = computed(() => this.activeCertificates().length);
  readonly revokedCertificates = computed(() => this.certificates().length - this.activeCertificates().length);
  /** The number of certificates in use which expire soon or have expired */
  readonly certificatesToRenew = computed(() => this.certificates().filter(needsRenewal).length);
  /** The certification authorities the standard validation trusts, reloaded with the settings which choose them */
  private readonly certificateAuthoritiesResource = rxResource({
    params: () => this.engineSettings(),
    stream: () => orFallback(this.engineService.getCertificateAuthorities(), null)
  });
  readonly certificateAuthorities = computed(() =>
    this.certificateAuthoritiesResource.hasValue() ? this.certificateAuthoritiesResource.value() : null
  );
  /** The security warnings of the servers, reloaded with the settings: they tell what the web server serves */
  private readonly securityWarnings = rxResource({
    params: () => this.engineSettings(),
    stream: () => orFallback(this.engineService.getSecurityWarnings(), [])
  });
  /**
   * Whether the web server sends Strict-Transport-Security once enabled: only while it serves HTTPS with a certificate which
   * is not self-signed (not while it falls back to HTTP either)
   */
  readonly strictTransportSecurity = computed((): 'sent' | 'not-sent' | null => {
    if (!this.engineSettings()?.webServer.strictTransportSecurity) return null;
    const warnings = this.securityWarnings.hasValue() ? this.securityWarnings.value() : [];
    return warnings.some(({ warning }) => warning === 'web-server-self-signed' || warning === 'web-server-http') ? 'not-sent' : 'sent';
  });
  /** The name of the certificate of the store the web server serves HTTPS with */
  readonly httpsCertificate = computed(() => this.certificateName(this.engineSettings()?.webServer.https));
  /** The name of the certificate of the store the proxy server serves HTTPS with */
  readonly proxyHttpsCertificate = computed(() => this.certificateName(this.engineSettings()?.proxyServer.https));
  /** Whether the proxy server is enabled without authentication, as before it was required */
  readonly proxyAnonymous = computed(() => {
    const proxy = this.engineSettings()?.proxyServer;
    return !!proxy?.enabled && !proxy.username;
  });
  /** Whether the enabled proxy server forwards requests to every host (`*`) */
  readonly proxyEveryDestination = computed(() => {
    const proxy = this.engineSettings()?.proxyServer;
    return !!proxy?.enabled && proxy.allowedDestinations.some(destination => destination.host === ANY_DESTINATION_HOST);
  });
  /** The number of scan modes, the subscription scan mode left out (as on their page) */
  readonly scanModeCount = toSignal(
    orFallback(this.scanModeService.list().pipe(map(scanModes => scanModes.filter(scanMode => scanMode.id !== 'subscription').length)), 0),
    { initialValue: 0 }
  );
  /** The number of custom transformers (the standard ones are not configured) */
  readonly transformerCount = toSignal(
    orFallback(
      this.transformerService.list().pipe(map(transformers => transformers.filter(transformer => transformer.type === 'custom').length)),
      0
    ),
    { initialValue: 0 }
  );
  /** The loggers which log something, the silent ones left out */
  readonly activeLoggers = computed(() => {
    const logger = this.engineSettings()?.logger;
    if (!logger) {
      return [];
    }
    return LOGGERS.map(key => ({ key, level: logger[key].level })).filter(({ level }) => level !== 'silent');
  });
  /** The retention of the levels OIBus keeps logs of */
  readonly logRetention = computed(() => {
    const database = this.engineSettings()?.logger.database;
    if (!database) {
      return [];
    }
    return LOG_RETENTIONS.filter(retention => isLogRetentionUsed(retention, database.level)).map(retention => ({
      retention,
      days: database.retention[retention]
    }));
  });
  readonly restarting = new ObservableState();
  readonly exporting = new ObservableState();
  readonly dumpingMemory = new ObservableState();
  /** Whether an action of the advanced actions menu runs: its toggle shows a spinner */
  readonly actionPending = toSignal(
    combineLatest([this.restarting.isPending, this.exporting.isPending, this.dumpingMemory.isPending]).pipe(
      map(pendings => pendings.some(pending => pending))
    ),
    { initialValue: false }
  );

  /** The name of the certificate of the store HTTPS is served with, null without HTTPS */
  private certificateName(https: WebServerHttpsSettings | undefined): string | null {
    if (!https?.enabled) {
      return null;
    }
    return this.certificates().find(certificate => certificate.id === https.certificateId)?.name ?? https.certificateId;
  }

  openGeneralModal() {
    const modal = this.modalService.open(EditEngineGeneralModalComponent);
    modal.componentInstance.initialize(this.engineSettings()!);
    modal.result.subscribe(() => this.engineSettingsResource.reload());
  }

  /**
   * Open a modal to view the audit history of an engine settings section
   */
  showAudit(section: Extract<AuditEntityType, 'engine_general' | 'engine_web_server' | 'engine_proxy_server' | 'engine_logging'>) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare(section, this.engineSettings()!.id);
  }

  authTokenDurationLabelKey(duration: AuthTokenDuration): string {
    return `engine.web-server-settings.auth-token-duration-options.${duration}`;
  }

  openWebServerModal() {
    const modal = this.modalService.open(EditEngineWebServerModalComponent, { size: 'lg' });
    modal.componentInstance.initialize(this.engineSettings()!);
    modal.result.subscribe(() => this.engineSettingsResource.reload());
  }

  openProxyModal() {
    const modal = this.modalService.open(EditEngineProxyModalComponent, { size: 'lg' });
    modal.componentInstance.initialize(this.engineSettings()!);
    modal.result.subscribe(() => this.engineSettingsResource.reload());
  }

  openLoggerModal() {
    const modal = this.modalService.open(EditEngineLoggerModalComponent, { size: 'lg' });
    modal.componentInstance.initialize(this.engineSettings()!);
    modal.result.subscribe(() => this.engineSettingsResource.reload());
  }

  restart() {
    this.confirmationService
      .confirm({
        messageKey: 'engine.confirm-restart'
      })
      .pipe(
        switchMap(() => {
          return this.engineService.restart().pipe(this.restarting.pendingUntilFinalization());
        })
      )
      .subscribe(() => {
        this.notificationService.success('engine.restart-complete');
      });
  }

  dumpMemory() {
    this.confirmationService
      .confirm({
        titleKey: 'engine.confirm-memory-dump-title',
        messageKey: 'engine.confirm-memory-dump'
      })
      .pipe(switchMap(() => this.engineService.dumpMemory().pipe(this.dumpingMemory.pendingUntilFinalization())))
      .subscribe(result => {
        this.notificationService.success('engine.memory-dump-complete', { filename: result.filename });
      });
  }

  exportConfig() {
    this.configTransferService
      .export()
      .pipe(this.exporting.pendingUntilFinalization())
      .subscribe({
        error: (message: string) => this.notificationService.errorMessage(message)
      });
  }

  openImportConfigModal() {
    const modalRef = this.modalService.open(ImportConfigModalComponent, {
      size: 'xl',
      scrollable: true,
      beforeDismiss: async () => {
        const component: ImportConfigModalComponent = modalRef.componentInstance;
        const canDismissResult = component.canDismiss();
        const canDismiss = typeof canDismissResult === 'boolean' ? canDismissResult : await firstValueFrom(canDismissResult);
        const result = component.result();
        if (canDismiss && result) {
          // A successful import was already showing when the user dismissed via Escape or the
          // backdrop instead of clicking "Close and reload": `modalRef.result` below only reloads
          // on an explicit close(), and a dismissal never reaches it (see ModalService), so without
          // this the backend would have already wiped and recreated the configuration while the SPA
          // keeps displaying stale pre-import data until the user thinks to refresh manually.
          this.refreshAfterImport(result);
        }
        return canDismiss;
      }
    });
    modalRef.result.subscribe((result: ConfigImportResponseDTO) => this.refreshAfterImport(result));
  }

  /**
   * The import wipes and recreates most of the local configuration; a full reload is the safest way to
   * refresh every affected part of the app (scan modes, certificates, ip filters, transformers,
   * connectors, ...) rather than granularly refreshing each of them. When the import changed the web
   * server port or protocol, OIBus is only reachable with them once restarted, so the app redirects there
   * instead (after the same countdown as when the port is edited directly).
   */
  private refreshAfterImport(result: ConfigImportResponseDTO) {
    if (result.newPort && result.newProtocol) {
      const redirectModal = this.modalService.open(PortRedirectModalComponent, { backdrop: 'static', keyboard: false });
      redirectModal.componentInstance.initialize(result.newPort, result.newProtocol);
    } else {
      this.windowService.reload();
    }
  }
}

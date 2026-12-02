import { ChangeDetectionStrategy, Component, computed, inject, Signal, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';

import { ScanModeService } from '../../../services/scan-mode.service';
import { ActivationWindowSummaryPipe } from '../../../shared/activation-window-summary';
import { AuditInfoComponent } from '../../../shared/audit-info/audit-info.component';
import { DatetimePipe } from '../../../shared/datetime.pipe';
import { isScanModeWindowExpired, ScanModeSchedulePipe } from '../../../shared/scan-mode-schedule.pipe';
import { LoadedUsages } from '../../../shared/usages/usage';
import { UsageListComponent } from '../../../shared/usages/usage-list.component';
import { DisplayedExecution, executionFormat } from '../scan-mode-executions';

/**
 * Everything about a scan mode: its schedule (and what a cron expression means), its activation window, its next
 * executions, what uses it, who created and updated it. Closed (rather than dismissed) to edit it.
 */
@Component({
  selector: 'oib-scan-mode-detail-modal',
  templateUrl: './scan-mode-detail-modal.component.html',
  styleUrl: './scan-mode-detail-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslateDirective,
    TranslatePipe,
    DatetimePipe,
    ScanModeSchedulePipe,
    ActivationWindowSummaryPipe,
    UsageListComponent,
    AuditInfoComponent
  ]
})
export class ScanModeDetailModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly scanModeService = inject(ScanModeService);

  readonly scanMode = signal<ScanModeDTO | null>(null);
  /** What uses the scan mode, as the list loads it */
  readonly usages = signal<Signal<LoadedUsages>>(signal({ usages: null, unavailable: false }));
  /** The next executions of the scan mode as the list refreshes them, null while they are loaded */
  readonly nextExecutions = signal<Signal<ReadonlyArray<DisplayedExecution> | null>>(signal(null));
  readonly executionFormat = executionFormat;

  /** What the cron expression means, for a cron scan mode */
  private readonly cronResource = rxResource({
    params: () => {
      const scanMode = this.scanMode();
      return scanMode?.type === 'cron' && scanMode.cron ? scanMode.cron : undefined;
    },
    stream: ({ params }) => this.scanModeService.verifyCron(params)
  });
  readonly cronMeaning = computed(() => (this.cronResource.hasValue() ? this.cronResource.value().humanReadableForm : ''));

  readonly isWindowExpired = isScanModeWindowExpired;

  /**
   * @param usages what uses the scan mode, followed while the modal is open (it can be opened before they are loaded)
   * @param nextExecutions the next executions, followed while the modal is open, null while they are loaded
   */
  prepare(scanMode: ScanModeDTO, usages: Signal<LoadedUsages>, nextExecutions: Signal<ReadonlyArray<DisplayedExecution> | null>) {
    this.scanMode.set(scanMode);
    this.usages.set(usages);
    this.nextExecutions.set(nextExecutions);
  }

  edit() {
    this.modal.close();
  }

  close() {
    this.modal.dismiss();
  }
}

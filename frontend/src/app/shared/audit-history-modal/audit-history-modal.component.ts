import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { NgbActiveModal, NgbDropdownModule, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { AuditEntityType } from '@oibus/shared/domain/audit.model';
import { AuditLogDTO } from '@oibus/shared/internal/audit.model';

import { AuditService } from '../../services/audit.service';
import { AuditDiffComponent } from '../audit-diff/audit-diff.component';
import { AuditJsonDiffComponent } from '../audit-diff/audit-json-diff.component';
import { AuditJsonSideBySideComponent } from '../audit-diff/audit-json-side-by-side.component';
import { AuditUserPipe } from '../audit-user.pipe';
import { DatetimePipe } from '../datetime.pipe';
import { EmptyStateComponent } from '../empty-state/empty-state.component';
import { SkeletonComponent } from '../skeleton/skeleton.component';

export type AuditDiffMode = 'table' | 'json-diff' | 'json-side-by-side';

/**
 * Modal displaying the full audit history (create/update/delete trail) of a single entity.
 */
@Component({
  selector: 'oi-audit-history-modal',
  templateUrl: './audit-history-modal.component.html',
  styleUrl: './audit-history-modal.component.scss',
  imports: [
    TranslateDirective,
    TranslatePipe,
    DatetimePipe,
    SkeletonComponent,
    AuditDiffComponent,
    AuditJsonDiffComponent,
    AuditJsonSideBySideComponent,
    NgbTooltip,
    NgbDropdownModule,
    AuditUserPipe,
    EmptyStateComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuditHistoryModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly auditService = inject(AuditService);

  readonly history = signal<Array<AuditLogDTO>>([]);
  readonly loading = signal(true);
  readonly expandedRowId = signal<string | null>(null);
  readonly mode = signal<AuditDiffMode>('json-diff');

  readonly modes: Array<AuditDiffMode> = ['json-diff', 'json-side-by-side', 'table'];
  readonly modeIcons: Record<AuditDiffMode, string> = {
    table: 'fa-table',
    'json-diff': 'fa-code',
    'json-side-by-side': 'fa-columns'
  };

  prepare(entityType: AuditEntityType, entityId: string): void {
    this.auditService.getHistory(entityType, entityId).subscribe(history => {
      this.history.set(history);
      this.loading.set(false);
    });
  }

  toggleRow(id: string): void {
    this.expandedRowId.set(this.expandedRowId() === id ? null : id);
  }

  changeMode(mode: AuditDiffMode): void {
    this.mode.set(mode);
  }

  close(): void {
    this.modal.close();
  }
}

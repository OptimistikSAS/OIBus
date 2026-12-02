import { ChangeDetectionStrategy, Component, inject, Signal, signal } from '@angular/core';

import { NgbActiveModal, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { CustomTransformerDTO } from '@oibus/shared/api/transformer.model';

import { AuditInfoComponent } from '../../../shared/audit-info/audit-info.component';
import { ClipboardCopyDirective } from '../../../shared/clipboard-copy-directive';
import { OibusInputDataTypeEnumPipe } from '../../../shared/oibus-input-data-type-enum.pipe';
import { OibusOutputDataTypeEnumPipe } from '../../../shared/oibus-output-data-type-enum.pipe';
import { OIBusTransformerLanguageEnumPipe } from '../../../shared/oibus-transformer-language-enum.pipe';
import { LoadedUsages } from '../../../shared/usages/usage';
import { UsageListComponent } from '../../../shared/usages/usage-list.component';

/**
 * Everything about a custom transformer: what it transforms into what, its code and options, what uses it, who
 * created and updated it. Closed (rather than dismissed) to edit it.
 */
@Component({
  selector: 'oib-transformer-detail-modal',
  templateUrl: './transformer-detail-modal.component.html',
  styleUrl: './transformer-detail-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslateDirective,
    TranslatePipe,
    ClipboardCopyDirective,
    NgbTooltip,
    OibusInputDataTypeEnumPipe,
    OibusOutputDataTypeEnumPipe,
    OIBusTransformerLanguageEnumPipe,
    UsageListComponent,
    AuditInfoComponent
  ]
})
export class TransformerDetailModalComponent {
  private readonly modal = inject(NgbActiveModal);

  readonly transformer = signal<CustomTransformerDTO | null>(null);
  /** What uses the transformer, as the list loads it */
  readonly usages = signal<Signal<LoadedUsages>>(signal({ usages: null, unavailable: false }));

  /** @param usages what uses the transformer, followed while the modal is open (it can be opened before they are loaded) */
  prepare(transformer: CustomTransformerDTO, usages: Signal<LoadedUsages>) {
    this.transformer.set(transformer);
    this.usages.set(usages);
  }

  edit() {
    this.modal.close();
  }

  close() {
    this.modal.dismiss();
  }
}

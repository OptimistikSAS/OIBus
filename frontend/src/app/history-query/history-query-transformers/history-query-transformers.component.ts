import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input, linkedSignal, output } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom, of, switchMap } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { HistoryQueryDTO, HistoryQueryItemCommandDTO } from '@oibus/shared/api/history-query.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ItemLightDTO } from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions, TransformerDTO } from '@oibus/shared/api/transformer.model';
import { NorthConnectorManifest } from '@oibus/shared/connector/north-manifest.model';
import { OIBusSouthType } from '@oibus/shared/connector/south-manifest.model';

import { HistoryQueryService } from '../../services/history-query.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { BoxComponent, BoxTitleDirective } from '../../shared/box/box.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { DocsUrlService } from '../../shared/docs-url.service';
import { Modal, ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { OibHelpComponent } from '../../shared/oib-help/oib-help.component';
import { ResizableColumnsDirective } from '../../shared/resizable-columns.directive';
import { EditHistoryQueryTransformerModalComponent } from './edit-history-query-transformer-modal/edit-history-query-transformer-modal.component';

@Component({
  selector: 'oib-history-query-transformers',
  imports: [
    ResizableColumnsDirective,
    NgTemplateOutlet,
    TranslateDirective,
    BoxComponent,
    ReactiveFormsModule,
    TranslatePipe,
    BoxTitleDirective,
    OibHelpComponent,
    NgbTooltip
  ],
  templateUrl: './history-query-transformers.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './history-query-transformers.component.scss'
})
export class HistoryQueryTransformersComponent {
  private readonly confirmationService = inject(ConfirmationService);
  private readonly notificationService = inject(NotificationService);
  private readonly modalService = inject(ModalService);
  private readonly historyQueryService = inject(HistoryQueryService);
  private readonly translateService = inject(TranslateService);
  private readonly docsUrlService = inject(DocsUrlService);

  readonly helpUrl = this.docsUrlService.resolve('guide/north-connectors/common-settings#transformers');

  readonly historyQuery = input<HistoryQueryDTO | null>(null);

  readonly inMemoryTransformersWithOptions = output<Array<HistoryTransformerDTOWithOptions> | null>();
  readonly saveChangesDirectly = input<boolean>(false);
  /** A box with its own title, or a section of the page, under a section title (on the edit pages) */
  readonly layout = input<'box' | 'section'>('box');

  readonly northManifest = input.required<NorthConnectorManifest>();
  readonly certificates = input.required<Array<CertificateDTO>>();
  readonly scanModes = input.required<Array<ScanModeDTO>>();
  readonly transformers = input.required<Array<TransformerDTO>>();
  readonly transformersFromNorth = input<Array<HistoryTransformerDTOWithOptions>>([]);
  readonly southType = input.required<OIBusSouthType>();
  readonly items = input<Array<HistoryQueryItemCommandDTO>>([]);

  // The displayed transformers: those of the history query when editing, kept in sync with the inputs
  readonly transformersWithOptions = linkedSignal<Array<HistoryTransformerDTOWithOptions>>(() => {
    const historyQuery = this.historyQuery();
    return historyQuery ? [...historyQuery.northTransformers] : [...this.transformersFromNorth()];
  });

  addTransformer(e: Event) {
    e.preventDefault();
    const modalRef = this.modalService.open(EditHistoryQueryTransformerModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const component: EditHistoryQueryTransformerModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component: EditHistoryQueryTransformerModalComponent = modalRef.componentInstance;
    component.directSave.set(this.saveChangesDirectly());

    component.prepareForCreation(
      this.southType(),
      this.scanModes(),
      this.certificates(),
      this.transformers(),
      this.northManifest().types,
      this.items().length > 0
        ? this.items().map(item => ({ id: item.id, name: item.name, enabled: item.enabled }) as ItemLightDTO)
        : this.historyQuery()?.items || [],
      this.historyQuery()?.id ?? null
    );
    this.refreshAfterAddModalClosed(modalRef);
  }

  private refreshAfterAddModalClosed(modalRef: Modal<EditHistoryQueryTransformerModalComponent>) {
    modalRef.result
      .pipe(
        switchMap((transformer: HistoryTransformerDTOWithOptions) => {
          const historyQuery = this.historyQuery();
          if (historyQuery && this.saveChangesDirectly()) {
            transformer.id = ''; // remove temp_ id when creating directly
            return this.historyQueryService.addOrEditTransformer(historyQuery.id, transformer).pipe(switchMap(() => of(transformer)));
          }
          this.transformersWithOptions.update(transformersWithOptions => [...transformersWithOptions, transformer]);
          return of(transformer);
        })
      )
      .subscribe(() => {
        if (this.saveChangesDirectly()) {
          this.notificationService.success('history-query.transformers.added');
        }
        this.inMemoryTransformersWithOptions.emit(this.transformersWithOptions());
      });
  }

  editTransformer(transformer: HistoryTransformerDTOWithOptions) {
    const modalRef = this.modalService.open(EditHistoryQueryTransformerModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const component: EditHistoryQueryTransformerModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component: EditHistoryQueryTransformerModalComponent = modalRef.componentInstance;
    component.directSave.set(this.saveChangesDirectly());

    component.prepareForEdition(
      this.southType(),
      this.scanModes(),
      this.certificates(),
      this.transformers(),
      this.northManifest().types,
      this.items().length > 0
        ? this.items().map(item => ({ id: item.id, name: item.name, enabled: item.enabled }) as ItemLightDTO)
        : this.historyQuery()?.items || [],
      transformer,
      this.historyQuery()?.id ?? null
    );
    this.refreshAfterEditModalClosed(modalRef, transformer);
  }

  private refreshAfterEditModalClosed(
    modalRef: Modal<EditHistoryQueryTransformerModalComponent>,
    oldTransformer: HistoryTransformerDTOWithOptions
  ) {
    modalRef.result
      .pipe(
        switchMap((transformer: HistoryTransformerDTOWithOptions) => {
          const historyQuery = this.historyQuery();
          if (historyQuery && this.saveChangesDirectly()) {
            return this.historyQueryService.addOrEditTransformer(historyQuery.id, transformer).pipe(switchMap(() => of(transformer)));
          }
          this.transformersWithOptions.update(transformersWithOptions => [
            ...transformersWithOptions.filter(element => element.id !== oldTransformer.id),
            transformer
          ]);
          return of(transformer);
        })
      )
      .subscribe(() => {
        if (this.saveChangesDirectly()) {
          this.notificationService.success('history-query.transformers.edited');
        }
        this.inMemoryTransformersWithOptions.emit(this.transformersWithOptions());
      });
  }

  deleteTransformer(transformer: HistoryTransformerDTOWithOptions) {
    this.confirmationService
      .confirm({
        messageKey: `history-query.transformers.confirm-deletion`,
        danger: true
      })
      .pipe(
        switchMap(() => {
          if (this.saveChangesDirectly()) {
            this.transformersWithOptions.update(transformersWithOptions =>
              transformersWithOptions.filter(element => element.id !== transformer.id)
            );
            return this.historyQueryService.removeTransformer(this.historyQuery()!.id, transformer.id);
          } else {
            this.transformersWithOptions.update(transformersWithOptions =>
              transformersWithOptions.filter(element => {
                return element.id !== transformer.id;
              })
            );
          }
          return of(null);
        })
      )
      .subscribe(() => {
        if (this.saveChangesDirectly()) {
          this.notificationService.success('history-query.transformers.removed');
        }
        this.inMemoryTransformersWithOptions.emit(this.transformersWithOptions());
      });
  }

  /**
   * Open a modal to view the audit history of a transformer of the history query
   */
  showAudit(transformer: HistoryTransformerDTOWithOptions) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('history_query_transformer', transformer.id);
  }

  getHistorySourceItemLabel(transformer: HistoryTransformerDTOWithOptions): string | null {
    const count = transformer.items.length;
    if (count === 0) return null;
    if (count === 1) return transformer.items[0].name;
    return this.translateService.instant('configuration.oibus.manifest.transformers.several-items-selected', {
      numberOfItems: count
    });
  }

  getHistorySourceTooltip(transformer: HistoryTransformerDTOWithOptions): string | null {
    const { items } = transformer;
    if (items.length === 0) return null;
    if (items.length === 1) return items[0].name;
    const names = items
      .slice(0, 5)
      .map(i => i.name)
      .join('\n');
    return items.length > 5
      ? `${names}\n${this.translateService.instant('configuration.oibus.manifest.transformers.tooltip-overflow', { count: items.length - 5 })}`
      : names;
  }
}

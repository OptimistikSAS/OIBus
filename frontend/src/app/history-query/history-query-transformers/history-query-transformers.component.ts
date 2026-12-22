import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal, viewChild } from '@angular/core';

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { switchMap } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { HistoryQueryDTO, HistoryQueryItemCommandDTO } from '@oibus/shared/api/history-query.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ItemLightDTO, SouthConnectorLightDTO } from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions, TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { NorthConnectorManifest } from '@oibus/shared/connector/north-manifest.model';
import { OIBusSouthType } from '@oibus/shared/connector/south-manifest.model';

import { transformerName } from '../../north/north-summary';
import {
  EditorHistorySource,
  NorthTransformerEditorComponent,
  TransformerEditorSetup,
  TransformerSourcePreset
} from '../../north/north-transformers/north-transformer-editor/north-transformer-editor.component';
import { addOrMergeTransformer, isNewTransformer, unusedTransformerIds } from '../../north/north-transformers/transformer-routing';
import { HistoryQueryService } from '../../services/history-query.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { DocsUrlService } from '../../shared/docs-url.service';
import { ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';

/** A transformer of the history query: all its items, or some of them */
export interface HistoryRule {
  /** The transformer, its history query as its south (as the engine runs it) */
  transformer: TransformerDTOWithOptions;
  kind: 'all' | 'items';
  /** The items handled, `null` for all the items */
  target: string | null;
  /** Whether it is never used, another transformer applying first */
  unused: boolean;
}

/** The id of the transformer being added */
export const NEW_HISTORY_RULE = '\0new';

/** How many items are listed by name in a transformer handling items, the others being counted */
const LISTED_ITEMS = 3;

const NO_USER = { id: '', friendlyName: '' };

/**
 * The transformers of a history query: the one for all its items first, each one opening the editor of the transformers of
 * the North under it. On the detail page, each change is saved right away; on the edit page, it is kept with the history
 * query.
 */
@Component({
  selector: 'oi-history-query-transformers',
  imports: [TranslateDirective, TranslatePipe, OiHelpComponent, NorthTransformerEditorComponent],
  templateUrl: './history-query-transformers.component.html',
  styleUrl: '../../north/north-transformers/north-source-modal/north-source-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HistoryQueryTransformersComponent {
  private readonly confirmationService = inject(ConfirmationService);
  private readonly notificationService = inject(NotificationService);
  private readonly modalService = inject(ModalService);
  private readonly historyQueryService = inject(HistoryQueryService);
  private readonly translateService = inject(TranslateService);
  private readonly docsUrlService = inject(DocsUrlService);

  readonly helpUrl = this.docsUrlService.resolve('guide/north-connectors/common-settings#transformers');
  readonly newRule = NEW_HISTORY_RULE;

  readonly historyQuery = input<HistoryQueryDTO | null>(null);
  readonly inMemoryTransformersWithOptions = output<Array<HistoryTransformerDTOWithOptions> | null>();
  readonly saveChangesDirectly = input<boolean>(false);
  readonly northManifest = input.required<NorthConnectorManifest>();
  readonly certificates = input.required<Array<CertificateDTO>>();
  readonly scanModes = input.required<Array<ScanModeDTO>>();
  readonly transformers = input.required<Array<TransformerDTO>>();
  /** The transformers of a new history query (e.g. copied from a North connector) */
  readonly transformersFromNorth = input<Array<HistoryTransformerDTOWithOptions>>([]);
  readonly southType = input.required<OIBusSouthType>();
  /**
   * The items of the history query being edited, even none once all are deleted: `null` where the history query is not
   * edited (its page), its saved items being chosen from
   */
  readonly items = input<Array<HistoryQueryItemCommandDTO> | null>(null);

  /** The transformers of the history query, its history query as their south */
  readonly rules = linkedSignal<Array<TransformerDTOWithOptions>>(() => {
    const historyQuery = this.historyQuery();
    const transformers = historyQuery ? historyQuery.northTransformers : this.transformersFromNorth();
    return transformers.map(transformer => this.toSouthTransformer(transformer));
  });
  /** The transformer edited: its id, `NEW_HISTORY_RULE` for one being added, `null` when none is */
  readonly openId = signal<string | null>(null);
  readonly editorSetup = signal<TransformerEditorSetup | null>(null);
  private readonly editor = viewChild(NorthTransformerEditorComponent);

  /** The history query, as the south of its transformers */
  readonly south = computed<SouthConnectorLightDTO>(() => {
    const historyQuery = this.historyQuery();
    return {
      id: historyQuery?.id ?? '',
      name: historyQuery?.name ?? this.translateService.instant('history-query.transformers.this-history-query'),
      type: this.southType(),
      description: historyQuery?.description ?? '',
      enabled: true,
      createdBy: historyQuery?.createdBy ?? NO_USER,
      updatedBy: historyQuery?.updatedBy ?? NO_USER,
      createdAt: historyQuery?.createdAt ?? '',
      updatedAt: historyQuery?.updatedAt ?? ''
    };
  });

  /** The items the transformers can be chosen for */
  private readonly selectableItems = computed<Array<ItemLightDTO>>(() => {
    const items = this.items();
    if (!items) return this.historyQuery()?.items ?? [];
    return items
      .filter(item => !!item.id)
      .map(item => ({
        id: item.id!,
        name: item.name,
        enabled: item.enabled,
        createdBy: NO_USER,
        updatedBy: NO_USER,
        createdAt: '',
        updatedAt: ''
      }));
  });

  readonly sortedRules = computed<Array<HistoryRule>>(() => {
    const unused = unusedTransformerIds(this.rules());
    return this.rules()
      .map(transformer => this.toRule(transformer, unused))
      .sort((rule1, rule2) => (rule1.kind === rule2.kind ? 0 : rule1.kind === 'all' ? -1 : 1));
  });
  /** Whether a transformer handles all the items */
  readonly allItemsHandled = computed(() => this.sortedRules().some(rule => rule.kind === 'all'));

  name(transformer: TransformerDTOWithOptions): string {
    return transformerName(transformer.transformer, this.translateService);
  }

  isOpen(rule: HistoryRule): boolean {
    return this.openId() === rule.transformer.id;
  }

  /** Opens the editor of a transformer, or closes it, once the one open is applied */
  toggle(rule: HistoryRule) {
    const open = this.isOpen(rule);
    if (!this.leaveEditor()) return;
    if (!open) this.openEditor(rule.transformer.id, rule.transformer, null);
  }

  /** Adds a transformer for all the items */
  addForAllItems() {
    this.add({ dataSourceType: 'south', south: this.south() });
  }

  /** Adds a transformer for some of the items, chosen first */
  addException() {
    this.add({ dataSourceType: 'south', south: this.south(), selection: 'items' });
  }

  /** Applies the transformer edited: saved right away on the detail page */
  apply(transformer: TransformerDTOWithOptions) {
    const isNew = this.openId() === NEW_HISTORY_RULE;
    const rules = isNew
      ? addOrMergeTransformer(this.rules(), transformer)
      : this.rules().map(rule => (rule.id === transformer.id ? transformer : rule));
    this.closeEditor();
    // the transformer saved: a new one, or the one its items were added to
    const saved = rules.find(rule => rule.id === transformer.id) ?? rules.find(rule => !this.rules().includes(rule))!;
    const historyQuery = this.historyQuery();
    if (historyQuery && this.saveChangesDirectly()) {
      const command = this.toHistoryTransformer(saved);
      this.historyQueryService
        .addOrEditTransformer(historyQuery.id, isNewTransformer(saved) ? { ...command, id: '' } : command)
        .subscribe(() => {
          this.notificationService.success('history-query.transformers.saved');
          this.inMemoryTransformersWithOptions.emit(null);
        });
      return;
    }
    this.rules.set(rules);
    this.emitInMemory();
  }

  closeEditor() {
    this.openId.set(null);
    this.editorSetup.set(null);
  }

  /** Removes a transformer: right away, once confirmed, on the detail page */
  remove(transformer: TransformerDTOWithOptions) {
    if (this.openId() === transformer.id) this.closeEditor();
    const historyQuery = this.historyQuery();
    if (historyQuery && this.saveChangesDirectly()) {
      this.confirmationService
        .confirm({ messageKey: 'history-query.transformers.confirm-deletion', danger: true })
        .pipe(switchMap(() => this.historyQueryService.removeTransformer(historyQuery.id, transformer.id)))
        .subscribe(() => {
          this.notificationService.success('history-query.transformers.removed');
          this.inMemoryTransformersWithOptions.emit(null);
        });
      return;
    }
    this.rules.update(rules => rules.filter(rule => rule.id !== transformer.id));
    this.emitInMemory();
  }

  canAudit(transformer: TransformerDTOWithOptions): boolean {
    return this.saveChangesDirectly() && !isNewTransformer(transformer);
  }

  showAudit(transformer: TransformerDTOWithOptions) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('history_query_transformer', transformer.id);
  }

  private add(preset: TransformerSourcePreset) {
    if (!this.leaveEditor()) return;
    this.openEditor(NEW_HISTORY_RULE, null, preset);
  }

  /**
   * Closes the editor of a transformer: whether there was none, or it could be closed. A transformer edited is applied from
   * any of its steps, unless it was left unchanged. A new one is applied from its transformer step only, where its
   * transformer is chosen: from its data step, it goes on to it. Otherwise, it stays open to show what to fix.
   */
  private leaveEditor(): boolean {
    const editor = this.editor();
    if (!editor) return true;
    if (editor.mode() === 'edit' && !editor.isDirty()) {
      this.closeEditor();
      return true;
    }
    if (editor.mode() === 'create' && editor.step() === 'data') {
      editor.save();
      return false;
    }
    return editor.apply();
  }

  private openEditor(id: string, edited: TransformerDTOWithOptions | null, preset: TransformerSourcePreset | null) {
    const history: EditorHistorySource = { south: this.south(), items: this.selectableItems(), saved: !!this.historyQuery() };
    this.editorSetup.set({
      southConnectors: [],
      scanModes: this.scanModes(),
      certificates: this.certificates(),
      transformers: this.transformers(),
      supportedOutputTypes: this.northManifest().types,
      existingTransformers: this.rules(),
      edited,
      preset,
      history
    });
    this.openId.set(id);
  }

  private emitInMemory() {
    this.inMemoryTransformersWithOptions.emit(this.rules().map(rule => this.toHistoryTransformer(rule)));
  }

  private toRule(transformer: TransformerDTOWithOptions, unused: Set<string>): HistoryRule {
    const items = transformer.source.type === 'south' ? transformer.source.items : [];
    return {
      transformer,
      kind: items.length ? 'items' : 'all',
      target: items.length ? this.itemNames(items) : null,
      unused: unused.has(transformer.id)
    };
  }

  private toSouthTransformer(transformer: HistoryTransformerDTOWithOptions): TransformerDTOWithOptions {
    return {
      id: transformer.id,
      transformer: transformer.transformer,
      options: transformer.options,
      retrieveSecretsFromTransformer: transformer.retrieveSecretsFromTransformer,
      source: { type: 'south', south: this.south(), items: transformer.items, excludedItems: [] }
    };
  }

  private toHistoryTransformer(transformer: TransformerDTOWithOptions): HistoryTransformerDTOWithOptions {
    return {
      id: transformer.id,
      transformer: transformer.transformer,
      options: transformer.options,
      retrieveSecretsFromTransformer: transformer.retrieveSecretsFromTransformer,
      items: transformer.source.type === 'south' ? transformer.source.items : []
    };
  }

  /** The names of the items of a transformer: the first ones, the others counted */
  private itemNames(items: Array<ItemLightDTO>): string {
    const names = items
      .slice(0, LISTED_ITEMS)
      .map(item => item.name)
      .join(', ');
    return items.length > LISTED_ITEMS
      ? `${names} ${this.translateService.instant('north.transformers.source-modal.more-items', { count: items.length - LISTED_ITEMS })}`
      : names;
  }
}

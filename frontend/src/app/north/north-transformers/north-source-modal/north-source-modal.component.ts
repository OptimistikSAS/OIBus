import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Observable } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ItemLightDTO, SouthConnectorDTO, SouthConnectorLightDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { DataSourceType } from '@oibus/shared/domain/transformer.model';

import { SouthConnectorService } from '../../../services/south-connector.service';
import { AuditHistoryModalComponent } from '../../../shared/audit-history-modal/audit-history-modal.component';
import { ModalService } from '../../../shared/modal.service';
import { OIBusSouthTypeEnumPipe } from '../../../shared/oibus-south-type-enum.pipe';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { transformerName } from '../../north-summary';
import { ItemAction, NorthSouthTransformersComponent } from '../north-south-transformers/north-south-transformers.component';
import {
  NorthTransformerEditorComponent,
  TransformerEditorSetup,
  TransformerSourcePreset
} from '../north-transformer-editor/north-transformer-editor.component';
import {
  addOrMergeTransformer,
  applyTransformerChanges,
  isNewTransformer,
  resolveItemRouting,
  southTransformers,
  TransformerChanges,
  transformerChanges,
  unusedTransformerIds
} from '../transformer-routing';

/** What the modal of a source is opened with */
export interface NorthSourceContext {
  dataSourceType: DataSourceType;
  south: SouthConnectorLightDTO | null;
  /** All the transformers of the North */
  northTransformers: Array<TransformerDTOWithOptions>;
  southConnectors: Array<SouthConnectorLightDTO>;
  scanModes: Array<ScanModeDTO>;
  certificates: Array<CertificateDTO>;
  transformers: Array<TransformerDTO>;
  supportedOutputTypes: Array<string>;
  /** Whether the transformers are saved right away (the detail pages), so that their audit trail can show */
  directSave: boolean;
  /** Whether to open a new transformer for all the data of the source right away: a source not sent yet */
  send: boolean;
}

/** What a transformer of the source handles: all its data, a group, items or one data source of the OIBus API */
export type RuleKind = 'all' | 'group' | 'items' | 'data-source';

/** A transformer of the source, as listed */
export interface SourceRule {
  transformer: TransformerDTOWithOptions;
  kind: RuleKind;
  /** The group, the items or the data source handled; `null` for all the data */
  target: string | null;
  /** The items left out of it, each with the transformer it goes through instead (`null` when it is not sent) */
  leftOut: Array<{ item: ItemLightDTO; routedTo: TransformerDTOWithOptions | null }>;
  /** Whether it is never used, another transformer applying first */
  unused: boolean;
}

/** The id of the transformer being added */
export const NEW_RULE = '\0new';

/** How many items are listed by name in a transformer handling items, the others being counted */
const LISTED_ITEMS = 3;

const KIND_ORDER: Record<RuleKind, number> = { all: 0, group: 1, items: 2, 'data-source': 2 };

/**
 * The transformers of one source of a North: what of its data each handles, each one opening its editor under it, and the
 * items left out. Nothing is saved until the modal is: it closes with the changes (`TransformerChanges`).
 */
@Component({
  selector: 'oi-north-source-modal',
  templateUrl: './north-source-modal.component.html',
  styleUrls: ['./north-source-modal.component.scss', '../routing-rows.scss'],
  imports: [TranslateDirective, TranslatePipe, OIBusSouthTypeEnumPipe, NorthTransformerEditorComponent, NorthSouthTransformersComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class NorthSourceModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly modalService = inject(ModalService);
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly translateService = inject(TranslateService);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);

  readonly newRule = NEW_RULE;
  readonly context = signal<NorthSourceContext | null>(null);
  /** The transformers of the source when the modal opened */
  private readonly initialRules = signal<Array<TransformerDTOWithOptions>>([]);
  /** The transformers of the source, as changed */
  readonly rules = signal<Array<TransformerDTOWithOptions>>([]);
  /** The south of the source, with its groups and items */
  readonly southConnector = signal<SouthConnectorDTO | null>(null);
  /** The transformer edited: its id, `NEW_RULE` for one being added, `null` when none is */
  readonly openId = signal<string | null>(null);
  readonly editorSetup = signal<TransformerEditorSetup | null>(null);
  /** Whether every item of the south shows, with the transformer it goes through */
  readonly itemsShown = signal(false);
  private readonly editor = viewChild(NorthTransformerEditorComponent);

  readonly changes = computed<TransformerChanges>(() => transformerChanges(this.initialRules(), this.rules()));
  /** All the transformers of the North, those of the source as changed */
  readonly northTransformers = computed(() => applyTransformerChanges(this.context()?.northTransformers ?? [], this.changes()));

  /** The transformers never used, another one applying first */
  readonly unusedIds = computed(() => unusedTransformerIds(this.northTransformers()));

  readonly sourceName = computed(() => {
    const context = this.context();
    if (!context) return '';
    return context.south ? context.south.name : this.translateService.instant(`enums.oibus-data-source-type.${context.dataSourceType}`);
  });

  /** The transformers of the source, the one for all its data first */
  readonly sourceRules = computed<Array<SourceRule>>(() => {
    const unused = this.unusedIds();
    return this.rules()
      .map(transformer => this.toRule(transformer, unused))
      .sort((rule1, rule2) => KIND_ORDER[rule1.kind] - KIND_ORDER[rule2.kind]);
  });

  /** Whether the source was sent to the North when the modal opened */
  readonly wasSent = computed(() => this.initialRules().length > 0);
  /** Whether a transformer handles all the data of the source */
  readonly allDataHandled = computed(() => this.sourceRules().some(rule => rule.kind === 'all'));

  /** How many items of the south are sent, once its items are loaded */
  readonly coverage = computed<{ sent: number; total: number } | null>(() => {
    const southConnector = this.southConnector();
    if (!southConnector) return null;
    const transformers = this.northTransformers();
    const sent = southConnector.items.filter(item =>
      resolveItemRouting(transformers, southConnector.id, { id: item.id, groupId: item.group?.id ?? null })
    ).length;
    return { sent, total: southConnector.items.length };
  });

  prepare(context: NorthSourceContext) {
    this.context.set(context);
    const rules = this.sourceTransformers(context);
    this.initialRules.set(rules);
    this.rules.set(rules);
    if (context.south) {
      this.southConnectorService.findById(context.south.id).subscribe(southConnector => this.southConnector.set(southConnector));
    }
    if (context.send) {
      this.add({ dataSourceType: context.dataSourceType, south: context.south ?? undefined });
    }
  }

  name(transformer: TransformerDTOWithOptions): string {
    return transformerName(transformer.transformer, this.translateService);
  }

  /** The label of what a transformer handles */
  kindLabel(rule: SourceRule): string {
    if (rule.kind !== 'all') return this.translateService.instant(`north.transformers.source-modal.kind.${rule.kind}`);
    return this.translateService.instant(`north.transformers.source-modal.all.${this.context()!.dataSourceType}`);
  }

  isOpen(rule: SourceRule): boolean {
    return this.openId() === rule.transformer.id;
  }

  /** Opens the editor of a transformer, or closes it, once the one open is applied */
  toggle(rule: SourceRule) {
    const open = this.isOpen(rule);
    if (!this.leaveEditor()) return;
    if (!open) this.openEditor(rule.transformer.id, rule.transformer, null);
  }

  /** Opens the editor of a new transformer, once the one open is applied */
  add(preset: TransformerSourcePreset) {
    if (!this.leaveEditor()) return;
    // the editor opens in the list of the transformers
    this.itemsShown.set(false);
    this.openEditor(NEW_RULE, null, preset);
  }

  /** Adds a transformer for all the data of the source */
  addForAllData() {
    const context = this.context()!;
    this.add({ dataSourceType: context.dataSourceType, south: context.south ?? undefined });
  }

  /** Adds a transformer for a group or items of the south (a data source of the OIBus API), chosen first */
  addException() {
    const context = this.context()!;
    if (!context.south) {
      this.add({ dataSourceType: context.dataSourceType, selection: 'data-source' });
      return;
    }
    this.add({ dataSourceType: 'south', south: context.south, selection: this.southConnector()?.groups.length ? 'group' : 'items' });
  }

  /** Applies the transformer edited to the source */
  apply(transformer: TransformerDTOWithOptions) {
    const id = this.openId();
    this.rules.update(rules =>
      id === NEW_RULE ? addOrMergeTransformer(rules, transformer) : rules.map(rule => (rule.id === transformer.id ? transformer : rule))
    );
    this.closeEditor();
  }

  closeEditor() {
    this.openId.set(null);
    this.editorSetup.set(null);
  }

  remove(transformer: TransformerDTOWithOptions) {
    if (this.openId() === transformer.id) this.closeEditor();
    this.rules.update(rules => rules.filter(rule => rule.id !== transformer.id));
  }

  /** Sends an item left out of a transformer through it again */
  includeItem(transformer: TransformerDTOWithOptions, item: ItemLightDTO) {
    if (transformer.source.type !== 'south') return;
    const excludedItems = (transformer.source.excludedItems ?? []).filter(element => element.id !== item.id);
    this.replace(transformer, { ...transformer, source: { ...transformer.source, excludedItems } });
  }

  /** Leaves an item out of the transformer of its group or of its south */
  excludeItem({ transformer, item }: ItemAction) {
    if (transformer.source.type !== 'south') return;
    const excludedItems = [...(transformer.source.excludedItems ?? []), item];
    this.replace(transformer, { ...transformer, source: { ...transformer.source, excludedItems } });
  }

  /** Removes an item from the list of a transformer, removing the transformer when it was the last one */
  removeItem({ transformer, item }: ItemAction) {
    if (transformer.source.type !== 'south') return;
    const items = transformer.source.items.filter(element => element.id !== item.id);
    // A transformer without item would apply to all the items of the south
    if (items.length === 0) {
      this.remove(transformer);
    } else {
      this.replace(transformer, { ...transformer, source: { ...transformer.source, items } });
    }
  }

  /** Opens the transformer of an item */
  editItemTransformer(transformer: TransformerDTOWithOptions) {
    if (!this.leaveEditor()) return;
    this.itemsShown.set(false);
    this.openEditor(transformer.id, transformer, null);
  }

  /** Removes all the transformers of the source: once saved, it is no longer sent */
  stopSending() {
    this.closeEditor();
    this.rules.set([]);
  }

  /** Brings back the transformers of the source as they were when the modal opened */
  restore() {
    this.closeEditor();
    this.rules.set(this.initialRules());
  }

  canAudit(transformer: TransformerDTOWithOptions): boolean {
    return this.context()!.directSave && !isNewTransformer(transformer);
  }

  showAudit(transformer: TransformerDTOWithOptions) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('north_transformer', transformer.id);
  }

  /** Closes with the changes, once the transformer edited is applied */
  save() {
    if (!this.leaveEditor()) return;
    this.modal.close(this.changes());
  }

  cancel() {
    this.modal.dismiss();
  }

  canDismiss(): Observable<boolean> | boolean {
    const changes = this.changes();
    if (changes.saved.length || changes.removed.length || this.editor()?.isDirty()) {
      return this.unsavedChangesConfirmation.confirmUnsavedChanges();
    }
    return true;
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
    const context = this.context()!;
    this.editorSetup.set({
      southConnectors: context.southConnectors,
      scanModes: context.scanModes,
      certificates: context.certificates,
      transformers: context.transformers,
      supportedOutputTypes: context.supportedOutputTypes,
      existingTransformers: this.northTransformers(),
      edited,
      preset
    });
    this.openId.set(id);
  }

  private replace(transformer: TransformerDTOWithOptions, changed: TransformerDTOWithOptions) {
    this.rules.update(rules => rules.map(rule => (rule === transformer ? changed : rule)));
  }

  /** The transformers of the North taking the data of the source */
  private sourceTransformers(context: NorthSourceContext): Array<TransformerDTOWithOptions> {
    if (context.south) return southTransformers(context.northTransformers, context.south.id);
    return context.northTransformers.filter(transformer => transformer.source.type === context.dataSourceType);
  }

  private toRule(transformer: TransformerDTOWithOptions, unused: Set<string>): SourceRule {
    const source = transformer.source;
    const rule: SourceRule = { transformer, kind: 'all', target: null, leftOut: [], unused: unused.has(transformer.id) };
    if (source.type === 'oibus-api' && source.dataSourceId) {
      return { ...rule, kind: 'data-source', target: source.dataSourceId };
    }
    if (source.type !== 'south') return rule;
    const leftOut = (source.excludedItems ?? []).map(item => {
      const groupId = this.southConnector()?.items.find(element => element.id === item.id)?.group?.id ?? null;
      const routing = resolveItemRouting(this.northTransformers(), source.south.id, { id: item.id, groupId });
      return { item, routedTo: routing?.transformer ?? null };
    });
    if (source.group) return { ...rule, kind: 'group', target: source.group.name, leftOut };
    if (source.items.length) return { ...rule, kind: 'items', target: this.itemNames(source.items), leftOut };
    return { ...rule, leftOut };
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

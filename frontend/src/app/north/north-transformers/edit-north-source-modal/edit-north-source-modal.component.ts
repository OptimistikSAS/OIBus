import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom, Observable } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ItemLightDTO, SouthConnectorDTO, SouthConnectorLightDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { DataSourceType } from '@oibus/shared/domain/transformer.model';

import { SouthConnectorService } from '../../../services/south-connector.service';
import { AuditHistoryModalComponent } from '../../../shared/audit-history-modal/audit-history-modal.component';
import { Modal, ModalService } from '../../../shared/modal.service';
import { OIBusSouthTypeEnumPipe } from '../../../shared/oibus-south-type-enum.pipe';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { transformerName, transformerOptionsSummary } from '../../north-summary';
import {
  EditNorthTransformerModalComponent,
  TransformerSourcePreset
} from '../edit-north-transformer-modal/edit-north-transformer-modal.component';
import { ItemAction, NorthSouthTransformersComponent } from '../north-south-transformers/north-south-transformers.component';
import { isSouthLevel, resolveItemRouting, southTransformers, unusedTransformerIds } from '../transformer-routing';

/** A source of data for the North: a south, the OIBus API or the OIAnalytics setpoints */
export interface NorthSource {
  dataSourceType: DataSourceType;
  south: SouthConnectorLightDTO | null;
}

/** What the transformers of a source are configured with */
export interface NorthSourceContext {
  northName: string;
  source: NorthSource;
  /** All the transformers of the North: the ones of the source are changed, the others tell how its items are routed */
  transformers: Array<TransformerDTOWithOptions>;
  southConnectors: Array<SouthConnectorLightDTO>;
  scanModes: Array<ScanModeDTO>;
  certificates: Array<CertificateDTO>;
  /** The transformers to choose from */
  catalog: Array<TransformerDTO>;
  /** The types of data the North accepts */
  northTypes: Array<string>;
  /** Whether saving the source saves its transformers, or only keeps them until the North is saved */
  directSave: boolean;
}

/** The transformers of a source changed in the modal: the added (with a `temp_` id) and edited ones, and the removed ones */
export interface NorthSourceChanges {
  saved: Array<TransformerDTOWithOptions>;
  removed: Array<TransformerDTOWithOptions>;
}

/** A group, some items or a data source handled otherwise than by the transformer for all the data of the source */
export interface SourceException {
  kind: 'group' | 'items' | 'data-source' | 'left-out';
  target: string;
  /** The transformer of the exception; for an item left out, the transformer it is left out of */
  transformer: TransformerDTOWithOptions;
  /** For an item left out: the item */
  item?: ItemLightDTO;
  /** For an item left out: the transformer it goes through instead, `null` when it is not sent */
  routedTo?: TransformerDTOWithOptions | null;
}

/** How many items are listed by name in an exception, the others being counted */
const LISTED_ITEMS = 3;

/**
 * The transformers of a source of the North: the one for all its data, the exceptions (groups, items or data sources
 * handled otherwise, items left out) and, for a south, how each of its items is sent. The changes are kept until saved.
 */
@Component({
  selector: 'oi-edit-north-source-modal',
  templateUrl: './edit-north-source-modal.component.html',
  styleUrls: ['./edit-north-source-modal.component.scss', '../routing-rows.scss'],
  imports: [TranslateDirective, TranslatePipe, OIBusSouthTypeEnumPipe, NorthSouthTransformersComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class EditNorthSourceModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly modalService = inject(ModalService);
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly translateService = inject(TranslateService);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);

  private context: NorthSourceContext | null = null;
  readonly northName = signal('');
  readonly source = signal<NorthSource>({ dataSourceType: 'oianalytics-setpoint', south: null });
  readonly directSave = signal(true);
  /** All the transformers of the North, as changed in the modal */
  readonly transformers = signal<Array<TransformerDTOWithOptions>>([]);
  /** The transformers of the North when the modal opened */
  private readonly savedTransformers = signal<Array<TransformerDTOWithOptions>>([]);
  /** The south of the source, with its groups and items (`null` while it loads, and for the other sources) */
  readonly southConnector = signal<SouthConnectorDTO | null>(null);
  /** Whether every item of the south shows, with the transformer it goes through */
  readonly showItems = signal(false);

  readonly sourceName = computed(() => {
    const source = this.source();
    return source.south ? source.south.name : this.translateService.instant(`enums.oibus-data-source-type.${source.dataSourceType}`);
  });

  /** The transformers of the source */
  readonly sourceTransformers = computed(() => {
    const source = this.source();
    const transformers = this.transformers();
    if (source.south) return southTransformers(transformers, source.south.id);
    return transformers.filter(transformer => transformer.source.type === source.dataSourceType);
  });

  /** The transformers for all the data of the source: the first one applies, the others are never used */
  readonly defaults = computed(() =>
    this.sourceTransformers().filter(transformer => {
      const source = transformer.source;
      if (source.type === 'south') return isSouthLevel({ ...transformer, source });
      return source.type !== 'oibus-api' || !source.dataSourceId;
    })
  );

  readonly exceptions = computed<Array<SourceException>>(() => {
    const defaults = this.defaults();
    const exceptions: Array<SourceException> = [];
    for (const transformer of this.sourceTransformers()) {
      const source = transformer.source;
      if (source.type === 'oibus-api' && source.dataSourceId) {
        exceptions.push({ kind: 'data-source', target: source.dataSourceId, transformer });
      }
      if (source.type !== 'south') continue;
      if (source.group) {
        exceptions.push({ kind: 'group', target: source.group.name, transformer });
      } else if (!defaults.includes(transformer)) {
        exceptions.push({ kind: 'items', target: this.itemNames(source.items), transformer });
      }
      for (const item of source.excludedItems ?? []) {
        const routing = resolveItemRouting(this.transformers(), source.south.id, { id: item.id, groupId: this.groupOf(item) });
        exceptions.push({ kind: 'left-out', target: item.name, transformer, item, routedTo: routing?.transformer ?? null });
      }
    }
    return exceptions;
  });

  readonly unusedIds = computed(() => unusedTransformerIds(this.transformers()));

  /** How many items of the south are sent to the North: `null` for the other sources, and until the south is loaded */
  readonly coverage = computed(() => {
    const southConnector = this.southConnector();
    if (!southConnector) return null;
    const transformers = this.transformers();
    const sent = southConnector.items.filter(item =>
      resolveItemRouting(transformers, southConnector.id, { id: item.id, groupId: item.group?.id ?? null })
    ).length;
    return { sent, total: southConnector.items.length };
  });

  readonly changes = computed<NorthSourceChanges>(() => {
    const saved = this.savedTransformers();
    const transformers = this.transformers();
    return {
      saved: transformers.filter(transformer => {
        const before = saved.find(element => element.id === transformer.id);
        return !before || JSON.stringify(before) !== JSON.stringify(transformer);
      }),
      removed: saved.filter(transformer => !transformers.some(element => element.id === transformer.id))
    };
  });

  readonly changeCount = computed(() => this.changes().saved.length + this.changes().removed.length);

  prepare(context: NorthSourceContext) {
    this.context = context;
    this.northName.set(context.northName);
    this.source.set(context.source);
    this.directSave.set(context.directSave);
    this.transformers.set([...context.transformers]);
    this.savedTransformers.set(context.transformers);
    if (context.source.south) {
      this.southConnectorService.findById(context.source.south.id).subscribe(southConnector => this.southConnector.set(southConnector));
    }
  }

  name(transformer: TransformerDTOWithOptions): string {
    return transformerName(transformer.transformer, this.translateService);
  }

  options(transformer: TransformerDTOWithOptions): string {
    return transformerOptionsSummary(transformer, this.translateService);
  }

  /** What a transformer does */
  description(transformer: TransformerDTOWithOptions): string {
    const dto = transformer.transformer;
    if (dto.type === 'standard') {
      return this.translateService.instant(`configuration.oibus.manifest.transformers.standard-description.${dto.functionName}`);
    }
    return dto.description || '';
  }

  /** Whether a transformer can show its audit history: once saved */
  canAudit(transformer: TransformerDTOWithOptions): boolean {
    return this.directSave() && this.savedTransformers().some(element => element.id === transformer.id);
  }

  /** Chooses the transformer for all the data of the source */
  chooseDefault() {
    this.create({ dataSourceType: this.source().dataSourceType, south: this.source().south ?? undefined });
  }

  /** Handles a group or some items (a data source for the OIBus API) otherwise */
  addException() {
    const south = this.source().south;
    if (!south) {
      this.create({ dataSourceType: this.source().dataSourceType, selection: 'data-source' });
      return;
    }
    this.create({ dataSourceType: 'south', south, selection: this.southConnector()?.groups.length ? 'group' : 'items' });
  }

  /** Adds a transformer for the source as given by a line of the items */
  create(preset: TransformerSourcePreset) {
    this.openTransformerModal(component => {
      const context = this.context!;
      component.prepareForCreation(
        context.southConnectors,
        context.scanModes,
        context.certificates,
        context.catalog,
        context.northTypes,
        preset
      );
    }).subscribe(transformer => this.addOrMerge(transformer));
  }

  edit(transformer: TransformerDTOWithOptions) {
    this.openTransformerModal(component => {
      const context = this.context!;
      component.prepareForEdition(
        context.southConnectors,
        context.scanModes,
        context.certificates,
        context.catalog,
        context.northTypes,
        transformer
      );
    }).subscribe(edited => this.replace(edited));
  }

  remove(transformer: TransformerDTOWithOptions) {
    this.transformers.update(transformers => transformers.filter(element => element.id !== transformer.id));
  }

  /** Sends again an item left out of a transformer through it */
  includeItem(exception: SourceException) {
    const transformer = exception.transformer;
    if (transformer.source.type !== 'south') return;
    const excludedItems = (transformer.source.excludedItems ?? []).filter(item => item.id !== exception.item!.id);
    this.replace({ ...transformer, source: { ...transformer.source, excludedItems } });
  }

  /** Leaves an item out of the transformer of its group or of its south */
  excludeItem({ transformer, item }: ItemAction) {
    if (transformer.source.type !== 'south') return;
    this.replace({ ...transformer, source: { ...transformer.source, excludedItems: [...(transformer.source.excludedItems ?? []), item] } });
  }

  /** Removes an item from the list of a transformer, removing the transformer when it was the last one */
  removeItem({ transformer, item }: ItemAction) {
    if (transformer.source.type !== 'south') return;
    const items = transformer.source.items.filter(element => element.id !== item.id);
    if (items.length === 0) {
      // A transformer without item would apply to all the items of the south
      this.remove(transformer);
      return;
    }
    this.replace({ ...transformer, source: { ...transformer.source, items } });
  }

  showAudit(transformer: TransformerDTOWithOptions) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('north_transformer', transformer.id);
  }

  canDismiss(): Observable<boolean> | boolean {
    return this.changeCount() ? this.unsavedChangesConfirmation.confirmUnsavedChanges() : true;
  }

  cancel() {
    this.modal.dismiss();
  }

  save() {
    this.modal.close(this.changes());
  }

  private openTransformerModal(prepare: (component: EditNorthTransformerModalComponent) => void): Observable<TransformerDTOWithOptions> {
    const modalRef: Modal<EditNorthTransformerModalComponent> = this.modalService.open(EditNorthTransformerModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const result = modalRef.componentInstance.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component = modalRef.componentInstance;
    // nothing is saved until the source is
    component.directSave.set(false);
    component.existingTransformers.set(this.transformers());
    prepare(component);
    return modalRef.result;
  }

  private replace(transformer: TransformerDTOWithOptions) {
    this.transformers.update(transformers => transformers.map(element => (element.id === transformer.id ? transformer : element)));
  }

  /**
   * Adds a transformer, or, when it applies to items already sent through the same transformer with the same options,
   * adds them to the list of that transformer, so that handling items one by one does not multiply the transformers
   */
  private addOrMerge(transformer: TransformerDTOWithOptions) {
    const source = transformer.source;
    if (source.type === 'south' && source.items.length > 0 && !source.group) {
      const sameTransformer = southTransformers(this.transformers(), source.south.id).find(
        candidate =>
          candidate.source.items.length > 0 &&
          !candidate.source.group &&
          candidate.transformer.id === transformer.transformer.id &&
          JSON.stringify(candidate.options) === JSON.stringify(transformer.options)
      );
      if (sameTransformer) {
        const newItems = source.items.filter(item => !sameTransformer.source.items.some(element => element.id === item.id));
        this.replace({ ...sameTransformer, source: { ...sameTransformer.source, items: [...sameTransformer.source.items, ...newItems] } });
        return;
      }
    }
    this.transformers.update(transformers => [...transformers, transformer]);
  }

  /** The names of the items of an exception: the first ones, the others counted */
  private itemNames(items: Array<ItemLightDTO>): string {
    const names = items
      .slice(0, LISTED_ITEMS)
      .map(item => item.name)
      .join(', ');
    return items.length > LISTED_ITEMS
      ? `${names} ${this.translateService.instant('north.transformers.source-modal.more-items', { count: items.length - LISTED_ITEMS })}`
      : names;
  }

  private groupOf(item: ItemLightDTO): string | null {
    return this.southConnector()?.items.find(element => element.id === item.id)?.group?.id ?? null;
  }
}

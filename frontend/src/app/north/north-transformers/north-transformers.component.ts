import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { NgbDropdown, NgbDropdownItem, NgbDropdownMenu, NgbDropdownToggle } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { concat, firstValueFrom, last, Observable, of } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ItemLightDTO, SouthConnectorDTO, SouthConnectorLightDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { NorthConnectorManifest } from '@oibus/shared/connector/north-manifest.model';
import { InputType } from '@oibus/shared/connector/transformer-manifest.model';
import { DataSourceType } from '@oibus/shared/domain/transformer.model';

import { EngineService } from '../../services/engine.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { BoxComponent, BoxTitleDirective } from '../../shared/box/box.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { DocsUrlService } from '../../shared/docs-url.service';
import { Modal, ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';
import { OIBusSouthTypeEnumPipe } from '../../shared/oibus-south-type-enum.pipe';
import { getAssociatedInputType } from '../../shared/utils/utils';
import { transformerName } from '../north-summary';
import {
  EditNorthTransformerModalComponent,
  TransformerSourcePreset
} from './edit-north-transformer-modal/edit-north-transformer-modal.component';
import { ItemAction, NorthSouthTransformersComponent } from './north-south-transformers/north-south-transformers.component';
import {
  findDefaultTransformer,
  isSouthLevel,
  resolveItemRouting,
  southLevelTransformers,
  SouthTransformer,
  southTransformers,
  unusedTransformerIds
} from './transformer-routing';

/**
 * Whether the data of a source reaches the North: through a transformer for all of it, only for some of it (some items of
 * a south, some data sources of the OIBus API), or not at all although it has transformers (none of its items is sent).
 */
export type SourceStatus = 'sent' | 'partial' | 'dropped';

/** The transformers changed: the added (with a `temp_` id) and edited ones, and the removed ones */
export interface TransformerChanges {
  saved: Array<TransformerDTOWithOptions>;
  removed: Array<TransformerDTOWithOptions>;
}

/** A group, some items or a data source handled otherwise than by the transformer for all the data of a source */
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

/** A source of data for the North: a south, the OIBus API, or the OIAnalytics setpoints */
export interface SourceRow {
  key: string;
  dataSourceType: DataSourceType;
  south: SouthConnectorLightDTO | null;
  /** The transformers applying to all the data of the source (to every data source for the OIBus API) */
  transformers: Array<TransformerDTOWithOptions>;
  /** The transformers applying to some of it: groups or items of a south, data sources of the OIBus API */
  otherTransformers: Array<TransformerDTOWithOptions>;
  status: SourceStatus;
  /** The groups, items and data sources handled otherwise than by the transformer for all the data, or left out of it */
  exceptions: Array<SourceException>;
  /** How many items of a south are sent, once its items are loaded to tell (when they are not all sent the same way) */
  coverage: { sent: number; total: number } | null;
  /** The transformer to propose to send the data of a source not sent yet */
  suggested: TransformerDTO | null;
}

/** The sources shown: all of them, or the ones whose data is all, or only partly, sent */
export type SourceFilter = 'all' | 'sent' | 'partial';

/**
 * The data sources of a North: the sources sending data to it, each with the transformer its data goes through and,
 * folded under it, its exceptions, each transformer opening its modal; then the sources not sent yet, each with a button
 * to send it.
 */
@Component({
  selector: 'oi-north-transformers',
  imports: [
    NgTemplateOutlet,
    TranslateDirective,
    BoxComponent,
    FormsModule,
    TranslatePipe,
    BoxTitleDirective,
    OiHelpComponent,
    OIBusSouthTypeEnumPipe,
    NgbDropdown,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    NorthSouthTransformersComponent
  ],
  templateUrl: './north-transformers.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./north-transformers.component.scss', './routing-rows.scss']
})
export class NorthTransformersComponent {
  private readonly notificationService = inject(NotificationService);
  private readonly modalService = inject(ModalService);
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly engineService = inject(EngineService);
  private readonly translateService = inject(TranslateService);
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly confirmationService = inject(ConfirmationService);

  readonly helpUrl = this.docsUrlService.resolve('guide/north-connectors/common-settings#transformers');

  readonly northConnector = input<NorthConnectorDTO | null>(null);

  readonly inMemoryTransformersWithOptions = output<Array<TransformerDTOWithOptions> | null>();
  readonly saveChangesDirectly = input<boolean>(false);
  /** A box with its own title, or a section of the page, under a section title (on the edit pages) */
  readonly layout = input<'box' | 'section'>('box');

  readonly northManifest = input.required<NorthConnectorManifest>();
  readonly certificates = input.required<Array<CertificateDTO>>();
  readonly scanModes = input.required<Array<ScanModeDTO>>();
  readonly transformers = input.required<Array<TransformerDTO>>();

  // Local transformers: initialized from the edited connector and kept in sync with it, then updated in memory. A new connector
  // starts without any, as does one whose duplicated connector is replaced by a type.
  readonly transformersWithOptions = linkedSignal<NorthConnectorDTO | null, Array<TransformerDTOWithOptions>>({
    source: this.northConnector,
    computation: connector => (connector ? [...connector.transformers] : [])
  });
  private readonly southConnectors = toSignal(this.southConnectorService.list(), { initialValue: [] });
  private readonly engineSettings = toSignal(this.engineService.getEngineSettings(), { initialValue: null });
  private readonly registration = toSignal(this.engineService.getRegistrationSettings(), { initialValue: null });
  /** The OIBus API is a source only when the content endpoints of the web server are enabled */
  readonly oibusApiAvailable = computed(() => this.engineSettings()?.webServer.contentEndpoint.enabled ?? false);
  /** The OIAnalytics setpoints are a source only when OIBus is registered and OIAnalytics is allowed to send setpoints */
  readonly setpointsAvailable = computed(() => {
    const registration = this.registration();
    return registration?.status === 'REGISTERED' && registration.commandPermissions.setpoint;
  });

  readonly search = signal('');
  readonly filter = signal<SourceFilter>('all');
  /** Whether no source sends data to the North yet */
  readonly nothingSent = computed(() => !this.sources().some(isSent));
  /** Whether the sources not sent to the North show: folded at first */
  readonly notSentOpen = signal(false);
  /** The souths loaded with their groups and items: the ones whose items are not all sent the same way */
  readonly loadedSouths = signal<Map<string, SouthConnectorDTO>>(new Map());
  private readonly requestedSouthIds = new Set<string>();
  /** The sources whose exceptions show, by key */
  readonly expandedKeys = signal<ReadonlySet<string>>(new Set());
  /** The souths whose items show, each with the transformer it goes through, by id */
  readonly itemsShownIds = signal<ReadonlySet<string>>(new Set());
  /** The transformers never used, another one applying first */
  readonly unusedIds = computed(() => unusedTransformerIds(this.transformersWithOptions()));

  constructor() {
    // Whether all the items of a south are sent depends on its items when no transformer applies to all of them, and where
    // an item left out goes depends on its group
    effect(() => {
      const transformers = this.transformersWithOptions();
      for (const south of this.southConnectors()) {
        const southLevel = southTransformers(transformers, south.id);
        if (dependsOnItems(southLevel) || southLevel.some(transformer => (transformer.source.excludedItems ?? []).length)) {
          untracked(() => this.loadSouth(south.id));
        }
      }
    });
  }

  readonly sources = computed<Array<SourceRow>>(() => {
    const transformers = this.transformersWithOptions();
    const rows: Array<SourceRow> = this.southConnectors().map(south => {
      const southLevel = southLevelTransformers(transformers, south.id);
      const all = southTransformers(transformers, south.id);
      const others = all.filter(transformer => !southLevel.includes(transformer));
      const row = this.buildRow(south.id, 'south', south, getAssociatedInputType(south.type), southLevel, others);
      const coverage = this.southCoverage(south.id);
      return { ...row, coverage, status: coverage ? coverageStatus(coverage) : row.status };
    });
    if (this.oibusApiAvailable()) {
      const apiTransformers = transformers.filter(transformer => transformer.source.type === 'oibus-api');
      rows.push(
        this.buildRow(
          'oibus-api',
          'oibus-api',
          null,
          'file',
          apiTransformers.filter(transformer => transformer.source.type === 'oibus-api' && !transformer.source.dataSourceId),
          apiTransformers.filter(transformer => transformer.source.type === 'oibus-api' && !!transformer.source.dataSourceId)
        )
      );
    }
    if (this.setpointsAvailable()) {
      rows.push(
        this.buildRow(
          'oianalytics-setpoint',
          'oianalytics-setpoint',
          null,
          'record-list',
          transformers.filter(transformer => transformer.source.type === 'oianalytics-setpoint'),
          []
        )
      );
    }
    return rows;
  });

  private readonly matchingSources = computed(() => {
    const search = this.search().toLowerCase();
    return this.sources().filter(source => this.sourceName(source).toLowerCase().includes(search));
  });

  /** The sources sending data to the North, as filtered */
  readonly sentSources = computed(() => {
    const filter = this.filter();
    return this.matchingSources().filter(
      source => isSent(source) && (filter === 'all' || (filter === 'sent' ? source.status === 'sent' : source.status !== 'sent'))
    );
  });

  /** The sources without any transformer, as searched */
  readonly notSentSources = computed(() => this.matchingSources().filter(source => !isSent(source)));

  sourceName(source: SourceRow): string {
    return source.south ? source.south.name : this.translateService.instant(`enums.oibus-data-source-type.${source.dataSourceType}`);
  }

  name(transformer: TransformerDTOWithOptions | TransformerDTO): string {
    return transformerName('transformer' in transformer ? transformer.transformer : transformer, this.translateService);
  }

  /** How much of the data of a source is sent */
  statusLabel(source: SourceRow): string {
    switch (source.status) {
      case 'sent':
        return this.translateService.instant(source.south ? 'north.transformers.list.all-items' : 'north.transformers.list.all-data');
      case 'partial':
        if (source.coverage) return this.translateService.instant('north.transformers.list.some-items-count', source.coverage);
        return this.translateService.instant(source.south ? 'north.transformers.list.some-items' : 'north.transformers.list.some-data');
      default:
        return this.translateService.instant('north.transformers.list.no-item-sent');
    }
  }

  isExpanded(source: SourceRow): boolean {
    return this.expandedKeys().has(source.key);
  }

  /** Shows or hides the exceptions of a source */
  toggleExceptions(source: SourceRow) {
    this.expandedKeys.update(keys => toggled(keys, source.key));
  }

  itemsShown(source: SourceRow): boolean {
    return !!source.south && this.itemsShownIds().has(source.south.id);
  }

  /** Shows or hides every item of a south, with the transformer it goes through */
  toggleItems(source: SourceRow) {
    if (!source.south) return;
    this.loadSouth(source.south.id);
    this.itemsShownIds.update(ids => toggled(ids, source.south!.id));
  }

  /** Whether a transformer can show its audit history: once saved */
  canAudit(transformer: TransformerDTOWithOptions): boolean {
    return this.saveChangesDirectly() && !isNew(transformer);
  }

  showAudit(transformer: TransformerDTOWithOptions) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('north_transformer', transformer.id);
  }

  /** Opens a transformer of the North, on the transformer (its data is changed from there) */
  edit(transformer: TransformerDTOWithOptions) {
    this.openTransformerModal(component =>
      component.prepareForEdition(
        this.southConnectors(),
        this.scanModes(),
        this.certificates(),
        this.transformers(),
        this.northManifest().types,
        transformer
      )
    ).subscribe(edited => this.applyChanges({ saved: [edited], removed: [] }, 'north.transformers.saved'));
  }

  /** Handles a group or some items of a south (a data source of the OIBus API) otherwise, chosen first */
  addException(source: SourceRow) {
    const south = source.south;
    if (!south) {
      this.create({ dataSourceType: source.dataSourceType, selection: 'data-source' });
      return;
    }
    const loaded = this.loadedSouths().get(south.id);
    (loaded ? of(loaded) : this.southConnectorService.findById(south.id)).subscribe(southConnector =>
      this.create({ dataSourceType: 'south', south, selection: southConnector.groups.length ? 'group' : 'items' })
    );
  }

  /** Adds a transformer, as preset by the line it is added from */
  create(preset: TransformerSourcePreset) {
    this.openTransformerModal(component =>
      component.prepareForCreation(
        this.southConnectors(),
        this.scanModes(),
        this.certificates(),
        this.transformers(),
        this.northManifest().types,
        preset
      )
    ).subscribe(transformer => this.applyChanges(this.addOrMerge(transformer), 'north.transformers.added'));
  }

  /** Removes a transformer, once confirmed when it is removed right away */
  remove(transformer: TransformerDTOWithOptions) {
    this.confirmRemoval('north.transformers.list.confirm-remove', { transformer: this.name(transformer) }).subscribe(() =>
      this.applyChanges({ saved: [], removed: [transformer] }, 'north.transformers.removed')
    );
  }

  /** Stops sending the data of a source: removes all its transformers, once confirmed when they are removed right away */
  stopSending(source: SourceRow) {
    const transformers = [...source.transformers, ...source.otherTransformers];
    this.confirmRemoval('north.transformers.list.confirm-stop', {
      name: this.sourceName(source),
      count: `${transformers.length}`
    }).subscribe(() => this.applyChanges({ saved: [], removed: transformers }, 'north.transformers.removed'));
  }

  /** Sends an item left out of a transformer through it again */
  includeItem(exception: SourceException) {
    const transformer = exception.transformer;
    if (transformer.source.type !== 'south' || !exception.item) return;
    const excludedItems = (transformer.source.excludedItems ?? []).filter(item => item.id !== exception.item!.id);
    this.applyChanges(
      { saved: [{ ...transformer, source: { ...transformer.source, excludedItems } }], removed: [] },
      'north.transformers.saved'
    );
  }

  /** Leaves an item out of the transformer of its group or of its south */
  excludeItem({ transformer, item }: ItemAction) {
    if (transformer.source.type !== 'south') return;
    const excludedItems = [...(transformer.source.excludedItems ?? []), item];
    this.applyChanges(
      { saved: [{ ...transformer, source: { ...transformer.source, excludedItems } }], removed: [] },
      'north.transformers.saved'
    );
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
    this.applyChanges({ saved: [{ ...transformer, source: { ...transformer.source, items } }], removed: [] }, 'north.transformers.saved');
  }

  /** Sends all the data of a source not sent yet, through the transformer chosen (the suggested one first) */
  send(source: SourceRow) {
    this.create({ dataSourceType: source.dataSourceType, south: source.south ?? undefined });
  }

  private openTransformerModal(prepare: (component: EditNorthTransformerModalComponent) => void): Observable<TransformerDTOWithOptions> {
    const modalRef: Modal<EditNorthTransformerModalComponent> = this.modalService.open(EditNorthTransformerModalComponent, {
      size: 'xl',
      beforeDismiss: () => dismissal(modalRef.componentInstance.canDismiss())
    });
    const component = modalRef.componentInstance;
    component.directSave.set(this.saveChangesDirectly());
    component.existingTransformers.set(this.transformersWithOptions());
    prepare(component);
    return modalRef.result;
  }

  /** Asks to confirm a removal made right away; on the edit pages, it is only made when the North is saved */
  private confirmRemoval(messageKey: string, interpolateParams: Record<string, string>): Observable<void> {
    return this.saveChangesDirectly() ? this.confirmationService.confirm({ messageKey, interpolateParams, danger: true }) : of(undefined);
  }

  /**
   * The changes adding a transformer or, when it applies to items already sent through the same transformer with the same
   * options, adding them to the list of that transformer, so that handling items one by one does not multiply the
   * transformers
   */
  private addOrMerge(transformer: TransformerDTOWithOptions): TransformerChanges {
    const source = transformer.source;
    if (source.type === 'south' && source.items.length > 0 && !source.group) {
      const sameTransformer = southTransformers(this.transformersWithOptions(), source.south.id).find(
        candidate =>
          candidate.source.items.length > 0 &&
          !candidate.source.group &&
          candidate.transformer.id === transformer.transformer.id &&
          JSON.stringify(candidate.options) === JSON.stringify(transformer.options)
      );
      if (sameTransformer) {
        const newItems = source.items.filter(item => !sameTransformer.source.items.some(element => element.id === item.id));
        return {
          saved: [{ ...sameTransformer, source: { ...sameTransformer.source, items: [...sameTransformer.source.items, ...newItems] } }],
          removed: []
        };
      }
    }
    return { saved: [transformer], removed: [] };
  }

  /** Saves the transformers changed, through the API on the detail pages, in memory on the edit pages */
  private applyChanges(changes: TransformerChanges, successKey: string) {
    if (!changes.saved.length && !changes.removed.length) return;
    const northConnector = this.northConnector();
    if (northConnector && this.saveChangesDirectly()) {
      const requests: Array<Observable<unknown>> = [
        ...changes.removed.map(transformer => this.northConnectorService.removeTransformer(northConnector.id, transformer.id)),
        // the new transformers get their id when saved
        ...changes.saved.map(transformer =>
          this.northConnectorService.addOrEditTransformer(northConnector.id, isNew(transformer) ? { ...transformer, id: '' } : transformer)
        )
      ];
      concat(...requests)
        .pipe(last())
        .subscribe({
          next: () => this.notificationService.success(successKey),
          // the page reloads the North, also when a request failed after others were saved: it shows what is saved
          error: () => this.inMemoryTransformersWithOptions.emit(this.transformersWithOptions()),
          complete: () => this.inMemoryTransformersWithOptions.emit(this.transformersWithOptions())
        });
      return;
    }
    const removedIds = new Set(changes.removed.map(transformer => transformer.id));
    const saved = new Map(changes.saved.map(transformer => [transformer.id, transformer]));
    this.transformersWithOptions.update(transformers => {
      // an edited transformer keeps its place in the list, a new one comes last
      const kept = transformers
        .filter(transformer => !removedIds.has(transformer.id))
        .map(transformer => saved.get(transformer.id) ?? transformer);
      const added = changes.saved.filter(transformer => !transformers.some(element => element.id === transformer.id));
      return [...kept, ...added];
    });
    this.inMemoryTransformersWithOptions.emit(this.transformersWithOptions());
  }

  private buildRow(
    key: string,
    dataSourceType: DataSourceType,
    south: SouthConnectorLightDTO | null,
    dataType: InputType,
    transformers: Array<TransformerDTOWithOptions>,
    otherTransformers: Array<TransformerDTOWithOptions>
  ): SourceRow {
    let status: SourceStatus = 'dropped';
    if (transformers.length) {
      status = 'sent';
    } else if (otherTransformers.length) {
      status = 'partial';
    }
    return {
      key,
      dataSourceType,
      south,
      transformers,
      otherTransformers,
      status,
      exceptions: this.exceptions(south, transformers, otherTransformers),
      coverage: null,
      suggested: findDefaultTransformer(this.transformers(), dataType, this.northManifest().types)
    };
  }

  /** The exceptions of a source: its other transformers, and the items left out of the transformers of a south */
  private exceptions(
    south: SouthConnectorLightDTO | null,
    transformers: Array<TransformerDTOWithOptions>,
    otherTransformers: Array<TransformerDTOWithOptions>
  ): Array<SourceException> {
    const exceptions: Array<SourceException> = [];
    for (const transformer of [...transformers, ...otherTransformers]) {
      const source = transformer.source;
      if (source.type === 'oibus-api' && source.dataSourceId) {
        exceptions.push({ kind: 'data-source', target: source.dataSourceId, transformer });
      }
      if (source.type !== 'south' || !south) continue;
      if (source.group) {
        exceptions.push({ kind: 'group', target: source.group.name, transformer });
      } else if (!transformers.includes(transformer)) {
        exceptions.push({ kind: 'items', target: this.itemNames(source.items), transformer });
      }
      for (const item of source.excludedItems ?? []) {
        const groupId =
          this.loadedSouths()
            .get(south.id)
            ?.items.find(element => element.id === item.id)?.group?.id ?? null;
        const routing = resolveItemRouting(this.transformersWithOptions(), south.id, { id: item.id, groupId });
        exceptions.push({ kind: 'left-out', target: item.name, transformer, item, routedTo: routing?.transformer ?? null });
      }
    }
    return exceptions;
  }

  /** The names of the items of an exception: the first ones, the others counted */
  private itemNames(items: Array<ItemLightDTO>): string {
    const names = items
      .slice(0, LISTED_ITEMS)
      .map(item => item.name)
      .join(', ');
    return items.length > LISTED_ITEMS
      ? `${names} ${this.translateService.instant('north.transformers.list.more-items', { count: items.length - LISTED_ITEMS })}`
      : names;
  }

  private loadSouth(southId: string) {
    if (this.requestedSouthIds.has(southId)) return;
    this.requestedSouthIds.add(southId);
    this.southConnectorService.findById(southId).subscribe(southConnector => {
      this.loadedSouths.update(loadedSouths => new Map(loadedSouths).set(southId, southConnector));
    });
  }

  /**
   * How many items of a south are sent, when they are not all sent the same way: `null` when a transformer applies to all
   * of them, and until its items are loaded
   */
  private southCoverage(southId: string): { sent: number; total: number } | null {
    const southConnector = this.loadedSouths().get(southId);
    const transformers = this.transformersWithOptions();
    if (!southConnector || !dependsOnItems(southTransformers(transformers, southId))) return null;
    const sent = southConnector.items.filter(item =>
      resolveItemRouting(transformers, southId, { id: item.id, groupId: item.group?.id ?? null })
    ).length;
    return { sent, total: southConnector.items.length };
  }
}

/** Whether some data of a source is sent to the North: it has transformers */
const isSent = (source: SourceRow) => source.transformers.length > 0 || source.otherTransformers.length > 0;

/** A set with a key added, or removed when it was in */
const toggled = (keys: ReadonlySet<string>, key: string): ReadonlySet<string> => {
  const result = new Set(keys);
  if (!result.delete(key)) result.add(key);
  return result;
};

/** Whether a transformer is not saved yet */
const isNew = (transformer: TransformerDTOWithOptions) => transformer.id.startsWith('temp_');

const coverageStatus = ({ sent, total }: { sent: number; total: number }): SourceStatus => {
  if (sent === 0) return 'dropped';
  return sent === total ? 'sent' : 'partial';
};

/** Whether a modal can be dismissed, as `beforeDismiss` expects it */
const dismissal = (result: Observable<boolean> | boolean): boolean | Promise<boolean> =>
  typeof result === 'boolean' ? result : firstValueFrom(result);

/**
 * Whether the items of a south are not all sent the same way: it has transformers, but none applying to all its items
 * without leaving some out
 */
function dependsOnItems(transformers: Array<SouthTransformer>): boolean {
  return (
    transformers.length > 0 &&
    !transformers.some(transformer => isSouthLevel(transformer) && (transformer.source.excludedItems ?? []).length === 0)
  );
}

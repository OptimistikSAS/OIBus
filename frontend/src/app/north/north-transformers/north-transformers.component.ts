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

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { concat, firstValueFrom, last, Observable } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthConnectorDTO, SouthConnectorLightDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { NorthConnectorManifest } from '@oibus/shared/connector/north-manifest.model';
import { InputType } from '@oibus/shared/connector/transformer-manifest.model';
import { DataSourceType } from '@oibus/shared/domain/transformer.model';

import { EngineService } from '../../services/engine.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { BoxComponent, BoxTitleDirective } from '../../shared/box/box.component';
import { DocsUrlService } from '../../shared/docs-url.service';
import { Modal, ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';
import { OIBusSouthTypeEnumPipe } from '../../shared/oibus-south-type-enum.pipe';
import { getAssociatedInputType } from '../../shared/utils/utils';
import { transformerName } from '../north-summary';
import { EditNorthSourceModalComponent, NorthSourceChanges } from './edit-north-source-modal/edit-north-source-modal.component';
import { EditNorthTransformerModalComponent } from './edit-north-transformer-modal/edit-north-transformer-modal.component';
import {
  findDefaultTransformer,
  isSouthLevel,
  resolveItemRouting,
  southLevelTransformers,
  SouthTransformer,
  southTransformers
} from './transformer-routing';

/**
 * Whether the data of a source reaches the North: through a transformer for all of it, only for some of it (some items of
 * a south, some data sources of the OIBus API), or not at all although it has transformers (none of its items is sent).
 */
export type SourceStatus = 'sent' | 'partial' | 'dropped';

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
  exceptionCount: number;
  /** How many items of a south are sent, once its items are loaded to tell (when they are not all sent the same way) */
  coverage: { sent: number; total: number } | null;
  /** The transformer to propose to send the data of a source not sent yet */
  suggested: TransformerDTO | null;
}

/** The sources shown: all of them, or the ones whose data is all, or only partly, sent */
export type SourceFilter = 'all' | 'sent' | 'partial';

/**
 * The data sources of a North: the sources sending data to it, with the transformer it goes through and its exceptions,
 * each opening a modal to change them, then the sources not sent yet, each with a button to send it.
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
    OIBusSouthTypeEnumPipe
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
  /** Whether the sources not sent to the North show: at first only when none is sent */
  readonly notSentOpen = linkedSignal(() => this.nothingSent());
  /** The souths loaded with their groups and items: the ones whose items are not all sent the same way */
  readonly loadedSouths = signal<Map<string, SouthConnectorDTO>>(new Map());
  private readonly requestedSouthIds = new Set<string>();

  constructor() {
    // Whether all the items of a south are sent depends on its items when no transformer applies to all of them
    effect(() => {
      const transformers = this.transformersWithOptions();
      for (const south of this.southConnectors()) {
        if (dependsOnItems(southTransformers(transformers, south.id))) {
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
      const excluded = all.reduce((count, transformer) => count + (transformer.source.excludedItems ?? []).length, 0);
      const row = this.buildRow(south.id, 'south', south, getAssociatedInputType(south.type), southLevel, others, excluded);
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
          apiTransformers.filter(transformer => transformer.source.type === 'oibus-api' && !!transformer.source.dataSourceId),
          0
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
          [],
          0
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

  /** Opens a source sending data to the North, to change its transformers */
  openSource(source: SourceRow) {
    const modalRef: Modal<EditNorthSourceModalComponent> = this.modalService.open(EditNorthSourceModalComponent, {
      size: 'xl',
      beforeDismiss: () => dismissal(modalRef.componentInstance.canDismiss())
    });
    modalRef.componentInstance.prepare({
      northName: this.northConnector()?.name || this.translateService.instant('north.transformers.source-modal.this-north'),
      source: { dataSourceType: source.dataSourceType, south: source.south },
      transformers: this.transformersWithOptions(),
      southConnectors: this.southConnectors(),
      scanModes: this.scanModes(),
      certificates: this.certificates(),
      catalog: this.transformers(),
      northTypes: this.northManifest().types,
      directSave: this.saveChangesDirectly()
    });
    modalRef.result.subscribe((changes: NorthSourceChanges) => this.applyChanges(changes, 'north.transformers.source-saved'));
  }

  /** Sends all the data of a source not sent yet, through the transformer chosen (the suggested one first) */
  send(source: SourceRow) {
    const modalRef: Modal<EditNorthTransformerModalComponent> = this.modalService.open(EditNorthTransformerModalComponent, {
      size: 'xl',
      beforeDismiss: () => dismissal(modalRef.componentInstance.canDismiss())
    });
    const component = modalRef.componentInstance;
    component.directSave.set(this.saveChangesDirectly());
    component.existingTransformers.set(this.transformersWithOptions());
    component.prepareForCreation(
      this.southConnectors(),
      this.scanModes(),
      this.certificates(),
      this.transformers(),
      this.northManifest().types,
      { dataSourceType: source.dataSourceType, south: source.south ?? undefined }
    );
    modalRef.result.subscribe((transformer: TransformerDTOWithOptions) =>
      this.applyChanges({ saved: [transformer], removed: [] }, 'north.transformers.added')
    );
  }

  /** Saves the transformers changed, through the API on the detail pages, in memory on the edit pages */
  private applyChanges(changes: NorthSourceChanges, successKey: string) {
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
    otherTransformers: Array<TransformerDTOWithOptions>,
    excludedItems: number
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
      exceptionCount: otherTransformers.length + excludedItems,
      coverage: null,
      suggested: findDefaultTransformer(this.transformers(), dataType, this.northManifest().types)
    };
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

import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  forwardRef,
  inject,
  InjectionToken,
  Injector,
  LOCALE_ID,
  signal,
  viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators
} from '@angular/forms';

import { NgbActiveModal, NgbDropdownItem } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DateTime } from 'luxon';
import { combineLatest, first, firstValueFrom, Observable, of, Subject, switchMap, tap } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import {
  HistoryQueryCommandDTO,
  HistoryQueryDTO,
  HistoryQueryItemCommandDTO,
  HistoryQueryLightDTO
} from '@oibus/shared/api/history-query.model';
import { NorthConnectorCommandDTO, NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthConnectorCommandDTO, SouthConnectorDTO } from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions, TransformerDTO } from '@oibus/shared/api/transformer.model';
import { OIBusObjectAttribute, OIBusScanModeAttribute } from '@oibus/shared/connector/form.model';
import { NorthConnectorManifest, OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';
import { NorthSettings } from '@oibus/shared/connector/north-settings.model';
import { OIBusSouthType, SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import { SouthSettings } from '@oibus/shared/connector/south-settings.model';
import { northSendsCredentialsInClear, southSendsCredentialsInClear } from '@oibus/shared/domain/clear-text-credentials.model';
import { southConnectionStringWeakensTls } from '@oibus/shared/domain/connection-string-tls.model';

import { compareLists, summarizeCaching, transformerName } from '../../north/north-summary';
import { secretsSource } from '../../north/north-transformers/transformer-routing';
import { CertificateService } from '../../services/certificate.service';
import { HistoryQueryService } from '../../services/history-query.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { ScanModeService } from '../../services/scan-mode.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { TransformerService } from '../../services/transformer.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { CurrentUserService } from '../../shared/current-user.service';
import { DateRange, DateRangeSelectorComponent } from '../../shared/date-range-selector/date-range-selector.component';
import { formatDateTime } from '../../shared/datetime.pipe';
import { DocsUrlService } from '../../shared/docs-url.service';
import { DismissibleEditor, openEditorModal } from '../../shared/editor-modal';
import { ExportItemModalComponent } from '../../shared/export-item-modal/export-item-modal.component';
import { findItemIndex } from '../../shared/find-item-index';
import { addAttributeToForm, addEnablingConditions, extractFormValue } from '../../shared/form/dynamic-form.builder';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { OIBUS_FORM_MODE } from '../../shared/form/oibus-form-mode.token';
import { OIBusObjectFormControlComponent } from '../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { OIBusScanModeFormControlComponent } from '../../shared/form/oibus-scan-mode-form-control/oibus-scan-mode-form-control.component';
import { OIBusSettingsSummaryComponent } from '../../shared/form/oibus-settings-summary/oibus-settings-summary.component';
import {
  compareSettings,
  countChanges,
  SettingSummary,
  summarizeSettings
} from '../../shared/form/oibus-settings-summary/settings-summary';
import { withCreated } from '../../shared/form/select-or-create/select-or-create.component';
import { ItemTableComponent } from '../../shared/item-table/item-table.component';
import { ITEM_TABLE_TEMPLATES } from '../../shared/item-table/item-table-templates';
import { ItemsMenuComponent } from '../../shared/items-menu/items-menu.component';
import { ModalService } from '../../shared/modal.service';
import { ModalStepsComponent } from '../../shared/modal-steps/modal-steps.component';
import { submitsOnEnter, WizardSteps } from '../../shared/modal-steps/wizard-steps';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';
import { OIBusNorthTypeEnumPipe } from '../../shared/oibus-north-type-enum.pipe';
import { OIBusSouthTypeEnumPipe } from '../../shared/oibus-south-type-enum.pipe';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { FormServerTrustService } from '../../shared/server-trust/form-server-trust.service';
import { TestConnectionResultModalComponent } from '../../shared/test-connection-result-modal/test-connection-result-modal.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { copyName } from '../../shared/utils/utils';
import { openExploreWizard } from '../../south/south-workflows/edit-workflow-modal/edit-workflow-modal.component';
import {
  ConnectorChoice,
  HistoryQueryConnectorsComponent,
  sameConnectorChoice
} from '../history-query-connectors/history-query-connectors.component';
import { EditHistoryQueryItemModalComponent } from '../history-query-items/edit-history-query-item-modal/edit-history-query-item-modal.component';
import { toHistoryQueryItemCommand } from '../history-query-items/history-query-item-command';
import { ImportHistoryQueryItemsModalComponent } from '../history-query-items/import-history-query-items-modal/import-history-query-items-modal.component';
import { HistoryQueryTransformersComponent } from '../history-query-transformers/history-query-transformers.component';
import { toHistoryTransformers, withoutRemovedItems } from '../history-query-transformers/north-to-history-transformers';
import { ResetCacheHistoryQueryModalComponent } from '../reset-cache-history-query-modal/reset-cache-history-query-modal.component';

/**
 * The steps of the history query page, in order: the name and the period first, so that the review can be opened at once when
 * the connectors are copied, then the north step after the items, which its transformers pick from
 */
export const HISTORY_QUERY_STEPS = ['general', 'south', 'items', 'transformers', 'north', 'review'] as const;
/** A new history query starts with the connectors it is created from, chosen along with its name and period */
export type HistoryQueryStep = (typeof HISTORY_QUERY_STEPS)[number] | 'connectors';

/** The steps of a new history query whose connectors are to choose: the general settings are chosen with them */
const STEPS_WITH_CONNECTORS: ReadonlyArray<HistoryQueryStep> = ['connectors', ...HISTORY_QUERY_STEPS.filter(step => step !== 'general')];

/**
 * What the editor opens on: an existing history query to edit, or a new one, created from a duplicated history query, from existing
 * connectors or types of connectors, or from the choice of them
 */
export interface HistoryQueryEdition {
  /** The history query to edit */
  historyQueryId?: string;
  /** The history query a new one duplicates */
  duplicateId?: string;
  /** The existing south connector a new history query is created from */
  southId?: string;
  /** The existing north connector a new history query is created from */
  northId?: string;
  /** The type of the south connector of a new history query */
  southType?: string;
  /** The type of the north connector of a new history query */
  northType?: string;
}

/** What the history query editor opens on, given by whoever opens it (see openHistoryQueryEditor) */
export const HISTORY_QUERY_EDITION = new InjectionToken<HistoryQueryEdition>('HISTORY_QUERY_EDITION');

/** Whether the editor opens on a new history query whose connectors are to choose: not given by the opener, nor by a duplicated query */
function choosesConnectors(edition: HistoryQueryEdition): boolean {
  return (
    !edition.historyQueryId && !edition.duplicateId && !edition.southId && !edition.northId && !edition.southType && !edition.northType
  );
}

/**
 * Opens the history query editor in a modal, on an existing history query or a new one: the returned observable emits the saved
 * history query, or completes without emitting when the modal is dismissed.
 */
export function openHistoryQueryEditor(
  modalService: ModalService,
  injector: Injector,
  edition: HistoryQueryEdition
): Observable<HistoryQueryDTO> {
  return openEditorModal(modalService, injector, EditHistoryQueryComponent, [{ provide: HISTORY_QUERY_EDITION, useValue: edition }]);
}

/** The history query as summed up in the Review step */
interface HistoryQuerySummary {
  general: Array<SettingSummary>;
  southSettings: Array<SettingSummary>;
  items: Array<SettingSummary>;
  northSettings: Array<SettingSummary>;
  caching: Array<SettingSummary>;
  transformers: Array<SettingSummary>;
}

/** Which sides of a new history query are copied from existing connectors (or from the duplicated history query) */
interface CopiedSides {
  south: boolean;
  north: boolean;
}

type HistoryQueryForm = FormGroup<{
  caching: FormGroup<{
    trigger: FormGroup<{
      scanMode: FormControl<ScanModeDTO | null>;
      numberOfElements: FormControl<number>;
      numberOfFiles: FormControl<number>;
    }>;
    throttling: FormGroup<{
      runMinDelay: FormControl<number>;
      maxSize: FormControl<number>;
      maxNumberOfElements: FormControl<number>;
    }>;
    error: FormGroup<{
      retryInterval: FormControl<number>;
      retryCount: FormControl<number>;
      retentionDuration: FormControl<number>;
      maxSize: FormControl<number>;
    }>;
    archive: FormGroup<{
      enabled: FormControl<boolean>;
      retentionDuration: FormControl<number>;
      maxSize: FormControl<number>;
    }>;
  }>;
  northSettings: FormGroup;
  southSettings: FormGroup;
}>;

@Component({
  selector: 'oi-edit-history-query',
  imports: [
    NgTemplateOutlet,
    TranslateDirective,
    SaveButtonComponent,
    DateRangeSelectorComponent,
    OiHelpComponent,
    OIBusNorthTypeEnumPipe,
    OIBusSouthTypeEnumPipe,
    ReactiveFormsModule,
    OI_FORM_VALIDATION_DIRECTIVES,
    OIBusScanModeFormControlComponent,
    OIBusObjectFormControlComponent,
    HistoryQueryTransformersComponent,
    TranslatePipe,
    NgbDropdownItem,
    ItemTableComponent,
    ...ITEM_TABLE_TEMPLATES,
    ModalStepsComponent,
    OIBusSettingsSummaryComponent,
    HistoryQueryConnectorsComponent,
    ItemsMenuComponent
  ],
  templateUrl: './edit-history-query.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [
    {
      provide: OIBUS_FORM_MODE,
      useFactory: (component: EditHistoryQueryComponent) => () => component.mode(),
      deps: [forwardRef(() => EditHistoryQueryComponent)]
    }
  ]
})
export class EditHistoryQueryComponent implements DismissibleEditor {
  private readonly historyQueryService = inject(HistoryQueryService);
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly notificationService = inject(NotificationService);
  private readonly scanModeService = inject(ScanModeService);
  private readonly transformerService = inject(TransformerService);
  private readonly certificateService = inject(CertificateService);
  private readonly modalService = inject(ModalService);
  private readonly activeModal = inject(NgbActiveModal);
  private readonly edition = inject(HISTORY_QUERY_EDITION);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly translateService = inject(TranslateService);
  private readonly currentUserService = inject(CurrentUserService);
  private readonly locale = inject(LOCALE_ID);
  private readonly destroyRef = inject(DestroyRef);
  private readonly formServerTrustService = inject(FormServerTrustService);
  /** The identities of the servers trusted in the form, saved with the history query */
  private readonly serverTrust = {
    south: this.formServerTrustService.track('history-south'),
    north: this.formServerTrustService.track('history-north')
  };

  readonly generalSettingsHelpUrl = this.docsUrlService.resolve('guide/data-flow/history-queries');
  readonly cachingHelpUrl = this.docsUrlService.resolve('guide/north-connectors/common-settings#cache-settings');
  readonly itemSectionHelpUrl = this.docsUrlService.resolve('guide/south-connectors/common-settings#items');

  readonly mode = signal<'create' | 'edit'>('create');
  private historyId = 'create';
  readonly historyQuery = signal<HistoryQueryDTO | null>(null);
  readonly southType = signal<OIBusSouthType | null>(null);
  readonly northType = signal<OIBusNorthType | null>(null);
  readonly northTypeHelpUrl = computed(() => this.docsUrlService.resolve('guide/north-connectors/' + this.northType()));
  readonly southTypeHelpUrl = computed(() => this.docsUrlService.resolve('guide/south-connectors/' + this.southType()));
  private duplicateId = '';
  private fromSouthId = '';
  private fromNorthId = '';
  readonly state = new ObservableState();
  private readonly loadedScanModes = signal<Array<ScanModeDTO>>([]);
  /** With the scan modes created from this page: the lists are loaded once, not to reinitialize the form */
  readonly scanModes = computed(() => withCreated(this.loadedScanModes(), this.scanModeService.created()));
  readonly transformers = signal<Array<TransformerDTO>>([]);
  private readonly loadedCertificates = signal<Array<CertificateDTO>>([]);
  /** With the certificates created from this page: the lists are loaded once, not to reinitialize the form */
  readonly certificates = computed(() => withCreated(this.loadedCertificates(), this.certificateService.created()));
  readonly northManifest = signal<NorthConnectorManifest | null>(null);
  // Raw files are counted by the files trigger, every other content type by the elements trigger
  readonly handlesFiles = computed(() => this.northManifest()?.types.includes('file') ?? true);
  readonly handlesElements = computed(() => this.northManifest()?.types.some(type => type !== 'file') ?? true);
  readonly southManifest = signal<SouthConnectorManifest | null>(null);
  private existingHistoryQueries: Array<HistoryQueryLightDTO> = [];

  /**
   * The name, description and period of the history query: chosen with the connectors on the first step of a new one, before
   * the form of the connector settings is built, and kept when other connectors are chosen
   */
  readonly generalForm = this.fb.group({
    name: this.fb.control('', { validators: [Validators.required, this.checkUniqueness()] }),
    description: '',
    queryTimeRange: this.fb.group({
      dateRange: this.fb.control<DateRange>(
        { startTime: DateTime.now().minus({ days: 1 }).toUTC().toISO()!, endTime: DateTime.now().toUTC().toISO()! },
        Validators.required
      ),
      maxReadInterval: [3600, Validators.required],
      readDelay: [200, Validators.required]
    })
  });
  /** Whether the reading in chunks (max read interval and read delay) shows, folded behind a summary until opened */
  readonly readInChunksOpen = signal(false);

  /** Built along with the manifests */
  readonly form = signal<HistoryQueryForm | null>(null);
  /** The last change of the form (value, status, touched...) */
  private readonly formEvent = signal<unknown>(null);
  /**
   * Whether the settings of the form send credentials without TLS (see `southSendsCredentialsInClear`): only a warning, the network may be
   * trusted. A secret left empty while editing, which keeps the saved one, is not counted: the page of the connector
   * tells it from the saved settings.
   */
  readonly southSendsCredentialsInClear = computed(() => {
    this.formEvent();
    const manifest = this.southManifest();
    const form = this.form();
    return !!manifest && !!form && southSendsCredentialsInClear(manifest.id, extractFormValue(form.value.southSettings) as SouthSettings);
  });
  /**
   * The options of the South connection string of the form (MongoDB, ODBC, OLE DB) turning off the validation of the
   * certificate of the server or the encryption, joined (see `southConnectionStringWeakensTls`)
   */
  readonly southConnectionStringWeakeningOptions = computed(() => {
    this.formEvent();
    const manifest = this.southManifest();
    const form = this.form();
    return manifest && form
      ? southConnectionStringWeakensTls(manifest.id, extractFormValue(form.value.southSettings) as SouthSettings).join(', ')
      : '';
  });
  /** Whether the North settings of the form send credentials without TLS (see `southSendsCredentialsInClear`) */
  readonly northSendsCredentialsInClear = computed(() => {
    this.formEvent();
    const manifest = this.northManifest();
    const form = this.form();
    return !!manifest && !!form && northSendsCredentialsInClear(manifest.id, extractFormValue(form.value.northSettings) as NorthSettings);
  });

  readonly choosesConnectors = choosesConnectors(this.edition);
  /** The connectors the form was built with, to rebuild it only when other ones are chosen */
  private readonly appliedChoice = signal<ConnectorChoice | null>(null);
  /** The sides of a new history query copied from existing connectors: none for an edited one */
  private readonly copiedSides = computed<CopiedSides>(() => {
    if (this.edition.historyQueryId) {
      return { south: false, north: false };
    }
    if (this.edition.duplicateId) {
      return { south: true, north: true };
    }
    const choice = this.choosesConnectors ? this.appliedChoice() : { southId: this.edition.southId, northId: this.edition.northId };
    return { south: !!choice?.southId, north: !!choice?.northId };
  });
  /**
   * The steps of the settings copied from existing connectors, which Next passes over: the connection and the items of a copied
   * South, the connection of a copied North, and the transformers when both are copied (the North ones apply to the South items)
   */
  readonly copiedSteps = computed<Array<HistoryQueryStep>>(() => {
    const copied = this.copiedSides();
    return [
      ...(copied.south ? (['south', 'items'] as const) : []),
      ...(copied.south && copied.north ? (['transformers'] as const) : []),
      ...(copied.north ? (['north'] as const) : [])
    ];
  });
  /** The names of the existing connectors copied, told in the review */
  readonly copiedFrom = signal<{ south: string | null; north: string | null }>({ south: null, north: null });
  readonly steps = new WizardSteps<HistoryQueryStep>(
    this.choosesConnectors ? STEPS_WITH_CONNECTORS : HISTORY_QUERY_STEPS,
    step => this.stepControls(step),
    this.formEvent,
    this.choosesConnectors,
    this.copiedSteps
  );
  /** The step of the name and the period: the first one */
  readonly generalStep: HistoryQueryStep = this.choosesConnectors ? 'connectors' : 'general';
  private readonly connectorsStep = viewChild(HistoryQueryConnectorsComponent);
  /** The connectors chosen in the first step, given to the page, which loads them */
  private readonly connectorChoice = new Subject<ConnectorChoice>();
  /** The step to open once the chosen connectors are loaded */
  private stepAfterConnectors: HistoryQueryStep = HISTORY_QUERY_STEPS[0];
  /** A new history query is saved from the last step, an edited one from any step */
  readonly canSave = computed(() => this.mode() === 'edit' || this.steps.isLast());

  readonly inMemoryTransformersWithOptions = signal<Array<HistoryTransformerDTOWithOptions>>([]);
  readonly scanModeAttribute: OIBusScanModeAttribute = {
    type: 'scan-mode',
    key: 'scanMode',
    translationKey: 'north.caching.trigger.schedule',
    acceptableType: 'POLL',
    validators: [{ type: 'REQUIRED', arguments: [] }],
    displayProperties: {
      row: 0,
      columns: 4,
      displayInViewMode: true
    }
  };

  /** The items of the history query, saved with it */
  readonly inMemoryItems = signal<Array<HistoryQueryItemCommandDTO>>([]);
  private readonly itemTable = viewChild(ItemTableComponent);
  /** The selected items, by name */
  readonly selectedItems = signal<ReadonlyMap<string, HistoryQueryItemCommandDTO>>(new Map());

  /** The history query as summed up in the Review step */
  readonly reviewSummary = computed<HistoryQuerySummary>(() => {
    this.formEvent();
    this.inMemoryItems();
    this.inMemoryTransformersWithOptions();
    return this.summarizeHistoryQuery();
  });
  /** The history query as it was when opened for edition, to show what changed in the Review step: null for a new one */
  readonly savedSummary = signal<HistoryQuerySummary | null>(null);
  /** The items and transformers as they were when the history query was opened for edition */
  private readonly savedItems = signal<Array<HistoryQueryItemCommandDTO>>([]);
  private readonly savedTransformers = signal<Array<HistoryTransformerDTOWithOptions>>([]);
  /** What changed in the items and transformers since the history query was saved: null for a new one */
  readonly itemChanges = computed(() => (this.savedSummary() ? compareLists(this.inMemoryItems(), this.savedItems()) : null));
  readonly transformerChanges = computed(() =>
    this.savedSummary() ? compareLists(this.inMemoryTransformersWithOptions(), this.savedTransformers()) : null
  );
  /** How many settings, items and transformers changed since the history query was saved: null for a new one */
  readonly changeCount = computed(() => {
    const saved = this.savedSummary();
    const itemChanges = this.itemChanges();
    const transformerChanges = this.transformerChanges();
    if (!saved || !itemChanges || !transformerChanges) {
      return null;
    }
    const summary = this.reviewSummary();
    return (
      countChanges(compareSettings(summary.general, saved.general)) +
      countChanges(compareSettings(summary.southSettings, saved.southSettings)) +
      countChanges(compareSettings(summary.northSettings, saved.northSettings)) +
      countChanges(compareSettings(summary.caching, saved.caching)) +
      itemChanges.added +
      itemChanges.changed +
      itemChanges.removed +
      transformerChanges.added +
      transformerChanges.changed +
      transformerChanges.removed
    );
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.serverTrust.south.destroy();
      this.serverTrust.north.destroy();
    });
    combineLatest([
      this.scanModeService.list().pipe(first()),
      this.certificateService.list().pipe(first()),
      this.transformerService.list(),
      this.historyQueryService.list()
    ])
      .pipe(
        takeUntilDestroyed(),
        switchMap(([scanModes, certificates, transformers, historyQueries]) => {
          this.loadedScanModes.set(scanModes.filter(scanMode => scanMode.id !== 'subscription'));
          this.loadedCertificates.set(certificates);
          this.transformers.set(transformers);
          this.existingHistoryQueries = historyQueries;
          this.generalForm.controls.name.updateValueAndValidity();

          // if there is a History ID, we are editing a History Query
          if (this.edition.historyQueryId) {
            this.mode.set('edit');
            this.historyId = this.edition.historyQueryId;
            return combineLatest([this.historyQueryService.findById(this.edition.historyQueryId), of(null), of(null)]);
          }
          this.mode.set('create');
          this.historyId = 'create';
          if (this.edition.duplicateId) {
            this.duplicateId = this.edition.duplicateId;
            return combineLatest([this.historyQueryService.findById(this.edition.duplicateId), of(null), of(null)]);
          }
          // the connectors are chosen in the first step, unless the opener gives them
          const choice$: Observable<ConnectorChoice> = this.choosesConnectors
            ? this.connectorChoice
            : of({
                southId: this.edition.southId ?? null,
                northId: this.edition.northId ?? null,
                southType: this.edition.southType ?? null,
                northType: this.edition.northType ?? null
              });
          return choice$.pipe(switchMap(choice => this.loadConnectors(choice)));
        }),
        switchMap(([historyQuery, northConnector, southConnector]) => {
          this.historyQuery.set(historyQuery);

          // creating/duplicating a history query
          if (historyQuery) {
            if (this.duplicateId) {
              this.copiedFrom.set({ south: historyQuery.name, north: historyQuery.name });
              // a copy needs its own name
              historyQuery.name = copyName(
                historyQuery.name,
                this.existingHistoryQueries.map(existing => existing.name),
                this.translateService
              );
            }
            this.southType.set(historyQuery.southType);
            this.northType.set(historyQuery.northType);
            this.inMemoryItems.set(
              historyQuery.items.map(
                item =>
                  ({
                    id: this.duplicateId ? `temp_${item.id}` : item.id, // temp id id used to create items and use this id to reference them from transformers
                    name: item.name,
                    description: item.description,
                    enabled: item.enabled,
                    settings: item.settings
                  }) as HistoryQueryItemCommandDTO
              )
            );
            this.inMemoryTransformersWithOptions.set(
              historyQuery.northTransformers.map(element => ({
                id: this.duplicateId ? `temp_${element.id}` : element.id, // temp id is used to create new transformers and manage through the id transformer from list
                items: element.items.map(item => ({
                  ...item,
                  id: this.duplicateId ? `temp_${item.id}` : item.id // use temp id that should match item id with temp from previous map loop
                })),
                transformer: element.transformer,
                options: element.options,
                retrieveSecretsFromTransformer: this.duplicateId ? secretsSource(element) : undefined
              }))
            );
          }
          // creating new from an existing south and north connector
          else {
            // another choice of connectors starts the history query over
            this.fromSouthId = '';
            this.fromNorthId = '';
            this.copiedFrom.set({ south: southConnector?.name ?? null, north: northConnector?.name ?? null });
            this.inMemoryItems.set([]);
            this.inMemoryTransformersWithOptions.set([]);
            if (southConnector) {
              this.southType.set(southConnector.type);
              this.fromSouthId = southConnector.id;
              this.inMemoryItems.set(
                southConnector.items.map(
                  item =>
                    ({
                      id: `temp_${item.id}`,
                      name: item.name,
                      description: item.description,
                      enabled: item.enabled,
                      settings: item.settings
                    }) as HistoryQueryItemCommandDTO
                )
              );
            }
            if (northConnector) {
              this.northType.set(northConnector.type);
              this.fromNorthId = northConnector.id;
              // only keep transformers attached to the south used to create the history query. Otherwise, the transformers are not useful for this history
              this.inMemoryTransformersWithOptions.set(
                southConnector ? toHistoryTransformers(northConnector.transformers, southConnector) : []
              );
            }
          }
          return combineLatest([
            this.northConnectorService.getNorthManifest(this.northType()!),
            this.southConnectorService.getSouthManifest(this.southType()!),
            of(southConnector),
            of(northConnector)
          ]);
        })
      )
      .subscribe(([northManifest, southManifest, southConnector, northConnector]) => {
        if (!northManifest || !southManifest) {
          return;
        }
        this.northManifest.set(northManifest);
        this.southManifest.set(southManifest);
        this.buildForm(northConnector, southConnector);
        if (this.steps.current() === 'connectors') {
          this.steps.current.set(this.stepAfterConnectors);
        }
      });

    this.generalForm.events.pipe(takeUntilDestroyed()).subscribe(event => this.formEvent.set(event));
    // the errors of the connectors step are flagged like those of the history query form
    effect(onCleanup => {
      const subscription = this.connectorsStep()?.createForm.events.subscribe(event => this.formEvent.set(event));
      onCleanup(() => subscription?.unsubscribe());
    });
  }

  /** The chosen connectors, with their types: the settings, items and transformers of existing ones are copied */
  private loadConnectors(choice: ConnectorChoice) {
    if (!choice.southId) {
      this.southType.set((choice.southType as OIBusSouthType) || null);
    }
    if (!choice.northId) {
      this.northType.set((choice.northType as OIBusNorthType) || null);
    }
    return combineLatest([
      of(null),
      choice.northId ? this.northConnectorService.findById(choice.northId) : of(null),
      choice.southId ? this.southConnectorService.findById(choice.southId) : of(null)
    ]);
  }

  /**
   * Opens the next step, passing over the settings copied from existing connectors: the first one, the connectors, loads the
   * chosen connectors before
   */
  nextStep() {
    this.revealInvalidReading();
    if (this.steps.current() === 'connectors') {
      this.applyConnectors(null);
    } else {
      this.steps.next();
    }
  }

  /** Opens a step of the steps bar: leaving the connectors step loads the chosen connectors, as Next does */
  goTo(step: HistoryQueryStep) {
    if (this.steps.current() === 'connectors' && step !== 'connectors') {
      this.applyConnectors(step);
    } else {
      this.steps.current.set(step);
    }
  }

  /**
   * Loads the chosen connectors, then opens the given step, or the one Next opens with these connectors. The history query is
   * built again when other connectors are chosen, which the user confirms once it has been built: its settings, items and
   * transformers start over.
   */
  private applyConnectors(step: HistoryQueryStep | null) {
    const connectorsStep = this.connectorsStep();
    if (!connectorsStep || connectorsStep.createForm.invalid || this.generalForm.invalid) {
      // shows the errors, without leaving the step
      this.steps.next();
      return;
    }
    const choice = connectorsStep.choice();
    if (this.form() && sameConnectorChoice(choice, this.appliedChoice())) {
      this.steps.current.set(step ?? this.steps.following('connectors'));
      return;
    }
    const apply = () => {
      this.appliedChoice.set(choice);
      // the steps passed over depend on the connectors chosen
      this.stepAfterConnectors = step ?? this.steps.following('connectors');
      this.form.set(null);
      this.connectorChoice.next(choice);
    };
    if (this.form()) {
      this.confirmationService.confirm({ messageKey: 'history-query.steps.confirm-connectors-change', danger: true }).subscribe(apply);
    } else {
      apply();
    }
  }

  private checkUniqueness(): ValidatorFn {
    return (control: AbstractControl): ValidationErrors | null => {
      const value = (control.value ?? '').toString().trim().toLowerCase();
      if (!value) {
        return null;
      }

      const editedHistoryQuery = this.historyQuery();
      const isDuplicate = this.existingHistoryQueries.some(historyQuery => {
        if (editedHistoryQuery && historyQuery.id === editedHistoryQuery.id) {
          return false;
        }
        return historyQuery.name.trim().toLowerCase() === value;
      });

      return isDuplicate ? { mustBeUnique: true } : null;
    };
  }

  private buildForm(northConnector: NorthConnectorDTO | null, southConnector: SouthConnectorDTO | null) {
    const form: HistoryQueryForm = this.fb.group({
      caching: this.fb.group({
        trigger: this.fb.group({
          scanMode: this.fb.control<ScanModeDTO | null>(null, Validators.required),
          numberOfElements: [1_000, Validators.required],
          numberOfFiles: [1, Validators.required]
        }),
        throttling: this.fb.group({
          runMinDelay: [200, Validators.required],
          maxSize: [0, [Validators.required, Validators.min(0)]],
          maxNumberOfElements: [10_000, Validators.required]
        }),
        error: this.fb.group({
          retryInterval: [5_000, Validators.required],
          retryCount: [3, Validators.required],
          retentionDuration: [0, Validators.required],
          maxSize: [0, [Validators.required, Validators.min(0)]]
        }),
        archive: this.fb.group({
          enabled: [false, Validators.required],
          retentionDuration: [72, Validators.required],
          maxSize: [0, [Validators.required, Validators.min(0)]]
        })
      }),
      northSettings: this.fb.group({}),
      southSettings: this.fb.group({})
    });
    this.form.set(form);
    const northManifest = this.northManifest()!;
    for (const attribute of northManifest.settings.attributes) {
      addAttributeToForm(this.fb, form.controls.northSettings, attribute);
    }
    addEnablingConditions(form.controls.northSettings, northManifest.settings.enablingConditions);

    const southManifest = this.southManifest()!;
    for (const attribute of southManifest.settings.attributes) {
      addAttributeToForm(this.fb, form.controls.southSettings, attribute);
    }
    addEnablingConditions(form.controls.southSettings, southManifest.settings.enablingConditions);

    // if we have a history query, we initialize the values
    const historyQuery = this.historyQuery();
    if (historyQuery) {
      // used to have the same ref
      historyQuery.caching.trigger.scanMode = this.scanModes().find(element => element.id === historyQuery.caching.trigger.scanMode.id)!;
      form.patchValue(historyQuery);
      this.generalForm.reset({
        name: historyQuery.name,
        description: historyQuery.description,
        queryTimeRange: {
          dateRange: {
            startTime: historyQuery.queryTimeRange.startTime,
            endTime: historyQuery.queryTimeRange.endTime
          },
          maxReadInterval: historyQuery.queryTimeRange.maxReadInterval,
          readDelay: historyQuery.queryTimeRange.readDelay
        }
      });
    } else {
      if (southConnector) {
        form.patchValue({ southSettings: southConnector.settings });
      }
      if (northConnector) {
        // used to have the same ref
        northConnector.caching.trigger.scanMode = this.scanModes().find(
          element => element.id === northConnector.caching.trigger.scanMode.id
        )!;
        form.patchValue({ northSettings: northConnector.settings, caching: northConnector.caching });
      }
      // we should provoke all value changes to make sure fields are properly hidden and disabled
      form.setValue(form.getRawValue());
    }

    form.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => this.formEvent.set(event));
    // The identities trusted in the form are tied to its settings: a new form (other connector types) trusts none
    this.serverTrust.south.reset();
    this.serverTrust.north.reset();
    form.controls.southSettings.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.serverTrust.south.settingsChanged(form.controls.southSettings.getRawValue()));
    form.controls.northSettings.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.serverTrust.north.settingsChanged(form.controls.northSettings.getRawValue()));
    if (this.mode() === 'edit') {
      this.savedSummary.set(this.summarizeHistoryQuery());
      this.savedItems.set(structuredClone(this.inMemoryItems()));
      this.savedTransformers.set(structuredClone(this.inMemoryTransformersWithOptions()));
    }
  }

  /** The history query as currently edited, summed up: see `reviewSummary` */
  private summarizeHistoryQuery(): HistoryQuerySummary {
    const form = this.form();
    const southManifest = this.southManifest();
    const northManifest = this.northManifest();
    if (!form || !southManifest || !northManifest) {
      return { general: [], southSettings: [], items: [], northSettings: [], caching: [], transformers: [] };
    }
    const value = form.getRawValue();
    const general = this.generalForm.getRawValue();
    const timeRange = general.queryTimeRange;
    const timeRangeControls = this.generalForm.controls.queryTimeRange.controls;
    const instant = (time: string | undefined) =>
      time ? formatDateTime(time, this.locale, this.currentUserService.getTimezone(), 'mediumWithSeconds') : null;
    const duration = (raw: number | null, unitKey: string) =>
      raw === null || raw === undefined ? null : `${raw} ${this.translateService.instant(unitKey)}`;
    const settingsContext = (group: FormGroup) => ({
      translateService: this.translateService,
      scanModes: this.scanModes(),
      certificates: this.certificates(),
      isInvalid: (path: Array<string>) => group.get(path)?.invalid ?? false
    });
    return {
      general: [
        { kind: 'text', labelKey: 'history-query.name', text: general.name || null, invalid: this.generalForm.controls.name.invalid },
        { kind: 'text', labelKey: 'history-query.description', text: general.description || null },
        {
          kind: 'text',
          labelKey: 'history-query.query-time-range.start',
          text: instant(timeRange.dateRange?.startTime),
          invalid: timeRangeControls.dateRange.invalid
        },
        {
          kind: 'text',
          labelKey: 'history-query.query-time-range.end',
          text: instant(timeRange.dateRange?.endTime),
          invalid: timeRangeControls.dateRange.invalid
        },
        {
          kind: 'text',
          labelKey: 'history-query.query-time-range.max-read-interval',
          text: duration(timeRange.maxReadInterval, 'common.unit.s'),
          invalid: timeRangeControls.maxReadInterval.invalid
        },
        {
          kind: 'text',
          labelKey: 'history-query.query-time-range.read-delay',
          text: duration(timeRange.readDelay, 'common.unit.ms'),
          invalid: timeRangeControls.readDelay.invalid
        }
      ],
      southSettings: summarizeSettings(
        southManifest.settings,
        extractFormValue(form.value.southSettings),
        settingsContext(form.controls.southSettings)
      ),
      items: [{ kind: 'text', labelKey: 'history-query.items.title', text: String(this.inMemoryItems().length) }],
      northSettings: summarizeSettings(
        northManifest.settings,
        extractFormValue(form.value.northSettings),
        settingsContext(form.controls.northSettings)
      ),
      caching: summarizeCaching(value.caching, this.translateService, path => form.controls.caching.get(path)?.invalid ?? false),
      transformers: [
        {
          kind: 'table',
          labelKey: 'history-query.transformers.title',
          columnKeys: ['north.transformers.source', 'history-query.transformers.transformer'],
          rows: this.inMemoryTransformersWithOptions().map(element => [
            this.transformerSource(element),
            transformerName(element.transformer, this.translateService)
          ])
        }
      ]
    };
  }

  /** The items a transformer applies to, as shown in the transformer list */
  private transformerSource(transformer: HistoryTransformerDTOWithOptions): string {
    switch (transformer.items.length) {
      case 0:
        return this.translateService.instant('configuration.oibus.manifest.transformers.all-items-selected');
      case 1:
        return transformer.items[0].name;
      default:
        return this.translateService.instant('configuration.oibus.manifest.transformers.several-items-selected', {
          numberOfItems: transformer.items.length
        });
    }
  }

  /** Pressing Enter in a field submits the form, whether the Save button shows or not */
  onEnter(event: Event) {
    if (submitsOnEnter(event)) {
      event.preventDefault();
      this.submitStep();
    }
  }

  /** Submitting the form (e.g. pressing Enter) saves the history query once it can be, and opens the next step before. */
  submitStep() {
    if (this.canSave()) {
      this.save();
    } else {
      this.nextStep();
    }
  }

  /** The controls edited in each step */
  private stepControls(step: HistoryQueryStep): Array<AbstractControl> {
    if (step === 'connectors') {
      const connectorsStep = this.connectorsStep();
      return connectorsStep ? [connectorsStep.createForm, this.generalForm] : [];
    }
    if (step === 'general') {
      return [this.generalForm];
    }
    const form = this.form();
    if (!form) {
      return [];
    }
    switch (step) {
      case 'south':
        return [form.controls.southSettings];
      case 'north':
        return [form.controls.northSettings, form.controls.caching];
      case 'items':
      case 'transformers':
      case 'review':
        return [];
    }
  }

  canDismiss(): boolean | Promise<boolean> {
    if (this.form()?.dirty || this.generalForm.dirty) {
      return firstValueFrom(this.unsavedChangesConfirmation.confirmUnsavedChanges(), { defaultValue: false });
    }
    return true;
  }

  /** Closes the editor, once the user confirms losing the unsaved changes */
  cancel() {
    this.activeModal.dismiss();
  }

  createOrUpdateHistoryQuery(command: HistoryQueryCommandDTO, resetCache: boolean): void {
    let createOrUpdate: Observable<HistoryQueryDTO>;
    // if we are editing
    if (this.mode() === 'edit') {
      const historyQueryId = this.historyQuery()!.id;
      createOrUpdate = this.historyQueryService.update(historyQueryId, command, resetCache).pipe(
        tap(() => {
          this.notificationService.success('history-query.updated', {
            name: command.name
          });
          this.form()?.markAsPristine();
          this.generalForm.markAsPristine();
        }),
        switchMap(() => this.historyQueryService.findById(historyQueryId))
      );
    } else {
      createOrUpdate = this.historyQueryService.create(command, this.fromSouthId, this.fromNorthId, this.duplicateId).pipe(
        tap(() => {
          this.notificationService.success('history-query.created', {
            name: command.name
          });
          this.form()?.markAsPristine();
          this.generalForm.markAsPristine();
        })
      );
    }
    createOrUpdate.pipe(this.state.pendingUntilFinalization()).subscribe(historyQuery => this.activeModal.close(historyQuery));
  }

  save() {
    const form = this.form();
    if (!form?.valid || !this.generalForm.valid) {
      this.revealInvalidReading();
      this.steps.showFirstInvalid();
      return;
    }

    const formValue = form.value;
    const general = this.generalForm.getRawValue();
    const command = {
      name: general.name,
      description: general.description,
      queryTimeRange: {
        startTime: general.queryTimeRange.dateRange.startTime,
        endTime: general.queryTimeRange.dateRange.endTime,
        maxReadInterval: general.queryTimeRange.maxReadInterval,
        readDelay: general.queryTimeRange.readDelay
      },
      southType: this.southType() as OIBusSouthType,
      southSettings: formValue.southSettings,
      northType: this.northType() as OIBusNorthType,
      northSettings: formValue.northSettings,
      caching: {
        trigger: {
          scanModeId: formValue.caching!.trigger!.scanMode!.id!,
          scanModeName: null,
          numberOfElements: formValue.caching!.trigger!.numberOfElements!,
          numberOfFiles: formValue.caching!.trigger!.numberOfFiles!
        },
        throttling: {
          runMinDelay: formValue.caching!.throttling!.runMinDelay!,
          maxSize: formValue.caching!.throttling!.maxSize!,
          maxNumberOfElements: formValue.caching!.throttling!.maxNumberOfElements!
        },
        error: {
          retryInterval: formValue.caching!.error!.retryInterval!,
          retryCount: formValue.caching!.error!.retryCount!,
          retentionDuration: formValue.caching!.error!.retentionDuration!,
          maxSize: formValue.caching!.error!.maxSize!
        },
        archive: {
          enabled: formValue.caching!.archive!.enabled!,
          retentionDuration: formValue.caching!.archive!.retentionDuration!,
          maxSize: formValue.caching!.archive!.maxSize!
        }
      },
      items: this.inMemoryItems(),
      northTransformers: this.inMemoryTransformersWithOptions().map(element => ({
        id: element.id,
        transformerId: element.transformer.id,
        options: element.options,
        retrieveSecretsFromTransformer: element.retrieveSecretsFromTransformer,
        items: element.items.map(item => ({
          id: item.id,
          name: item.name,
          enabled: item.enabled
        }))
      })),
      southServerTrust: this.serverTrust.south.command(),
      northServerTrust: this.serverTrust.north.command()
    } as HistoryQueryCommandDTO;

    if (this.mode() === 'edit') {
      const modalRef = this.modalService.open(ResetCacheHistoryQueryModalComponent);
      modalRef.result.subscribe(resetCache => {
        this.createOrUpdateHistoryQuery(command, resetCache);
      });
    } else {
      this.createOrUpdateHistoryQuery(command, false);
    }
  }

  /** Unfolds the reading in chunks when one of its settings is invalid, so that its error shows */
  private revealInvalidReading() {
    const controls = this.generalForm.controls.queryTimeRange.controls;
    this.readInChunksOpen.update(open => open || controls.maxReadInterval.invalid || controls.readDelay.invalid);
  }

  updateInMemoryTransformers(transformersWithOptions: Array<HistoryTransformerDTOWithOptions> | null) {
    if (transformersWithOptions) {
      this.inMemoryTransformersWithOptions.set(transformersWithOptions);
    } else {
      // When child signals backend update, refresh current connector view and in-memory cache
      this.historyQueryService.findById(this.historyQuery()!.id).subscribe(historyQuery => {
        this.historyQuery.set(JSON.parse(JSON.stringify(historyQuery)));
        this.inMemoryTransformersWithOptions.set([...historyQuery.northTransformers]);
      });
    }
  }

  test(type: 'south' | 'north') {
    // Only validate the relevant settings group depending on type
    if (type === 'south') {
      this.form()?.controls.southSettings.markAllAsTouched();
      if (!this.form()?.controls.southSettings.valid) return;
    } else {
      this.form()?.controls.northSettings.markAllAsTouched();
      if (!this.form()?.controls.northSettings.valid) return;
    }

    const historyQueryId = this.historyQuery()?.id ?? null;
    let command: SouthConnectorCommandDTO | NorthConnectorCommandDTO;
    let fromConnectorId;

    if (type === 'south') {
      command = this.southConnectorCommand;
      fromConnectorId = this.fromSouthId;
    } else {
      command = this.northConnectorCommand;
      fromConnectorId = this.fromNorthId;
    }

    const modalRef = this.modalService.open(TestConnectionResultModalComponent);
    const component: TestConnectionResultModalComponent = modalRef.componentInstance;
    if ((type === 'south' ? this.southManifest() : this.northManifest())?.serverIdentity) {
      // kept in the form, saved with the history query
      const serverTrust = this.serverTrust[type];
      const savedServerTrust = type === 'south' ? this.historyQuery()?.southServerTrust : this.historyQuery()?.northServerTrust;
      component.allowServerTrust({
        trusted: serverTrust.identity ?? savedServerTrust?.identity ?? null,
        trust: identity => {
          serverTrust.trust(
            identity,
            (type === 'south' ? this.form()!.controls.southSettings : this.form()!.controls.northSettings).getRawValue()
          );
          return of(undefined);
        }
      });
    }
    component.runHistoryQueryTest(type, historyQueryId, command.settings, command.type, fromConnectorId ? fromConnectorId : null);
  }

  explore() {
    // Explore: only validate the south settings, like the test connection button, opening their step to fix them
    this.form()?.controls.southSettings.markAllAsTouched();
    if (!this.form()?.controls.southSettings.valid) {
      this.steps.current.set('south');
      return;
    }

    const historyQueryId = this.historyQuery()?.id ?? null;
    const fromSouthId = this.fromSouthId || null;
    const southCommand = this.southConnectorCommand;
    // the items of the checked nodes can be added, with the discovery defaults of the connector: there is no synchronisation
    openExploreWizard(this.modalService, {
      southId: historyQueryId || 'create',
      exploreConnectorId: historyQueryId,
      exploreApi: {
        start: (settings, type) => this.historyQueryService.startExplore(historyQueryId || 'create', settings, type, fromSouthId),
        browse: (sessionId, parentId) => this.historyQueryService.browseExplore(historyQueryId || 'create', sessionId, parentId),
        close: sessionId => this.historyQueryService.closeExplore(historyQueryId || 'create', sessionId)
      },
      southSettings: southCommand.settings,
      manifest: this.southManifest()!,
      existingItems: this.inMemoryItems(),
      discover: (discoveryScope, itemFieldMapping) =>
        this.historyQueryService.discoverItems(
          historyQueryId || 'create',
          southCommand.type,
          southCommand.settings,
          discoveryScope,
          itemFieldMapping,
          fromSouthId
        )
    }).subscribe(result => {
      if (result.kind === 'items') {
        this.inMemoryItems.update(items => [...items, ...result.commands.map(command => toHistoryQueryItemCommand(command))]);
        this.itemTable()?.goToFirstPage();
      } else if (result.kind === 'item') {
        // the item the tables checked give, which the item modal completes
        this.openItemCreation(null, toHistoryQueryItemCommand(result.command));
      }
    });
  }

  private get southConnectorCommand() {
    const formValue = this.form()!.value;
    return {
      type: this.southManifest()!.id,
      settings: formValue.southSettings,
      items: this.inMemoryItems()
    } as SouthConnectorCommandDTO;
  }

  private get northConnectorCommand() {
    const formValue = this.form()!.value;

    return {
      type: this.northManifest()!.id,
      settings: formValue.northSettings,
      caching: formValue.caching
    } as NorthConnectorCommandDTO;
  }

  addItem() {
    this.openItemCreation(null);
  }

  /**
   * Opens the modal for a new item, and again after each item added with "add another".
   * @param previousItem the item added just before, whose shared settings the new one starts with
   */
  private openItemCreation(previousItem: HistoryQueryItemCommandDTO | null, prefill: HistoryQueryItemCommandDTO | null = null) {
    const modalRef = this.modalService.open(EditHistoryQueryItemModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const component: EditHistoryQueryItemModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component: EditHistoryQueryItemModalComponent = modalRef.componentInstance;
    component.directSave.set(false);
    component.inMemoryTransformers.set(this.inMemoryTransformersWithOptions());
    component.prepareForCreation(
      this.inMemoryItems(),
      this.historyId,
      this.fromSouthId,
      this.southConnectorCommand,
      this.southManifest()!,
      previousItem,
      prefill
    );
    modalRef.result.subscribe((command: HistoryQueryItemCommandDTO) => {
      this.inMemoryItems.update(items => [...items, command]);
      // opened on the items updated above, so that the next item can't take the name of this one
      if (component.addAnother) {
        this.openItemCreation(command);
      }
    });
  }

  duplicateItem(item: HistoryQueryItemCommandDTO) {
    const modalRef = this.modalService.open(EditHistoryQueryItemModalComponent, { size: 'xl', backdrop: 'static' });
    const component: EditHistoryQueryItemModalComponent = modalRef.componentInstance;
    component.directSave.set(false);
    component.inMemoryTransformers.set(this.inMemoryTransformersWithOptions());
    component.prepareForCopy(
      this.inMemoryItems(),
      item,
      this.historyId,
      this.fromSouthId,
      this.southConnectorCommand,
      this.southManifest()!
    );
    modalRef.result.subscribe((command: HistoryQueryItemCommandDTO) => {
      this.inMemoryItems.update(items => [...items, command]);
    });
  }

  editItem(item: HistoryQueryItemCommandDTO) {
    const modalRef = this.modalService.open(EditHistoryQueryItemModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const component: EditHistoryQueryItemModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component: EditHistoryQueryItemModalComponent = modalRef.componentInstance;
    component.directSave.set(false);
    component.inMemoryTransformers.set(this.inMemoryTransformersWithOptions());
    const tableIndex = findItemIndex(this.inMemoryItems(), item);
    component.prepareForEdition(
      this.inMemoryItems(),
      item,
      this.historyId,
      this.fromSouthId,
      this.southConnectorCommand,
      this.southManifest()!,
      tableIndex
    );
    modalRef.result.subscribe((command: HistoryQueryItemCommandDTO) => {
      this.inMemoryItems.update(items => items.map((element, index) => (index === tableIndex ? command : element)));
    });
  }

  deleteItem(item: HistoryQueryItemCommandDTO) {
    this.confirmationService.confirm({ messageKey: 'history-query.items.confirm-deletion', danger: true }).subscribe(() => {
      this.inMemoryItems.update(items => items.filter(i => i.name !== item.name));
      this.removeItemsFromTransformers();
    });
  }

  deleteAllItems() {
    this.confirmationService.confirm({ messageKey: 'history-query.items.confirm-delete-all', danger: true }).subscribe(() => {
      this.inMemoryItems.set([]);
      this.removeItemsFromTransformers();
      this.itemTable()?.goToFirstPage();
    });
  }

  /** The transformers cannot refer to items which are no longer in the history query: it could not be saved */
  private removeItemsFromTransformers() {
    this.inMemoryTransformersWithOptions.update(transformers => withoutRemovedItems(transformers, this.inMemoryItems()));
  }

  exportItems() {
    const modalRef = this.modalService.open(ExportItemModalComponent, { backdrop: 'static' });
    const filename = `${this.historyQuery()?.name || 'items'}`;
    modalRef.componentInstance.prepare(filename);
    modalRef.result.subscribe(response => {
      if (!response) return;
      if (this.historyId === 'create') {
        this.historyQueryService
          .itemsToCsv(this.southManifest()!.id, this.inMemoryItems(), response.filename, response.delimiter)
          .subscribe();
      } else {
        this.historyQueryService.exportItems(this.historyId, response.filename, response.delimiter).subscribe();
      }
    });
  }

  importItems() {
    const modalRef = this.modalService.open(ImportHistoryQueryItemsModalComponent, { size: 'xl', backdrop: 'static' });
    const expectedHeaders = ['name', 'enabled'];
    const optionalHeaders: Array<string> = ['description', 'scanMode'];
    const settingsAttribute = this.southManifest()!.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    settingsAttribute.attributes.forEach(setting => {
      if (settingsAttribute.enablingConditions.find(element => element.targetPathFromRoot === setting.key)) {
        optionalHeaders.push(`settings_${setting.key}`);
      } else {
        expectedHeaders.push(`settings_${setting.key}`);
      }
    });

    const checkFn = (file: File, delimiter: string, deleteItemsNotPresent: boolean) =>
      this.historyQueryService.checkImportItems(this.southManifest()!.id, this.inMemoryItems(), file, delimiter, deleteItemsNotPresent);

    modalRef.componentInstance.prepare(this.southManifest()!, expectedHeaders, optionalHeaders, true, checkFn);
    modalRef.result.subscribe((response: { items: Array<HistoryQueryItemCommandDTO>; eraseExisting: boolean } | undefined) => {
      if (!response) return;
      this.inMemoryItems.update(items => (response.eraseExisting ? [...response.items] : [...items, ...response.items]));
      this.removeItemsFromTransformers();
      this.itemTable()?.goToFirstPage();
    });
  }

  // Mass action methods
  unselectAll() {
    this.selectedItems.set(new Map());
  }

  enableSelectedItems() {
    this.setSelectedItemsEnabled(true);
  }

  disableSelectedItems() {
    this.setSelectedItemsEnabled(false);
  }

  private setSelectedItemsEnabled(enabled: boolean) {
    const selectedItems = this.selectedItems();
    this.inMemoryItems.update(items => items.map(item => (selectedItems.has(item.name) ? { ...item, enabled } : item)));
    this.unselectAll();
  }

  deleteSelectedItems() {
    const selectedItems = this.selectedItems();
    this.confirmationService
      .confirm({
        messageKey: 'history-query.items.delete-multiple-message',
        danger: true,
        interpolateParams: { count: selectedItems.size.toString() }
      })
      .subscribe(() => {
        this.inMemoryItems.update(items => items.filter(item => !selectedItems.has(item.name)));
        this.removeItemsFromTransformers();
        this.unselectAll();
      });
  }
}

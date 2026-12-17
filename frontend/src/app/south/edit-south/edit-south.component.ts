import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  forwardRef,
  inject,
  InjectionToken,
  Injector,
  signal,
  viewChild
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, FormControl, FormGroup, NonNullableFormBuilder, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';

import { NgbActiveModal, NgbDropdownItem, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { combineLatest, first, firstValueFrom, map, Observable, of, Subject, switchMap, tap } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { ConfigurationWorkflowCommandDTO } from '@oibus/shared/api/configuration-workflow.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import {
  SouthConnectorCommandDTO,
  SouthConnectorDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthConnectorLightDTO,
  SouthItemGroupCommandDTO
} from '@oibus/shared/api/south-connector.model';
import { OIBusSouthType, SouthConnectorManifest, SouthType } from '@oibus/shared/connector/south-manifest.model';
import { SouthSettings } from '@oibus/shared/connector/south-settings.model';
import { southSendsCredentialsInClear } from '@oibus/shared/domain/clear-text-credentials.model';
import { southConnectionStringWeakensTls } from '@oibus/shared/domain/connection-string-tls.model';
import { ConfigurationWorkflowDTO } from '@oibus/shared/internal/configuration-workflow.model';

import { CertificateService } from '../../services/certificate.service';
import { ConfigurationWorkflowService } from '../../services/configuration-workflow.service';
import { ScanModeService } from '../../services/scan-mode.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { ConnectorChoiceComponent, createConnectorChoiceForm } from '../../shared/connector-choice/connector-choice.component';
import { DocsUrlService } from '../../shared/docs-url.service';
import { DismissibleEditor, openEditorModal } from '../../shared/editor-modal';
import { ExploreButtonComponent } from '../../shared/explore-button/explore-button.component';
import { ExportItemModalComponent } from '../../shared/export-item-modal/export-item-modal.component';
import { findItemIndex } from '../../shared/find-item-index';
import { addAttributeToForm, addEnablingConditions, asFormGroup, extractFormValue } from '../../shared/form/dynamic-form.builder';
import { EnabledSelectorComponent } from '../../shared/form/enabled-selector/enabled-selector.component';
import { formDirectives } from '../../shared/form/form-directives';
import { OIBUS_FORM_MODE } from '../../shared/form/oibus-form-mode.token';
import { OIBusObjectFormControlComponent } from '../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { OIBusSettingsSummaryComponent } from '../../shared/form/oibus-settings-summary/oibus-settings-summary.component';
import {
  compareSettings,
  countChanges,
  SettingSummary,
  summarizeSettings
} from '../../shared/form/oibus-settings-summary/settings-summary';
import { withCreated } from '../../shared/form/select-or-create/select-or-create.component';
import { builtInSortValue, ItemSelection } from '../../shared/item-table/item-table';
import { ItemTableComponent } from '../../shared/item-table/item-table.component';
import { ITEM_TABLE_TEMPLATES } from '../../shared/item-table/item-table-templates';
import { ItemsMenuComponent } from '../../shared/items-menu/items-menu.component';
import { ModalService } from '../../shared/modal.service';
import { ModalStepsComponent } from '../../shared/modal-steps/modal-steps.component';
import { submitsOnEnter, WizardSteps } from '../../shared/modal-steps/wizard-steps';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';
import { OIBusSouthTypeEnumPipe } from '../../shared/oibus-south-type-enum.pipe';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { FormServerTrustService } from '../../shared/server-trust/form-server-trust.service';
import { reviewServerIdentity } from '../../shared/server-trust/server-trust-modal/server-trust-modal.component';
import { TestConnectionResultModalComponent } from '../../shared/test-connection-result-modal/test-connection-result-modal.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { copyName } from '../../shared/utils/utils';
import EditSouthItemModalComponent from '../south-items/edit-south-item-modal/edit-south-item-modal.component';
import { ImportSouthItemsModalComponent } from '../south-items/import-south-items-modal/import-south-items-modal.component';
import { SelectGroupModalComponent } from '../south-items/select-group-modal/select-group-modal.component';
import { countItemsByGroup, SaveGroupCommand, SouthItemGroup, SouthItemGroups } from '../south-items/south-item-groups';
import {
  SouthItemGroupSelection,
  SouthItemGroupsRailComponent
} from '../south-items/south-item-groups-rail/south-item-groups-rail.component';
import { getSouthItemCsvHeaders } from '../south-items/south-item-summary';
import { openExploreWizard } from '../south-workflows/edit-workflow-modal/edit-workflow-modal.component';
import ManageWorkflowsModalComponent, {
  ExploreAndSyncResult
} from '../south-workflows/manage-workflows-modal/manage-workflows-modal.component';
import { toConfigurationWorkflowCommand } from '../south-workflows/workflow-command';

/** The group column is added by the page: the other columns are sorted by the item table. */
function sortValue(item: SouthConnectorItemCommandDTO, column: string): string | number {
  return column === 'group' ? item.groupName || '' : builtInSortValue(item, column);
}

/** The steps of the south connector page, in order: the general settings come last, once the connector is set up and tested */
export const SOUTH_CONNECTOR_STEPS = ['settings', 'items', 'general', 'review'] as const;
/** A new connector starts with the existing connector it duplicates, or with its type */
export type SouthConnectorStep = (typeof SOUTH_CONNECTOR_STEPS)[number] | 'connector';

/** What a new connector is created from: an existing connector, whose settings it duplicates, or a type */
interface SouthConnectorChoice {
  duplicateId: string | null;
  type: string | null;
}

/** What the editor opens on: an existing connector to edit, or a new one, created from a duplicated connector, a type, or the choice of either */
export interface SouthEdition {
  /** The connector to edit */
  southId?: string;
  /** The connector a new one duplicates */
  duplicateId?: string;
  /** The type of a new connector */
  type?: string;
}

/** What the south connector editor opens on, given by whoever opens it (see openSouthEditor) */
export const SOUTH_EDITION = new InjectionToken<SouthEdition>('SOUTH_EDITION');

/** Whether the editor opens on a new connector whose type is to choose: not given by the opener, nor by a duplicated connector */
function choosesConnector(edition: SouthEdition): boolean {
  return !edition.southId && !edition.duplicateId && !edition.type;
}

/**
 * Opens the south connector editor in a modal, on an existing connector or a new one: the returned observable emits the saved
 * connector, or completes without emitting when the modal is dismissed.
 */
export function openSouthEditor(modalService: ModalService, injector: Injector, edition: SouthEdition): Observable<SouthConnectorDTO> {
  return openEditorModal(modalService, injector, EditSouthComponent, [{ provide: SOUTH_EDITION, useValue: edition }]);
}

/** The connector as summed up in the Review step */
interface SouthConnectorSummary {
  general: Array<SettingSummary>;
  settings: Array<SettingSummary>;
  items: Array<SettingSummary>;
}

/** What changed in the items since the connector was saved */
interface ItemChanges {
  added: number;
  changed: number;
  removed: number;
}

type SouthConnectorForm = FormGroup<{
  name: FormControl<string>;
  description: FormControl<string>;
  enabled: FormControl<boolean>;
  settings: FormGroup;
}>;

/** How many temporary group ids were given: with the time, it makes each one unique, even for groups created at once */
let temporaryGroupIds = 0;

/** A temporary id for a group created in memory, replaced by a real one when the connector is saved */
const temporaryGroupId = () => `temp_${Date.now()}_${temporaryGroupIds++}`;

@Component({
  selector: 'oi-edit-south',
  imports: [
    EnabledSelectorComponent,
    NgTemplateOutlet,
    TranslateDirective,
    ...formDirectives,
    SaveButtonComponent,
    OiHelpComponent,
    OIBusSouthTypeEnumPipe,
    OIBusObjectFormControlComponent,
    TranslatePipe,
    NgbTooltip,
    NgbDropdownItem,
    ItemTableComponent,
    ...ITEM_TABLE_TEMPLATES,
    SouthItemGroupsRailComponent,
    ModalStepsComponent,
    OIBusSettingsSummaryComponent,
    ExploreButtonComponent,
    ItemsMenuComponent,
    ConnectorChoiceComponent
  ],
  templateUrl: './edit-south.component.html',
  styleUrl: './edit-south.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [
    {
      provide: OIBUS_FORM_MODE,
      useFactory: (component: EditSouthComponent) => () => component.mode(),
      deps: [forwardRef(() => EditSouthComponent)]
    }
  ]
})
export class EditSouthComponent implements DismissibleEditor {
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly configurationWorkflowService = inject(ConfigurationWorkflowService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly notificationService = inject(NotificationService);
  private readonly scanModeService = inject(ScanModeService);
  private readonly certificateService = inject(CertificateService);
  private readonly modalService = inject(ModalService);
  private readonly translateService = inject(TranslateService);
  private readonly activeModal = inject(NgbActiveModal);
  private readonly edition = inject(SOUTH_EDITION);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly destroyRef = inject(DestroyRef);
  /** The identity of the server trusted in the form, saved with the connector */
  private readonly serverTrust = inject(FormServerTrustService).track('south');

  readonly generalSettingsHelpUrl = this.docsUrlService.resolve('guide/south-connectors/common-settings');
  readonly itemSectionHelpUrl = this.docsUrlService.resolve('guide/south-connectors/common-settings#item-section');

  readonly mode = signal<'create' | 'edit'>('create');
  readonly choosesConnector = choosesConnector(this.edition);
  /** The existing connector or the type of a new connector, chosen in the first step */
  readonly connectorForm = createConnectorChoiceForm(this.fb, false);
  readonly southTypes = signal<Array<SouthType>>([]);
  /** The connector choice given to the page, which loads it */
  private readonly connectorChoice = new Subject<SouthConnectorChoice>();
  /** The connector choice the form was built with, to rebuild it only when another one is chosen */
  private appliedChoice: SouthConnectorChoice | null = null;
  /** The step to open once the chosen connector is loaded */
  private stepAfterConnector: SouthConnectorStep = SOUTH_CONNECTOR_STEPS[0];
  readonly southConnector = signal<SouthConnectorDTO | null>(null);
  readonly southType = signal<OIBusSouthType | null>(null);
  readonly southTypeHelpUrl = computed(() => this.docsUrlService.resolve('guide/south-connectors/' + this.southType()));
  private duplicateId = '';

  readonly state = new ObservableState();
  private readonly loadedScanModes = signal<Array<ScanModeDTO>>([]);
  /** With the scan modes created from this page: the lists are loaded once, not to reinitialize the form */
  readonly scanModes = computed(() => withCreated(this.loadedScanModes(), this.scanModeService.created()));
  private readonly loadedCertificates = signal<Array<CertificateDTO>>([]);
  /** With the certificates created from this page: the lists are loaded once, not to reinitialize the form */
  readonly certificates = computed(() => withCreated(this.loadedCertificates(), this.certificateService.created()));
  readonly manifest = signal<SouthConnectorManifest | null>(null);
  readonly existingSouthConnectors = signal<Array<SouthConnectorLightDTO>>([]);
  readonly form = signal<SouthConnectorForm | null>(null);
  /** The last change of the form (value, status, touched...) */
  private readonly formEvent = signal<unknown>(null);

  readonly steps = new WizardSteps<SouthConnectorStep>(
    this.choosesConnector ? ['connector', ...SOUTH_CONNECTOR_STEPS] : SOUTH_CONNECTOR_STEPS,
    step => this.stepControls(step),
    this.formEvent,
    this.choosesConnector
  );
  /**
   * Whether the settings of the form send credentials without TLS (see `southSendsCredentialsInClear`): only a warning, the network may be
   * trusted. A secret left empty while editing, which keeps the saved one, is not counted: the page of the connector
   * tells it from the saved settings.
   */
  readonly sendsCredentialsInClear = computed(() => {
    this.formEvent();
    const manifest = this.manifest();
    const form = this.form();
    return !!manifest && !!form && southSendsCredentialsInClear(manifest.id, extractFormValue(form.value.settings) as SouthSettings);
  });
  /**
   * The options of the connection string of the form (MongoDB, ODBC, OLE DB) turning off the validation of the certificate of
   * the server or the encryption, joined (see `southConnectionStringWeakensTls`): only a warning, the network may be trusted
   */
  readonly connectionStringWeakeningOptions = computed(() => {
    this.formEvent();
    const manifest = this.manifest();
    const form = this.form();
    return manifest && form
      ? southConnectionStringWeakensTls(manifest.id, extractFormValue(form.value.settings) as SouthSettings).join(', ')
      : '';
  });
  /** A new connector is saved from the last step, an edited one from any step */
  readonly canSave = computed(() => this.mode() === 'edit' || this.steps.isLast());

  /** The items of the connector, edited in memory and saved along with the connector. */
  readonly inMemoryItems = signal<Array<SouthConnectorItemCommandDTO>>([]);

  /** The groups and Configuration Workflows of the connector, edited in memory and saved along with the connector. */
  readonly inMemoryGroups = signal<Array<SouthItemGroupCommandDTO>>([]);
  /** Given to the workflow modal, which updates it */
  readonly inMemoryWorkflows = signal<Array<ConfigurationWorkflowCommandDTO>>([]);
  /** The groups, as given to the modals that list or change them */
  protected readonly itemGroups: SouthItemGroups = {
    list: this.inMemoryGroups,
    save: command => this.addOrEditGroup(command),
    delete: group => this.deleteGroup(group)
  };

  // --- Items table: the group (chosen in the groups rail) and scan mode filters are added to the name and status filters of the table ---
  protected readonly groupFilter = signal<SouthItemGroupSelection>(null);
  readonly scanModeFilterControl = this.fb.control(null as string | null);
  private readonly scanModeFilter = toSignal(this.scanModeFilterControl.valueChanges, { initialValue: null });
  readonly itemFilter = computed(() => {
    const groupFilter = this.groupFilter();
    const scanModeFilter = this.scanModeFilter();
    const groups = this.inMemoryGroups();
    return (item: SouthConnectorItemCommandDTO) => {
      if (groupFilter === 'none' && item.groupId) return false;
      if (groupFilter && groupFilter !== 'none' && item.groupId !== groupFilter) return false;
      const group = item.groupId ? groups.find(g => g.id === item.groupId) : null;
      const effectiveScanModeId = group ? group.standardSettings.scanModeId : item.scanModeId;
      return !scanModeFilter || effectiveScanModeId === scanModeFilter;
    };
  });
  /** How many items each group has, and under `none` how many have no group */
  protected readonly groupItemCounts = computed(() => countItemsByGroup(this.inMemoryItems().map(item => item.groupId)));
  protected readonly itemSortValue = sortValue;
  private readonly itemTable = viewChild(ItemTableComponent);

  /** The item currently hovered in the list — drives the schedule details tooltip. */
  readonly tooltipItem = signal<SouthConnectorItemCommandDTO | null>(null);

  // Mass action properties
  readonly selectedItems = signal<ItemSelection<SouthConnectorItemCommandDTO>>(new Map());

  /** The connector as summed up in the Review step */
  readonly reviewSummary = computed<SouthConnectorSummary>(() => {
    this.formEvent();
    this.inMemoryItems();
    this.inMemoryGroups();
    this.inMemoryWorkflows();
    return this.summarizeConnector();
  });
  /** The connector as it was when opened for edition, to show what changed in the Review step: null for a new one */
  readonly savedSummary = signal<SouthConnectorSummary | null>(null);
  /** The items as they were when the connector was opened for edition */
  private savedItems: Array<SouthConnectorItemCommandDTO> = [];
  /** What changed in the items since the connector was saved: null for a new connector */
  readonly itemChanges = computed<ItemChanges | null>(() => {
    if (!this.savedSummary()) {
      return null;
    }
    const items = this.inMemoryItems();
    const savedItems = new Map(this.savedItems.map(item => [item.id, JSON.stringify(item)]));
    const keptIds = new Set(items.filter(item => item.id && savedItems.has(item.id)).map(item => item.id));
    return {
      added: items.filter(item => !item.id || !savedItems.has(item.id)).length,
      changed: items.filter(item => item.id && savedItems.has(item.id) && savedItems.get(item.id) !== JSON.stringify(item)).length,
      removed: [...savedItems.keys()].filter(id => !keptIds.has(id)).length
    };
  });
  /** How many settings and items changed since the connector was saved: null for a new connector */
  readonly changeCount = computed(() => {
    const saved = this.savedSummary();
    const itemChanges = this.itemChanges();
    if (!saved || !itemChanges) {
      return null;
    }
    const summary = this.reviewSummary();
    return (
      countChanges(compareSettings(summary.general, saved.general)) +
      countChanges(compareSettings(summary.settings, saved.settings)) +
      itemChanges.added +
      itemChanges.changed +
      itemChanges.removed
    );
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.serverTrust.destroy());
    // get the generator ID
    combineLatest([
      this.scanModeService.list().pipe(first()),
      this.certificateService.list().pipe(first()),
      this.southConnectorService.list(),
      this.choosesConnector ? this.southConnectorService.getSouthTypes() : of([])
    ])
      .pipe(
        switchMap(([scanModes, certificates, southConnectors, southTypes]) => {
          this.loadedScanModes.set(scanModes);
          this.loadedCertificates.set(certificates);
          this.existingSouthConnectors.set(southConnectors);
          this.southTypes.set(southTypes);

          if (this.edition.southId) {
            this.mode.set('edit');
            return this.southConnectorService.findById(this.edition.southId).pipe(this.state.pendingUntilFinalization());
          }
          this.mode.set('create');
          // the connector is chosen in the first step, unless the opener gives it
          const choice$: Observable<SouthConnectorChoice> = this.choosesConnector
            ? this.connectorChoice
            : of({ duplicateId: this.edition.duplicateId ?? null, type: this.edition.type ?? null });
          return choice$.pipe(switchMap(choice => this.loadConnector(choice)));
        }),
        switchMap(southConnector => {
          this.southConnector.set(southConnector);
          let workflows$: Observable<Array<ConfigurationWorkflowCommandDTO>> = of([]);
          if (southConnector) {
            this.southType.set(southConnector.type);
            // When duplicating, groups must be recreated rather than pointing at the source
            // connector's groups, so give each one a fresh temp id (same convention used when
            // a group is created from the UI) and remap items to the new ids.
            const isDuplicate = this.mode() === 'create' && !!this.duplicateId;
            const groupIdMap = new Map<string, string>();
            if (isDuplicate) {
              southConnector.groups.forEach(group => {
                groupIdMap.set(group.id, temporaryGroupId());
              });
            }
            this.inMemoryItems.set(
              southConnector.items.map(
                item =>
                  ({
                    id: item.id,
                    name: item.name,
                    description: item.description,
                    enabled: item.enabled,
                    settings: item.settings,
                    scanModeId: item.scanMode?.id || null,
                    scanModeName: item.scanMode?.name || null,
                    groupId: item.group ? (groupIdMap.get(item.group.id) ?? item.group.id) : null,
                    groupName: item.group?.standardSettings.name || null,
                    maxReadInterval: item.maxReadInterval,
                    readDelay: item.readDelay,
                    startTimeOffset: item.startTimeOffset,
                    endTimeOffset: item.endTimeOffset,
                    recoveryStrategy: item.recoveryStrategy,
                    emptyIntervalStrategy: item.emptyIntervalStrategy,
                    cachingStrategy: item.cachingStrategy,
                    thresholdType: item.thresholdType,
                    threshold: item.threshold,
                    rangeLow: item.rangeLow,
                    rangeHigh: item.rangeHigh,
                    maxCachingInterval: item.maxCachingInterval
                  }) as SouthConnectorItemCommandDTO
              )
            );
            this.inMemoryGroups.set(
              southConnector.groups.map(group => ({
                id: groupIdMap.get(group.id) ?? group.id,
                standardSettings: {
                  name: group.standardSettings.name,
                  scanModeId: group.standardSettings.scanMode.id
                },
                historySettings: {
                  startTimeOffset: group.historySettings.startTimeOffset,
                  endTimeOffset: group.historySettings.endTimeOffset,
                  maxReadInterval: group.historySettings.maxReadInterval,
                  readDelay: group.historySettings.readDelay,
                  recoveryStrategy: group.historySettings.recoveryStrategy,
                  emptyIntervalStrategy: group.historySettings.emptyIntervalStrategy,
                  cachingStrategy: group.historySettings.cachingStrategy,
                  thresholdType: group.historySettings.thresholdType,
                  threshold: group.historySettings.threshold,
                  rangeLow: group.historySettings.rangeLow,
                  rangeHigh: group.historySettings.rangeHigh,
                  maxCachingInterval: group.historySettings.maxCachingInterval
                }
              }))
            );
            // Workflows aren't part of SouthConnectorDTO - loaded separately (from the duplicated
            // connector when duplicating, then recreated like its groups).
            workflows$ = this.configurationWorkflowService
              .list(southConnector.id)
              .pipe(
                map(workflows =>
                  workflows.map((workflow, index) => this.toInMemoryWorkflow(workflow, isDuplicate ? index : null, groupIdMap))
                )
              );
          } else {
            // another choice of connector starts it over
            this.inMemoryItems.set([]);
            this.inMemoryGroups.set([]);
          }
          return combineLatest([this.southConnectorService.getSouthManifest(this.southType()!), workflows$]);
        }),
        takeUntilDestroyed()
      )
      .subscribe(([manifest, workflows]) => {
        if (!manifest) {
          return;
        }
        this.inMemoryWorkflows.set(workflows);
        this.manifest.set(manifest);
        this.buildForm();
        if (this.steps.current() === 'connector') {
          this.steps.current.set(this.stepAfterConnector);
        }
      });

    // the errors of the connector step are flagged like those of the connector form
    this.connectorForm.events.pipe(takeUntilDestroyed()).subscribe(event => this.formEvent.set(event));
  }

  /** The chosen connector: the settings, items, groups and workflows of a duplicated one are copied */
  private loadConnector(choice: SouthConnectorChoice): Observable<SouthConnectorDTO | null> {
    this.duplicateId = choice.duplicateId ?? '';
    if (choice.duplicateId) {
      return this.southConnectorService.findById(choice.duplicateId).pipe(this.state.pendingUntilFinalization());
    }
    this.southType.set((choice.type as OIBusSouthType) || null);
    return of(null);
  }

  /** Opens the next step: the first one, the connector, loads the chosen connector before */
  nextStep() {
    if (this.steps.current() === 'connector') {
      this.applyConnector(SOUTH_CONNECTOR_STEPS[0]);
    } else {
      this.steps.next();
    }
  }

  /**
   * Picking the connector on the connector step opens the next step, the first time only: once the step has been left, coming
   * back to change the connector takes the Next button, as it starts the connector over.
   */
  onConnectorPicked() {
    if (!this.appliedChoice) {
      this.nextStep();
    }
  }

  /** Opens a step of the steps bar: leaving the connector step loads the chosen connector, as Next does */
  goTo(step: SouthConnectorStep) {
    if (this.steps.current() === 'connector' && step !== 'connector') {
      this.applyConnector(step);
    } else {
      this.steps.current.set(step);
    }
  }

  /**
   * Loads the chosen connector, then opens the given step. The connector is built again when another one is chosen, which the
   * user confirms once it has been built: its settings and items start over.
   */
  private applyConnector(step: SouthConnectorStep) {
    if (this.connectorForm.invalid) {
      // shows the errors, without leaving the step
      this.steps.next();
      return;
    }
    const { id, type } = this.connectorForm.value;
    const choice: SouthConnectorChoice = { duplicateId: id || null, type: type || null };
    if (this.form() && choice.duplicateId === this.appliedChoice?.duplicateId && choice.type === this.appliedChoice?.type) {
      this.steps.current.set(step);
      return;
    }
    const apply = () => {
      this.appliedChoice = choice;
      this.stepAfterConnector = step;
      this.form.set(null);
      this.connectorChoice.next(choice);
    };
    if (this.form()) {
      this.confirmationService.confirm({ messageKey: 'south.steps.confirm-connector-change', danger: true }).subscribe(apply);
    } else {
      apply();
    }
  }

  canDismiss(): boolean | Promise<boolean> {
    if (this.form()?.dirty || this.connectorForm.dirty) {
      return firstValueFrom(this.unsavedChangesConfirmation.confirmUnsavedChanges(), { defaultValue: false });
    }
    return true;
  }

  /** Closes the editor, once the user confirms losing the unsaved changes */
  cancel() {
    this.activeModal.dismiss();
  }

  /** Creates or updates the connector, giving it as saved */
  private createOrUpdateSouthConnector(command: SouthConnectorCommandDTO): Observable<SouthConnectorDTO> {
    let createOrUpdate: Observable<SouthConnectorDTO>;
    if (this.mode() === 'edit') {
      createOrUpdate = this.southConnectorService.update(this.southConnector()!.id, command).pipe(
        tap(() => {
          this.notificationService.success('south.updated', { name: command.name });
          this.form()?.markAsPristine();
          this.connectorForm.markAsPristine();
        }),
        switchMap(() => this.southConnectorService.findById(this.southConnector()!.id))
      );
    } else {
      createOrUpdate = this.southConnectorService.create(command, this.duplicateId).pipe(
        tap(() => {
          this.notificationService.success('south.created', { name: command.name });
          this.form()?.markAsPristine();
          this.connectorForm.markAsPristine();
        })
      );
    }
    return createOrUpdate;
  }

  /**
   * Saves the connector once the identity of its server is reviewed (see reviewServerIdentityBeforeSave): both are one pending
   * action, so the Save button stays disabled until the connector is saved.
   */
  private saveSouthConnector(): void {
    this.reviewServerIdentityBeforeSave()
      .pipe(
        switchMap(() => this.createOrUpdateSouthConnector(this.formSouthConnectorCommand)),
        this.state.pendingUntilFinalization()
      )
      .subscribe(southConnector => this.activeModal.close(southConnector));
  }

  /** Pressing Enter in a field submits the form, whether the Save button shows or not */
  onEnter(event: Event) {
    if (submitsOnEnter(event)) {
      event.preventDefault();
      this.submitStep();
    }
  }

  /** Submitting the form (e.g. pressing Enter) saves the connector once it can be, and opens the next step before. */
  submitStep() {
    if (this.canSave()) {
      this.submit('save');
    } else {
      this.nextStep();
    }
  }

  /** The controls edited in each step */
  private stepControls(step: SouthConnectorStep): Array<AbstractControl> {
    if (step === 'connector') {
      return [this.connectorForm];
    }
    const form = this.form();
    if (!form) {
      return [];
    }
    switch (step) {
      case 'general':
        return [form.controls.name, form.controls.description, form.controls.enabled];
      case 'settings':
        return [form.controls.settings];
      case 'items':
      case 'review':
        return [];
    }
  }

  submit(value: 'save' | 'test') {
    if (value === 'save') {
      if (!this.form()!.valid) {
        this.steps.showFirstInvalid();
        return;
      }
      this.saveSouthConnector();
      return;
    }

    // Test: only validate the settings section
    this.form()!.controls.settings.markAllAsTouched();
    if (!this.form()!.controls.settings.valid) {
      return;
    }
    const modalRef = this.modalService.open(TestConnectionResultModalComponent);
    const component: TestConnectionResultModalComponent = modalRef.componentInstance;
    if (this.manifest()!.serverIdentity) {
      // kept in the form, saved with the connector
      component.allowServerTrust({
        trusted: this.serverTrust.identity ?? this.southConnector()?.serverTrust.identity ?? null,
        trust: identity => {
          this.serverTrust.trust(identity, this.form()!.controls.settings.getRawValue());
          return of(undefined);
        }
      });
    }
    component.runTest(
      'south',
      this.southConnector()?.id || null,
      this.formSouthConnectorCommand.settings,
      this.southType() as OIBusSouthType
    );
  }

  explore() {
    // Explore: only validate the settings, like the test connection button, opening their step to fix them
    this.form()!.controls.settings.markAllAsTouched();
    if (!this.form()!.controls.settings.valid) {
      this.steps.current.set('settings');
      return;
    }
    // With discovery, items can be kept in sync with the checked nodes through a workflow, and with discovery defaults, added
    // once - both kept in memory, like the ones added otherwise, and saved along with the connector.
    if (this.manifest()!.discovery) {
      this.manageWorkflows();
      return;
    }
    const southId = this.southConnector()?.id || null;
    openExploreWizard(this.modalService, {
      southId: southId || 'create',
      exploreConnectorId: southId,
      southSettings: this.formSouthConnectorCommand.settings,
      manifest: this.manifest()!,
      schedule: { scanModes: this.scanModes(), groups: this.itemGroups },
      existingItems: this.inMemoryItems()
    }).subscribe();
  }

  addItem() {
    this.openItemCreation(null);
  }

  /**
   * Opens the modal for a new item, and again after each item added with "add another".
   * @param previousItem the item added just before, whose shared settings the new one starts with
   */
  private openItemCreation(previousItem: SouthConnectorItemCommandDTO | null, prefill: SouthConnectorItemCommandDTO | null = null) {
    const modalRef = this.modalService.open(EditSouthItemModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const component: EditSouthItemModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component: EditSouthItemModalComponent = modalRef.componentInstance;
    component.directSave = false;
    component.prepareForCreation(
      this.inMemoryItems(),
      this.scanModes(),
      this.certificates(),
      this.itemGroups,
      this.manifest()!,
      this.southConnector()?.id || 'create',
      this.formSouthConnectorCommand,
      previousItem,
      prefill
    );
    modalRef.result.subscribe((command: SouthConnectorItemCommandDTO) => {
      this.inMemoryItems.update(items => [...items, command]);
      // opened on the items updated above, so that the next item can't take the name of this one
      if (component.addAnother) {
        this.openItemCreation(command);
      }
    });
  }

  duplicateItem(item: SouthConnectorItemCommandDTO) {
    const modalRef = this.modalService.open(EditSouthItemModalComponent, { size: 'xl', backdrop: 'static' });
    const component: EditSouthItemModalComponent = modalRef.componentInstance;
    component.directSave = false;
    component.prepareForCopy(
      this.inMemoryItems(),
      this.scanModes(),
      this.certificates(),
      this.itemGroups,
      this.manifest()!,
      item,
      this.southConnector()?.id || 'create',
      this.formSouthConnectorCommand
    );
    modalRef.result.subscribe((command: SouthConnectorItemCommandDTO) => this.inMemoryItems.update(items => [...items, command]));
  }

  editItem(southItem: SouthConnectorItemCommandDTO) {
    const modalRef = this.modalService.open(EditSouthItemModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const component: EditSouthItemModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component: EditSouthItemModalComponent = modalRef.componentInstance;
    component.directSave = false;

    const tableIndex = findItemIndex(this.inMemoryItems(), southItem);
    component.prepareForEdition(
      this.inMemoryItems(),
      this.scanModes(),
      this.certificates(),
      this.itemGroups,
      this.manifest()!,
      southItem,
      this.southConnector()?.id || 'create',
      this.formSouthConnectorCommand,
      tableIndex
    );
    modalRef.result.subscribe((command: SouthConnectorItemCommandDTO) =>
      this.inMemoryItems.update(items => items.map((item, index) => (index === tableIndex ? command : item)))
    );
  }

  deleteItem(item: SouthConnectorItemCommandDTO) {
    this.confirmationService
      .confirm({
        messageKey: 'south.items.confirm-deletion',
        danger: true
      })
      .subscribe(() => {
        this.inMemoryItems.update(items => items.filter(element => element.name !== item.name));
      });
  }

  deleteAllItems() {
    this.confirmationService
      .confirm({
        messageKey: 'south.items.confirm-delete-all',
        danger: true
      })
      .subscribe(() => {
        this.inMemoryItems.set([]);
        this.itemTable()?.goToFirstPage();
      });
  }

  exportItems() {
    const modalRef = this.modalService.open(ExportItemModalComponent, { backdrop: 'static' });
    const southConnector = this.southConnector();
    const filename = `${southConnector?.name || 'items'}`;
    modalRef.componentInstance.prepare(filename);
    modalRef.result.subscribe(response => {
      if (response) {
        if (!southConnector?.id) {
          // create mode
          this.southConnectorService
            .itemsToCsv(this.manifest()!.id, this.inMemoryItems(), response.filename, response.delimiter)
            .subscribe();
        } else {
          // edit mode
          this.southConnectorService.exportItems(southConnector.id, response.filename, response.delimiter).subscribe();
        }
      }
    });
  }

  importItems() {
    const modal = this.modalService.open(ImportSouthItemsModalComponent, { size: 'xl', backdrop: 'static' });
    const { expected: expectedHeaders, optional: optionalHeaders } = getSouthItemCsvHeaders(this.manifest()!);

    const checkFn = (file: File, delimiter: string, deleteItemsNotPresent: boolean) =>
      this.southConnectorService
        .checkImportItems(
          this.manifest()!.id,
          this.inMemoryItems(),
          this.inMemoryGroups().map(group => group.standardSettings.name),
          file,
          delimiter,
          deleteItemsNotPresent
        )
        .pipe(
          map(result => ({
            items: result.items.map(
              item =>
                ({
                  id: item.id,
                  name: item.name,
                  description: item.description,
                  enabled: item.enabled,
                  settings: item.settings,
                  scanModeId: item.scanMode?.id || null,
                  scanModeName: item.scanMode?.name || null,
                  groupId: item.group?.id || null,
                  groupName: item.group?.standardSettings.name ?? null,
                  maxReadInterval: item.maxReadInterval,
                  readDelay: item.readDelay,
                  startTimeOffset: item.startTimeOffset,
                  endTimeOffset: item.endTimeOffset,
                  recoveryStrategy: item.recoveryStrategy,
                  emptyIntervalStrategy: item.emptyIntervalStrategy,
                  cachingStrategy: item.cachingStrategy,
                  thresholdType: item.thresholdType,
                  maxCachingInterval: item.maxCachingInterval,
                  ...this.cachingOverrides(item)
                }) as SouthConnectorItemCommandDTO
            ),
            errors: result.errors
          }))
        );

    if (this.manifest()!.id === 'mqtt') {
      modal.componentInstance.prepare(
        this.manifest()!,
        expectedHeaders,
        optionalHeaders,
        this.inMemoryItems()
          .map(item => ('topic' in item.settings ? item.settings.topic : undefined))
          .filter((topic): topic is string => typeof topic === 'string' && topic.trim() !== ''),
        true,
        true,
        checkFn
      );
    } else {
      modal.componentInstance.prepare(this.manifest()!, expectedHeaders, optionalHeaders, [], false, true, checkFn);
    }

    modal.result.subscribe((response: { items: Array<SouthConnectorItemCommandDTO>; eraseExisting: boolean } | undefined) => {
      if (!response) return;
      this.inMemoryItems.update(items => [...(response.eraseExisting ? [] : items), ...response.items]);
      this.itemTable()?.goToFirstPage();
    });
  }

  /**
   * The threshold and range of an imported item. The file gives an item of a group the caching settings of the group: the
   * item only overrides the ones it differs in.
   */
  private cachingOverrides(item: SouthConnectorItemDTO): Pick<SouthConnectorItemCommandDTO, 'threshold' | 'rangeLow' | 'rangeHigh'> {
    // the checked file names the group of an item (its id is empty)
    const group = item.group
      ? this.inMemoryGroups().find(element =>
          item.group!.id ? element.id === item.group!.id : element.standardSettings.name === item.group!.standardSettings.name
        )
      : undefined;
    const override = (key: 'threshold' | 'rangeLow' | 'rangeHigh') =>
      group && item[key] === group.historySettings[key] ? null : item[key];
    return { threshold: override('threshold'), rangeLow: override('rangeLow'), rangeHigh: override('rangeHigh') };
  }

  /** Saves the group in memory: a created group gets a temporary id, replaced by a real one when the connector is saved */
  addOrEditGroup(command: SaveGroupCommand): Observable<SouthItemGroupCommandDTO> {
    if (command.mode === 'create') {
      const createdGroup: SouthItemGroupCommandDTO = { ...command.group, id: temporaryGroupId() };
      this.inMemoryGroups.update(groups => [...groups, createdGroup]);
      return of(createdGroup);
    }
    const updatedGroup = command.group;
    this.inMemoryGroups.update(groups => groups.map(group => (group.id === updatedGroup.id ? updatedGroup : group)));
    return of(updatedGroup);
  }

  deleteGroup(group: SouthItemGroup): Observable<void> {
    return this.confirmationService
      .confirm({
        messageKey: 'south.groups.confirm-deletion',
        danger: true,
        interpolateParams: { name: group.standardSettings.name }
      })
      .pipe(
        tap(() => {
          const groupScanModeId =
            'scanModeId' in group.standardSettings ? group.standardSettings.scanModeId : group.standardSettings.scanMode?.id;
          const applyHistorySettings = this.manifest()?.modes.history ?? false;

          this.inMemoryItems.update(items =>
            items.map(item => {
              if (item.groupId !== group.id) {
                return item;
              }
              return {
                ...item,
                groupId: null,
                groupName: null,
                scanModeId: item.scanModeId ?? groupScanModeId ?? null,
                // the name is displayed in the item list
                scanModeName: item.scanModeId
                  ? item.scanModeName
                  : (this.scanModes().find(scanMode => scanMode.id === groupScanModeId)?.name ?? null),
                startTimeOffset: applyHistorySettings
                  ? (item.startTimeOffset ?? group.historySettings.startTimeOffset)
                  : item.startTimeOffset,
                endTimeOffset: applyHistorySettings ? (item.endTimeOffset ?? group.historySettings.endTimeOffset) : item.endTimeOffset,
                maxReadInterval: applyHistorySettings
                  ? (item.maxReadInterval ?? group.historySettings.maxReadInterval)
                  : item.maxReadInterval,
                readDelay: applyHistorySettings ? (item.readDelay ?? group.historySettings.readDelay) : item.readDelay,
                recoveryStrategy: applyHistorySettings
                  ? (item.recoveryStrategy ?? group.historySettings.recoveryStrategy)
                  : item.recoveryStrategy,
                emptyIntervalStrategy: applyHistorySettings
                  ? (item.emptyIntervalStrategy ?? group.historySettings.emptyIntervalStrategy)
                  : item.emptyIntervalStrategy,
                cachingStrategy: item.cachingStrategy ?? group.historySettings.cachingStrategy,
                thresholdType: item.thresholdType ?? group.historySettings.thresholdType,
                threshold: item.threshold ?? group.historySettings.threshold,
                rangeLow: item.rangeLow ?? group.historySettings.rangeLow,
                rangeHigh: item.rangeHigh ?? group.historySettings.rangeHigh,
                maxCachingInterval: item.maxCachingInterval ?? group.historySettings.maxCachingInterval
              };
            })
          );
          this.inMemoryGroups.update(groups => groups.filter(element => element.id !== group.id));
          // A workflow mapping its items into the deleted group now maps them into no group at all. An open
          // ManageWorkflowsModalComponent (whose edit modal may have triggered this deletion) shows this signal.
          this.inMemoryWorkflows.update(workflows =>
            workflows.map(workflow => {
              if (workflow.itemFieldMapping?.['groupId'] !== group.id) {
                return workflow;
              }
              const { groupId: _groupId, ...itemFieldMapping } = workflow.itemFieldMapping;
              return { ...workflow, itemFieldMapping };
            })
          );
          this.itemTable()?.goToFirstPage();
        }),
        map(() => undefined)
      );
  }

  /**
   * A persisted workflow as edited in memory. When duplicating (`duplicateIndex` set), it gets a fresh
   * temp id so it's created for the new connector rather than matched against the source's, and a
   * group mapped as its constant groupId is remapped to that group's own recreated (temp id) copy.
   */
  private toInMemoryWorkflow(
    workflow: ConfigurationWorkflowDTO,
    duplicateIndex: number | null,
    groupIdMap: Map<string, string>
  ): ConfigurationWorkflowCommandDTO {
    const command = toConfigurationWorkflowCommand(workflow);
    if (duplicateIndex === null) {
      return command;
    }
    const mappedGroupId = command.itemFieldMapping?.['groupId'];
    const itemFieldMapping =
      command.itemFieldMapping && mappedGroupId && groupIdMap.has(mappedGroupId)
        ? { ...command.itemFieldMapping, groupId: groupIdMap.get(mappedGroupId)! }
        : command.itemFieldMapping;
    return { ...command, id: `temp_${Date.now()}_${duplicateIndex}`, itemFieldMapping };
  }

  manageWorkflows() {
    const modalRef = this.modalService.open(ManageWorkflowsModalComponent, { size: 'xl', backdrop: 'static' });
    const component: ManageWorkflowsModalComponent = modalRef.componentInstance;
    component.prepareForInMemory(
      this.inMemoryWorkflows,
      this.southConnector()?.id || 'create',
      this.formSouthConnectorCommand.settings,
      this.scanModes(),
      this.manifest()!,
      this.itemGroups,
      this.inMemoryItems()
    );
    modalRef.result.subscribe((result: ExploreAndSyncResult | undefined) => {
      // the wizard of the modal may have given items to add
      if (result?.kind === 'items') {
        this.inMemoryItems.update(items => [...items, ...result.commands]);
      } else if (result?.kind === 'item') {
        // the item the tables checked give, which the item modal completes
        this.openItemCreation(null, result.command);
      }
      this.itemTable()?.goToFirstPage();
    });
  }

  private checkUniqueness(): ValidatorFn {
    return (control: AbstractControl): ValidationErrors | null => {
      const value = (control.value ?? '').toString().trim().toLowerCase();
      if (!value) {
        return null;
      }

      const southConnector = this.southConnector();
      const isDuplicate = this.existingSouthConnectors().some(south => {
        if (southConnector && south.id === southConnector.id) {
          return false;
        }
        return south.name.trim().toLowerCase() === value;
      });

      return isDuplicate ? { mustBeUnique: true } : null;
    };
  }

  buildForm() {
    const form: SouthConnectorForm = this.fb.group({
      name: this.fb.control('', {
        validators: [Validators.required, this.checkUniqueness()]
      }),
      description: '',
      enabled: true as boolean,
      settings: this.fb.group({})
    });
    for (const attribute of this.manifest()!.settings.attributes) {
      addAttributeToForm(this.fb, form.controls.settings, attribute);
    }
    addEnablingConditions(form.controls.settings, this.manifest()!.settings.enablingConditions);
    // if we have a south connector, we initialize the values
    const southConnector = this.southConnector();
    if (southConnector) {
      form.patchValue(southConnector);
      if (this.duplicateId) {
        // a copy needs its own name
        const names = this.existingSouthConnectors().map(south => south.name);
        form.controls.name.setValue(copyName(southConnector.name, names, this.translateService));
      }
    } else {
      // we should provoke all value changes to make sure fields are properly hidden and disabled
      form.setValue(form.getRawValue());
    }

    form.controls.name.updateValueAndValidity({ onlySelf: true, emitEvent: false });
    form.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => this.formEvent.set(event));
    // An identity trusted in the form is tied to its settings: a new form (another connector type) trusts none
    this.serverTrust.reset();
    form.controls.settings.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.serverTrust.settingsChanged(form.controls.settings.getRawValue()));
    this.form.set(form);
    if (this.mode() === 'edit') {
      this.savedSummary.set(this.summarizeConnector());
      this.savedItems = structuredClone(this.inMemoryItems());
    }
  }

  /** The connector as currently edited, summed up: see `reviewSummary` */
  private summarizeConnector(): SouthConnectorSummary {
    const form = this.form();
    const manifest = this.manifest();
    if (!form || !manifest) {
      return { general: [], settings: [], items: [] };
    }
    const translate = (key: string, params?: Record<string, unknown>): string => this.translateService.instant(key, params);
    const value = form.getRawValue();
    return {
      general: [
        { kind: 'text', labelKey: 'south.name', text: value.name || null, invalid: form.controls.name.invalid },
        { kind: 'text', labelKey: 'south.description', text: value.description || null },
        { kind: 'text', labelKey: 'south.status', text: translate(value.enabled ? 'enabled' : 'disabled') }
      ],
      settings: summarizeSettings(manifest.settings, extractFormValue(form.value.settings), {
        translateService: this.translateService,
        scanModes: this.scanModes(),
        certificates: this.certificates(),
        isInvalid: path => form.controls.settings.get(path)?.invalid ?? false
      }),
      items: [
        { kind: 'text', labelKey: 'south.items.title', text: String(this.inMemoryItems().length) },
        { kind: 'text', labelKey: 'south.steps.groups', text: String(this.inMemoryGroups().length) },
        { kind: 'text', labelKey: 'south.steps.workflows', text: String(this.inMemoryWorkflows().length) }
      ]
    };
  }

  get formSouthConnectorCommand(): SouthConnectorCommandDTO {
    const formValue = this.form()!.value;
    return {
      name: formValue.name!,
      type: this.southType()!,
      description: formValue.description!,
      enabled: formValue.enabled!,
      settings: extractFormValue(formValue.settings)!,
      items: this.inMemoryItems(),
      groups: this.inMemoryGroups(),
      configurationWorkflows: this.inMemoryWorkflows(),
      serverTrust: this.serverTrust.command()
    } as SouthConnectorCommandDTO;
  }

  /**
   * Before saving an enabled connector checking the identity of its server: proposes to trust it when it must be reviewed.
   * Emits once the connector can be saved, trusting the identity in the form if the user does; nothing when cancelled.
   * Saving does not depend on reaching the server: the connector then waits until its server is trusted.
   */
  private reviewServerIdentityBeforeSave(): Observable<void> {
    const command = this.formSouthConnectorCommand;
    if (!this.manifest()!.serverIdentity || !command.enabled) {
      return of(undefined);
    }
    const southConnector = this.southConnector();
    return reviewServerIdentity(
      this.modalService,
      'save',
      this.southConnectorService.retrieveServerIdentity(southConnector?.id || 'create', command.settings, command.type),
      this.serverTrust.identity ?? southConnector?.serverTrust.identity ?? null
    ).pipe(
      tap(identity => {
        if (identity) {
          this.serverTrust.trust(identity, this.form()!.controls.settings.getRawValue());
        }
      }),
      map(() => undefined)
    );
  }

  // Mass action methods
  unselectAll() {
    this.selectedItems.set(new Map());
  }

  private setSelectedItemsEnabled(enabled: boolean) {
    const selectedItems = this.selectedItems();
    this.inMemoryItems.update(items => items.map(item => (selectedItems.has(item.name) ? { ...item, enabled } : item)));
    this.selectedItems.set(new Map());
  }

  enableSelectedItems() {
    this.setSelectedItemsEnabled(true);
  }

  disableSelectedItems() {
    this.setSelectedItemsEnabled(false);
  }

  deleteSelectedItems() {
    this.confirmationService
      .confirm({
        messageKey: 'south.items.delete-multiple-message',
        danger: true,
        interpolateParams: { count: this.selectedItems().size.toString() }
      })
      .subscribe(() => {
        const selectedItems = this.selectedItems();
        this.inMemoryItems.update(items => items.filter(item => !selectedItems.has(item.name)));
        this.selectedItems.set(new Map());
      });
  }

  moveSelectedItemsToGroup() {
    const itemIds = Array.from(this.selectedItems().values(), item => item.id!);
    if (itemIds.length === 0) return;

    const modalRef = this.modalService.open(SelectGroupModalComponent, { backdrop: 'static' });
    const component: SelectGroupModalComponent = modalRef.componentInstance;
    component.prepare(this.itemGroups, this.scanModes(), this.manifest()!);

    modalRef.result.subscribe((groupId: string) => {
      const group = this.inMemoryGroups().find(element => element.id === groupId);
      const selectedItems = this.selectedItems();
      this.inMemoryItems.update(items =>
        items.map(item =>
          selectedItems.has(item.name) ? { ...item, groupId: group?.id || null, groupName: group?.standardSettings.name || null } : item
        )
      );
      this.selectedItems.set(new Map());
    });
  }

  getGroupName(item: SouthConnectorItemCommandDTO): string {
    return item.groupName || this.translateService.instant('south.items.group-none');
  }

  /** Looks up the in-memory group for an item (null when the item has no group). */
  getTooltipGroup(item: SouthConnectorItemCommandDTO): SouthItemGroupCommandDTO | null {
    if (!item.groupId) return null;
    return this.inMemoryGroups().find(g => g.id === item.groupId) ?? null;
  }

  /**
   * Returns the scan mode name that is effectively active for the item.
   * - Item in a group → group's scan mode.
   * - Otherwise (no group) → item's own scan mode.
   */
  getEffectiveScanModeName(item: SouthConnectorItemCommandDTO): string {
    if (item.scanModeId === 'subscription') {
      return this.translateService.instant('scan-mode.subscription');
    }
    if (item.groupId) {
      const group = this.inMemoryGroups().find(g => g.id === item.groupId);
      if (group) {
        return this.scanModes().find(s => s.id === group.standardSettings.scanModeId)?.name ?? item.scanModeName ?? '';
      }
    }
    return item.scanModeName ?? '';
  }

  protected readonly asFormGroup = asFormGroup;
}

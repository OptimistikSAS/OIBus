import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  forwardRef,
  inject,
  InjectionToken,
  Injector,
  signal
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

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { combineLatest, first, firstValueFrom, map, Observable, of, Subject, switchMap, tap } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorCommandDTO, NorthConnectorDTO, NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { OIBusScanModeAttribute } from '@oibus/shared/connector/form.model';
import { NorthConnectorManifest, NorthType, OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';
import { NorthSettings } from '@oibus/shared/connector/north-settings.model';
import { northSendsCredentialsInClear } from '@oibus/shared/domain/clear-text-credentials.model';
import { DEFAULT_NORTH_CACHE_QUEUE_LIMITS, NORTH_CACHE_QUEUE_LIMITS_BOUNDS } from '@oibus/shared/domain/engine.model';

import { CertificateService } from '../../services/certificate.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { ScanModeService } from '../../services/scan-mode.service';
import { TransformerService } from '../../services/transformer.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { ConnectorChoiceComponent, createConnectorChoiceForm } from '../../shared/connector-choice/connector-choice.component';
import { DocsUrlService } from '../../shared/docs-url.service';
import { DismissibleEditor, openEditorModal } from '../../shared/editor-modal';
import { addAttributeToForm, addEnablingConditions, extractFormValue } from '../../shared/form/dynamic-form.builder';
import { EnabledSelectorComponent } from '../../shared/form/enabled-selector/enabled-selector.component';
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
import { positiveInteger } from '../../shared/form/validators';
import { ModalService } from '../../shared/modal.service';
import { ModalStepsComponent } from '../../shared/modal-steps/modal-steps.component';
import { submitsOnEnter, WizardSteps } from '../../shared/modal-steps/wizard-steps';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';
import { OIBusNorthTypeEnumPipe } from '../../shared/oibus-north-type-enum.pipe';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { FormServerTrustService } from '../../shared/server-trust/form-server-trust.service';
import { reviewServerIdentity } from '../../shared/server-trust/server-trust-modal/server-trust-modal.component';
import { TestConnectionResultModalComponent } from '../../shared/test-connection-result-modal/test-connection-result-modal.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { copyName, toSourceCommand } from '../../shared/utils/utils';
import { compareLists, formatTransformerSource, summarizeCaching, transformerName } from '../north-summary';
import { NorthTransformersComponent } from '../north-transformers/north-transformers.component';

/** The steps of the north connector page, in order: the general settings come last, once the connector is set up and tested */
export const NORTH_CONNECTOR_STEPS = ['settings', 'caching', 'transformers', 'general', 'review'] as const;
/** A new connector starts with the existing connector it duplicates, or with its type */
export type NorthConnectorStep = (typeof NORTH_CONNECTOR_STEPS)[number] | 'connector';

/** What a new connector is created from: an existing connector, whose settings it duplicates, or a type */
interface NorthConnectorChoice {
  duplicateId: string | null;
  type: string | null;
}

/** What the editor opens on: an existing connector to edit, or a new one, created from a duplicated connector, a type, or the choice of either */
export interface NorthEdition {
  /** The connector to edit */
  northId?: string;
  /** The connector a new one duplicates */
  duplicateId?: string;
  /** The type of a new connector */
  type?: string;
}

/** What the north connector editor opens on, given by whoever opens it (see openNorthEditor) */
export const NORTH_EDITION = new InjectionToken<NorthEdition>('NORTH_EDITION');

/** Whether the editor opens on a new connector whose type is to choose: not given by the opener, nor by a duplicated connector */
function choosesConnector(edition: NorthEdition): boolean {
  return !edition.northId && !edition.duplicateId && !edition.type;
}

/**
 * Opens the north connector editor in a modal, on an existing connector or a new one: the returned observable emits the saved
 * connector, or completes without emitting when the modal is dismissed.
 */
export function openNorthEditor(modalService: ModalService, injector: Injector, edition: NorthEdition): Observable<NorthConnectorDTO> {
  return openEditorModal(modalService, injector, EditNorthComponent, [{ provide: NORTH_EDITION, useValue: edition }]);
}

/** The connector as summed up in the Review step */
interface NorthConnectorSummary {
  general: Array<SettingSummary>;
  settings: Array<SettingSummary>;
  caching: Array<SettingSummary>;
  transformers: Array<SettingSummary>;
}

@Component({
  selector: 'oi-edit-north',
  imports: [
    EnabledSelectorComponent,
    TranslateDirective,
    SaveButtonComponent,
    OiHelpComponent,
    OIBusNorthTypeEnumPipe,
    NorthTransformersComponent,
    ReactiveFormsModule,
    OI_FORM_VALIDATION_DIRECTIVES,
    OIBusObjectFormControlComponent,
    OIBusScanModeFormControlComponent,
    TranslatePipe,
    ModalStepsComponent,
    OIBusSettingsSummaryComponent,
    ConnectorChoiceComponent
  ],
  templateUrl: './edit-north.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [
    {
      provide: OIBUS_FORM_MODE,
      useFactory: (component: EditNorthComponent) => () => component.mode(),
      deps: [forwardRef(() => EditNorthComponent)]
    }
  ]
})
export class EditNorthComponent implements DismissibleEditor {
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly notificationService = inject(NotificationService);
  private readonly scanModeService = inject(ScanModeService);
  private readonly certificateService = inject(CertificateService);
  private readonly transformerService = inject(TransformerService);
  private readonly modalService = inject(ModalService);
  private readonly activeModal = inject(NgbActiveModal);
  private readonly edition = inject(NORTH_EDITION);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly translateService = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  /** The identity of the server trusted in the form, saved with the connector */
  private readonly serverTrust = inject(FormServerTrustService).track('north');

  readonly generalSettingsHelpUrl = this.docsUrlService.resolve('guide/north-connectors/common-settings');
  readonly cachingHelpUrl = this.docsUrlService.resolve('guide/north-connectors/common-settings#cache-settings');

  readonly mode = signal<'create' | 'edit'>('create');
  readonly choosesConnector = choosesConnector(this.edition);
  /** The existing connector or the type of a new connector, chosen in the first step */
  readonly connectorForm = createConnectorChoiceForm(this.fb, false);
  readonly northTypes = signal<Array<NorthType>>([]);
  /** The connector choice given to the page, which loads it */
  private readonly connectorChoice = new Subject<NorthConnectorChoice>();
  /** The connector choice the form was built with, to rebuild it only when another one is chosen */
  private appliedChoice: NorthConnectorChoice | null = null;
  /** The step to open once the chosen connector is loaded */
  private stepAfterConnector: NorthConnectorStep = NORTH_CONNECTOR_STEPS[0];
  readonly northConnector = signal<NorthConnectorDTO | null>(null);
  readonly northType = signal<OIBusNorthType | null>(null);
  private duplicateId = '';
  readonly state = new ObservableState();
  private readonly loadedScanModes = signal<Array<ScanModeDTO>>([]);
  /** With the scan modes created from this page: the lists are loaded once, not to reinitialize the form */
  readonly scanModes = computed(() => withCreated(this.loadedScanModes(), this.scanModeService.created()));
  readonly transformers = signal<Array<TransformerDTO>>([]);
  private readonly loadedCertificates = signal<Array<CertificateDTO>>([]);
  /** With the certificates created from this page: the lists are loaded once, not to reinitialize the form */
  readonly certificates = computed(() => withCreated(this.loadedCertificates(), this.certificateService.created()));
  readonly manifest = signal<NorthConnectorManifest | null>(null);
  // Raw files are counted by the files trigger, every other content type by the elements trigger
  readonly handlesFiles = computed(() => this.manifest()?.types.includes('file') ?? true);
  readonly handlesElements = computed(() => this.manifest()?.types.some(type => type !== 'file') ?? true);
  readonly existingNorthConnectors = signal<Array<NorthConnectorLightDTO>>([]);

  // built once, right before `manifest` is set
  readonly form = signal<FormGroup<{
    name: FormControl<string>;
    description: FormControl<string>;
    enabled: FormControl<boolean>;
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
        maxQueuedContents: FormControl<number>;
        maxQueuedContentSize: FormControl<number>;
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
    settings: FormGroup;
  }> | null>(null);

  /** The last change of the form (value, status, touched...) */
  private readonly formEvent = signal<unknown>(null);
  /**
   * Whether the settings of the form send credentials without TLS (see `northSendsCredentialsInClear`): only a warning, the network may be
   * trusted. A secret left empty while editing, which keeps the saved one, is not counted: the page of the connector
   * tells it from the saved settings.
   */
  readonly sendsCredentialsInClear = computed(() => {
    this.formEvent();
    const manifest = this.manifest();
    const form = this.form();
    return !!manifest && !!form && northSendsCredentialsInClear(manifest.id, extractFormValue(form.value.settings) as NorthSettings);
  });

  readonly steps = new WizardSteps<NorthConnectorStep>(
    this.choosesConnector ? ['connector', ...NORTH_CONNECTOR_STEPS] : NORTH_CONNECTOR_STEPS,
    step => this.stepControls(step),
    this.formEvent,
    this.choosesConnector
  );
  /** A new connector is saved from the last step, an edited one from any step */
  readonly canSave = computed(() => this.mode() === 'edit' || this.steps.isLast());

  /** The transformers of the connector, edited in memory and saved along with the connector */
  private readonly inMemoryTransformersWithOptions = signal<Array<TransformerDTOWithOptions>>([]);

  /** The connector as summed up in the Review step */
  readonly reviewSummary = computed<NorthConnectorSummary>(() => {
    this.formEvent();
    this.inMemoryTransformersWithOptions();
    return this.summarizeConnector();
  });
  /** The connector as it was when opened for edition, to show what changed in the Review step: null for a new one */
  readonly savedSummary = signal<NorthConnectorSummary | null>(null);
  /** The transformers as they were when the connector was opened for edition */
  private readonly savedTransformers = signal<Array<TransformerDTOWithOptions>>([]);
  /** What changed in the transformers since the connector was saved: null for a new connector */
  readonly transformerChanges = computed(() =>
    this.savedSummary() ? compareLists(this.inMemoryTransformersWithOptions(), this.savedTransformers()) : null
  );
  /** How many settings and transformers changed since the connector was saved: null for a new connector */
  readonly changeCount = computed(() => {
    const saved = this.savedSummary();
    const transformerChanges = this.transformerChanges();
    if (!saved || !transformerChanges) {
      return null;
    }
    const summary = this.reviewSummary();
    return (
      countChanges(compareSettings(summary.general, saved.general)) +
      countChanges(compareSettings(summary.settings, saved.settings)) +
      countChanges(compareSettings(summary.caching, saved.caching)) +
      transformerChanges.added +
      transformerChanges.changed +
      transformerChanges.removed
    );
  });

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

  constructor() {
    this.destroyRef.onDestroy(() => this.serverTrust.destroy());
    combineLatest([
      this.scanModeService.list().pipe(first()),
      this.certificateService.list().pipe(first()),
      this.transformerService.list(),
      this.northConnectorService.list(),
      this.choosesConnector ? this.northConnectorService.getNorthTypes() : of([])
    ])
      .pipe(
        switchMap(([scanModes, certificates, transformers, northConnectors, northTypes]) => {
          this.loadedScanModes.set(scanModes.filter(scanMode => scanMode.id !== 'subscription'));
          this.loadedCertificates.set(certificates);
          this.transformers.set(transformers);
          this.existingNorthConnectors.set(northConnectors);
          this.northTypes.set(northTypes);

          // if there is a North ID, we are editing a North connector
          if (this.edition.northId) {
            this.mode.set('edit');
            return this.northConnectorService.findById(this.edition.northId).pipe(this.state.pendingUntilFinalization());
          }
          this.mode.set('create');
          // the connector is chosen in the first step, unless the opener gives it
          const choice$: Observable<NorthConnectorChoice> = this.choosesConnector
            ? this.connectorChoice
            : of({ duplicateId: this.edition.duplicateId ?? null, type: this.edition.type ?? null });
          return choice$.pipe(switchMap(choice => this.loadConnector(choice)));
        }),
        switchMap(northConnector => {
          this.northConnector.set(northConnector);
          if (northConnector) {
            this.northType.set(northConnector.type);
          }
          return this.northConnectorService.getNorthManifest(this.northType()!);
        }),
        takeUntilDestroyed()
      )
      .subscribe(manifest => {
        if (!manifest) {
          return;
        }
        this.buildForm(manifest);
        this.manifest.set(manifest);
        if (this.mode() === 'edit') {
          this.savedSummary.set(this.summarizeConnector());
          this.savedTransformers.set(structuredClone(this.inMemoryTransformersWithOptions()));
        }
        if (this.steps.current() === 'connector') {
          this.steps.current.set(this.stepAfterConnector);
        }
      });

    // the errors of the connector step are flagged like those of the connector form
    this.connectorForm.events.pipe(takeUntilDestroyed()).subscribe(event => this.formEvent.set(event));
  }

  /** The chosen connector: the settings and transformers of a duplicated one are copied */
  private loadConnector(choice: NorthConnectorChoice): Observable<NorthConnectorDTO | null> {
    this.duplicateId = choice.duplicateId ?? '';
    if (choice.duplicateId) {
      return this.northConnectorService.findById(choice.duplicateId).pipe(this.state.pendingUntilFinalization());
    }
    this.northType.set((choice.type as OIBusNorthType) || null);
    return of(null);
  }

  /** Opens the next step: the first one, the connector, loads the chosen connector before */
  nextStep() {
    if (this.steps.current() === 'connector') {
      this.applyConnector(NORTH_CONNECTOR_STEPS[0]);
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
  goTo(step: NorthConnectorStep) {
    if (this.steps.current() === 'connector' && step !== 'connector') {
      this.applyConnector(step);
    } else {
      this.steps.current.set(step);
    }
  }

  /**
   * Loads the chosen connector, then opens the given step. The connector is built again when another one is chosen, which the
   * user confirms once it has been built: its settings and transformers start over.
   */
  private applyConnector(step: NorthConnectorStep) {
    if (this.connectorForm.invalid) {
      // shows the errors, without leaving the step
      this.steps.next();
      return;
    }
    const { id, type } = this.connectorForm.value;
    const choice: NorthConnectorChoice = { duplicateId: id || null, type: type || null };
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
      this.confirmationService.confirm({ messageKey: 'north.steps.confirm-connector-change', danger: true }).subscribe(apply);
    } else {
      apply();
    }
  }

  readonly northTypeHelpUrl = computed(() => this.docsUrlService.resolve('guide/north-connectors/' + this.northType()));

  private checkUniqueness(): ValidatorFn {
    return (control: AbstractControl): ValidationErrors | null => {
      const value = (control.value ?? '').toString().trim().toLowerCase();
      if (!value) {
        return null;
      }

      const isDuplicate = this.existingNorthConnectors().some(north => {
        const northConnector = this.northConnector();
        if (northConnector && north.id === northConnector.id) {
          return false;
        }
        return north.name.trim().toLowerCase() === value;
      });

      return isDuplicate ? { mustBeUnique: true } : null;
    };
  }

  private buildForm(manifest: NorthConnectorManifest) {
    const form = this.fb.group({
      name: this.fb.control('', {
        validators: [Validators.required, this.checkUniqueness()]
      }),
      description: '',
      enabled: true as boolean,
      settings: this.fb.group({}),
      caching: this.fb.group({
        trigger: this.fb.group({
          scanMode: this.fb.control<ScanModeDTO | null>(null, Validators.required),
          numberOfElements: [1_000, Validators.required],
          numberOfFiles: [1, Validators.required]
        }),
        throttling: this.fb.group({
          runMinDelay: [200, Validators.required],
          maxSize: [0, [Validators.required, Validators.min(0)]],
          maxNumberOfElements: [10_000, Validators.required],
          maxQueuedContents: [
            DEFAULT_NORTH_CACHE_QUEUE_LIMITS.maxQueuedContents,
            [
              Validators.required,
              positiveInteger,
              Validators.min(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContents.min),
              Validators.max(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContents.max)
            ]
          ],
          maxQueuedContentSize: [
            DEFAULT_NORTH_CACHE_QUEUE_LIMITS.maxQueuedContentSize,
            [
              Validators.required,
              positiveInteger,
              Validators.min(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContentSize.min),
              Validators.max(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContentSize.max)
            ]
          ]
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
      })
    });
    for (const attribute of manifest.settings.attributes) {
      addAttributeToForm(this.fb, form.controls.settings, attribute);
    }
    addEnablingConditions(form.controls.settings, manifest.settings.enablingConditions);
    // if we have a north connector, we initialize the values
    const northConnector = this.northConnector();
    if (northConnector) {
      const trigger = northConnector.caching.trigger;
      form.patchValue({
        ...northConnector,
        caching: {
          ...northConnector.caching,
          // use the scan mode of the list, to have the same ref (the fetched connector is not mutated)
          trigger: { ...trigger, scanMode: this.scanModes().find(element => element.id === trigger.scanMode.id)! }
        }
      });
      if (this.duplicateId) {
        // a copy needs its own name
        const names = this.existingNorthConnectors().map(north => north.name);
        form.controls.name.setValue(copyName(northConnector.name, names, this.translateService));
      }
      // Initialize in-memory transformers for edit mode to allow deferring persistence
      this.inMemoryTransformersWithOptions.set([...northConnector.transformers]);
    } else {
      // another choice of connector starts it over
      this.inMemoryTransformersWithOptions.set([]);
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
  private createOrUpdateNorthConnector(command: NorthConnectorCommandDTO): Observable<NorthConnectorDTO> {
    let createOrUpdate: Observable<NorthConnectorDTO>;
    if (this.mode() === 'edit') {
      createOrUpdate = this.northConnectorService.update(this.northConnector()!.id, command).pipe(
        tap(() => {
          this.notificationService.success('north.updated', { name: command.name });
          this.form()?.markAsPristine();
          this.connectorForm.markAsPristine();
        }),
        switchMap(() => this.northConnectorService.findById(this.northConnector()!.id))
      );
    } else {
      createOrUpdate = this.northConnectorService.create(command, this.duplicateId).pipe(
        tap(() => {
          this.notificationService.success('north.created', { name: command.name });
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
  private saveNorthConnector(): void {
    this.reviewServerIdentityBeforeSave()
      .pipe(
        switchMap(() => this.createOrUpdateNorthConnector(this.formNorthConnectorCommand)),
        this.state.pendingUntilFinalization()
      )
      .subscribe(northConnector => this.activeModal.close(northConnector));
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
  private stepControls(step: NorthConnectorStep): Array<AbstractControl> {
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
      case 'caching':
        return [form.controls.caching];
      case 'transformers':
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
      this.saveNorthConnector();
      return;
    }

    // Test: only validate the settings subsection
    const settings = this.form()!.controls.settings;
    settings.markAllAsTouched();
    if (!settings.valid) {
      return;
    }
    const modalRef = this.modalService.open(TestConnectionResultModalComponent);
    const component: TestConnectionResultModalComponent = modalRef.componentInstance;
    if (this.manifest()!.serverIdentity) {
      // kept in the form, saved with the connector
      component.allowServerTrust({
        trusted: this.serverTrust.identity ?? this.northConnector()?.serverTrust.identity ?? null,
        trust: identity => {
          this.serverTrust.trust(identity, settings.getRawValue());
          return of(undefined);
        }
      });
    }
    component.runTest(
      'north',
      this.northConnector()?.id || null,
      // only the settings are needed (the rest of the form, e.g. the scan mode, may not be filled yet)
      extractFormValue(settings.value)!,
      this.northType() as OIBusNorthType
    );
  }

  updateInMemoryTransformers(transformersWithOptions: Array<TransformerDTOWithOptions> | null) {
    if (transformersWithOptions) {
      this.inMemoryTransformersWithOptions.set(transformersWithOptions);
    } else {
      // When child signals backend update, refresh current connector view and in-memory cache
      this.northConnectorService.findById(this.northConnector()!.id).subscribe(northConnector => {
        this.northConnector.set(JSON.parse(JSON.stringify(northConnector)));
        this.inMemoryTransformersWithOptions.set([...northConnector.transformers]);
      });
    }
  }

  /** The connector as currently edited, summed up: see `reviewSummary` */
  private summarizeConnector(): NorthConnectorSummary {
    const form = this.form();
    const manifest = this.manifest();
    if (!form || !manifest) {
      return { general: [], settings: [], caching: [], transformers: [] };
    }
    const value = form.getRawValue();
    return {
      general: [
        { kind: 'text', labelKey: 'north.name', text: value.name || null, invalid: form.controls.name.invalid },
        { kind: 'text', labelKey: 'north.description', text: value.description || null },
        { kind: 'text', labelKey: 'north.status', text: this.translateService.instant(value.enabled ? 'enabled' : 'disabled') }
      ],
      settings: summarizeSettings(manifest.settings, extractFormValue(form.value.settings), {
        translateService: this.translateService,
        scanModes: this.scanModes(),
        certificates: this.certificates(),
        isInvalid: path => form.controls.settings.get(path)?.invalid ?? false
      }),
      caching: summarizeCaching(value.caching, this.translateService, path => form.controls.caching.get(path)?.invalid ?? false),
      transformers: [
        {
          kind: 'table',
          labelKey: 'north.transformers.title',
          columnKeys: ['north.transformers.source', 'north.transformers.output'],
          rows: this.inMemoryTransformersWithOptions().map(element => [
            formatTransformerSource(element, this.translateService).trim(),
            transformerName(element.transformer, this.translateService)
          ])
        }
      ]
    };
  }

  get formNorthConnectorCommand(): NorthConnectorCommandDTO {
    const formValue = this.form()!.value;
    return {
      name: formValue.name!,
      type: this.northType() as OIBusNorthType,
      description: formValue.description!,
      enabled: formValue.enabled!,
      settings: extractFormValue(formValue.settings)!,
      caching: {
        trigger: {
          scanModeId: formValue.caching!.trigger!.scanMode!.id,
          scanModeName: null,
          numberOfElements: formValue.caching!.trigger!.numberOfElements!,
          numberOfFiles: formValue.caching!.trigger!.numberOfFiles!
        },
        throttling: {
          runMinDelay: formValue.caching!.throttling!.runMinDelay!,
          maxSize: formValue.caching!.throttling!.maxSize!,
          maxNumberOfElements: formValue.caching!.throttling!.maxNumberOfElements!,
          maxQueuedContents: formValue.caching!.throttling!.maxQueuedContents!,
          maxQueuedContentSize: formValue.caching!.throttling!.maxQueuedContentSize!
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
      transformers: this.inMemoryTransformersWithOptions().map(element => ({
        id: element.id,
        transformerId: element.transformer.id,
        options: element.options,
        retrieveSecretsFromTransformer: element.retrieveSecretsFromTransformer,
        source: toSourceCommand(element.source)
      })),
      serverTrust: this.serverTrust.command()
    };
  }

  /**
   * Before saving an enabled connector checking the identity of its server: proposes to trust it when it must be reviewed.
   * Emits once the connector can be saved, trusting the identity in the form if the user does; nothing when cancelled.
   * Saving does not depend on reaching the server: the connector then waits until its server is trusted.
   */
  private reviewServerIdentityBeforeSave(): Observable<void> {
    const command = this.formNorthConnectorCommand;
    if (!this.manifest()!.serverIdentity || !command.enabled) {
      return of(undefined);
    }
    const northConnector = this.northConnector();
    return reviewServerIdentity(
      this.modalService,
      'save',
      this.northConnectorService.retrieveServerIdentity(northConnector?.id || 'create', command.settings, command.type),
      this.serverTrust.identity ?? northConnector?.serverTrust.identity ?? null
    ).pipe(
      tap(identity => {
        if (identity) {
          this.serverTrust.trust(identity, this.form()!.controls.settings.getRawValue());
        }
      }),
      map(() => undefined)
    );
  }
}

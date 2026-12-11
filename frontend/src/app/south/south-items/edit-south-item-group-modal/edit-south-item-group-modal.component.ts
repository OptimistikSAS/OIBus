import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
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
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map, Observable } from 'rxjs';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthItemGroupCommandDTO, SouthItemGroupDTO } from '@oibus/shared/api/south-connector.model';
import { IOT_FAMILY_SOUTH_TYPES, SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import {
  SouthCachingStrategy,
  SouthCachingThresholdType,
  SouthHistoryEmptyIntervalStrategy,
  SouthHistoryRecoveryStrategy
} from '@oibus/shared/domain/south-connector.model';

import { ScanModeCreator } from '../../../engine/scan-mode-list/scan-mode-creator.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../../shared/form/form-validation-directives';
import { SelectOrCreateComponent } from '../../../shared/form/select-or-create/select-or-create.component';
import { ObservableState, SaveButtonComponent } from '../../../shared/save-button/save-button.component';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { getScanModeAttribute, THRESHOLD_TYPES } from '../south-item-summary';

/** The settings of a historian connector hidden behind their summary in the modal */
const READING_CONTROLS = ['maxReadInterval', 'readDelay', 'startTimeOffset', 'endTimeOffset'] as const;

@Component({
  selector: 'oi-edit-south-item-group-modal',
  templateUrl: './edit-south-item-group-modal.component.html',
  styleUrl: './edit-south-item-group-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    ReactiveFormsModule,
    TranslateDirective,
    OI_FORM_VALIDATION_DIRECTIVES,
    SaveButtonComponent,
    SelectOrCreateComponent
  ]
})
export class EditSouthItemGroupModalComponent {
  private modal = inject(NgbActiveModal);
  private fb = inject(NonNullableFormBuilder);
  private unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly creator = inject(ScanModeCreator);

  readonly mode = signal<'create' | 'edit'>('create');
  /**
   * True when opened from south-detail (saves directly to API); false when opened from edit-south (changes are applied in-memory).
   * Set by the opener right after opening the modal, before its first change detection.
   */
  directSave = true;
  readonly state = new ObservableState();
  readonly scanModes = signal<Array<ScanModeDTO>>([]);
  readonly manifest = signal<SouthConnectorManifest | null>(null);
  /** The created scan modes are polling ones: none to create when the items only accept the subscription */
  readonly scanModeCreator = computed(() => {
    const manifest = this.manifest();
    return manifest && getScanModeAttribute(manifest).acceptableType !== 'SUBSCRIPTION' ? this.creator : null;
  });
  private group: SouthItemGroupDTO | SouthItemGroupCommandDTO | null = null;
  /** How many items the edited group has, null when not known (or when creating a group) */
  readonly itemCount = signal<number | null>(null);
  /**
   * Deletes the edited group (asking for a confirmation first), then emits; null when the group can't be deleted from here.
   * Set by the opener right after opening the modal.
   */
  deleteGroup: (() => Observable<void>) | null = null;
  /** The reading settings of a historian connector are hidden behind their summary until asked for */
  readonly readingOpen = signal(false);
  private existingGroups: ReadonlyArray<SouthItemGroupDTO | SouthItemGroupCommandDTO> = [];

  readonly recoveryStrategies: Array<{ value: SouthHistoryRecoveryStrategy; labelKey: string }> = [
    { value: 'oldest', labelKey: 'south.groups.recovery-strategy-oldest' },
    { value: 'newest', labelKey: 'south.groups.recovery-strategy-newest' }
  ];

  readonly emptyIntervalStrategies: Array<{ value: SouthHistoryEmptyIntervalStrategy; labelKey: string }> = [
    { value: 'keep', labelKey: 'south.groups.empty-interval-strategy-keep' },
    { value: 'advance', labelKey: 'south.groups.empty-interval-strategy-advance' }
  ];

  readonly cachingStrategies: Array<{ value: SouthCachingStrategy; labelKey: string }> = [
    { value: 'allValues', labelKey: 'south.groups.caching-strategy-all-values' },
    { value: 'onChange', labelKey: 'south.groups.caching-strategy-on-change' },
    { value: 'threshold', labelKey: 'south.groups.caching-strategy-threshold' }
  ];
  readonly thresholdTypes = THRESHOLD_TYPES;

  readonly form: FormGroup<{
    name: FormControl<string>;
    scanModeId: FormControl<string | null>;
    startTimeOffset: FormControl<number | null>;
    endTimeOffset: FormControl<number | null>;
    maxReadInterval: FormControl<number>;
    readDelay: FormControl<number>;
    recoveryStrategy: FormControl<SouthHistoryRecoveryStrategy>;
    emptyIntervalStrategy: FormControl<SouthHistoryEmptyIntervalStrategy>;
    cachingStrategy: FormControl<SouthCachingStrategy>;
    thresholdType: FormControl<SouthCachingThresholdType>;
    threshold: FormControl<number | null>;
    rangeLow: FormControl<number | null>;
    rangeHigh: FormControl<number | null>;
    maxCachingInterval: FormControl<number | null>;
  }> = this.fb.group({
    name: ['', [Validators.required, this.checkUniqueness()]],
    scanModeId: this.fb.control<string | null>(null, [Validators.required]),
    startTimeOffset: this.fb.control<number | null>(0, [Validators.min(-2147483648), Validators.max(2147483647)]),
    endTimeOffset: this.fb.control<number | null>(0, [Validators.min(-2147483648), Validators.max(2147483647)]),
    maxReadInterval: [3600, [Validators.min(0)]],
    readDelay: [200, [Validators.required, Validators.min(0)]],
    recoveryStrategy: this.fb.control<SouthHistoryRecoveryStrategy>('oldest'),
    emptyIntervalStrategy: this.fb.control<SouthHistoryEmptyIntervalStrategy>('keep'),
    cachingStrategy: this.fb.control<SouthCachingStrategy>('allValues'),
    thresholdType: this.fb.control<SouthCachingThresholdType>('absolute'),
    threshold: this.fb.control<number | null>(null),
    rangeLow: this.fb.control<number | null>(null),
    rangeHigh: this.fb.control<number | null>(null),
    maxCachingInterval: this.fb.control<number | null>(null, [Validators.min(0)])
  });
  readonly cachingStrategy = toSignal(this.form.controls.cachingStrategy.valueChanges, {
    initialValue: 'allValues' as SouthCachingStrategy
  });
  readonly thresholdType = toSignal(this.form.controls.thresholdType.valueChanges, {
    initialValue: 'absolute' as SouthCachingThresholdType
  });

  readonly hasHistorianCapabilities = computed(() => this.manifest()?.modes.history ?? false);
  /** What the reading settings sum up to, while they are hidden */
  readonly readingSummary = toSignal(
    this.form.valueChanges.pipe(
      map(() => {
        const value = this.form.getRawValue();
        return { maxReadInterval: `${value.maxReadInterval ?? ''}`, readDelay: `${value.readDelay ?? ''}` };
      })
    ),
    { initialValue: { maxReadInterval: '3600', readDelay: '200' } }
  );

  /**
   * True for the six "IoT family" south types (OPC UA, Modbus, ADS, OPC classic, S7, MQTT). There is no
   * manifest capability flag for this family, so it's checked directly against the connector type string.
   */
  readonly isIotFamilySouthType = computed(() => {
    const manifest = this.manifest();
    return !!manifest && IOT_FAMILY_SOUTH_TYPES.includes(manifest.id);
  });

  /**
   * True for IoT-family types minus MQTT, which does not support the 'threshold' caching strategy (MQTT
   * payloads aren't guaranteed numeric). Mirrors the item modal's `isThresholdAvailable` — a group's
   * cachingStrategy applies to every item of the group, so MQTT groups must not offer it either.
   */
  readonly isThresholdAvailable = computed(() => this.isIotFamilySouthType() && this.manifest()?.id !== 'mqtt');

  constructor() {
    // the threshold is required by the threshold caching strategy, and the range by a percentage threshold
    this.form.controls.cachingStrategy.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateThresholdValidators());
    this.form.controls.thresholdType.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateThresholdValidators());
    // the range high is checked against the range low
    this.form.controls.rangeLow.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.form.controls.rangeHigh.updateValueAndValidity({ emitEvent: false }));
  }

  private updateThresholdValidators() {
    const { threshold, rangeLow, rangeHigh } = this.form.controls;
    const thresholdStrategy = this.form.controls.cachingStrategy.value === 'threshold';
    const percentage = thresholdStrategy && this.form.controls.thresholdType.value === 'percentage';
    threshold.setValidators(thresholdStrategy ? [Validators.required] : []);
    rangeLow.setValidators(percentage ? [Validators.required] : []);
    rangeHigh.setValidators(
      percentage
        ? [
            Validators.required,
            control =>
              rangeLow.value !== null && control.value !== null && control.value <= rangeLow.value
                ? { rangeHighNotAboveRangeLow: true }
                : null
          ]
        : []
    );
    [threshold, rangeLow, rangeHigh].forEach(control => control.updateValueAndValidity({ emitEvent: false }));
  }

  prepareForCreation(
    scanModes: Array<ScanModeDTO>,
    existingGroups: ReadonlyArray<SouthItemGroupDTO | SouthItemGroupCommandDTO>,
    manifest: SouthConnectorManifest
  ) {
    this.mode.set('create');
    this.scanModes.set(scanModes);
    this.manifest.set(manifest);
    this.existingGroups = existingGroups;
    this.group = null;
    this.initForm(manifest);
  }

  prepareForEdition(
    scanModes: Array<ScanModeDTO>,
    existingGroups: ReadonlyArray<SouthItemGroupDTO | SouthItemGroupCommandDTO>,
    manifest: SouthConnectorManifest,
    group: SouthItemGroupDTO | SouthItemGroupCommandDTO,
    itemCount: number | null = null
  ) {
    this.mode.set('edit');
    this.itemCount.set(itemCount);
    this.scanModes.set(scanModes);
    this.existingGroups = existingGroups;
    this.manifest.set(manifest);
    this.group = group;
    this.initForm(manifest);
  }

  private checkUniqueness(): ValidatorFn {
    return (control: AbstractControl): ValidationErrors | null => {
      if (!control.value) {
        return null;
      }
      const isDuplicate = this.existingGroups.some(
        g => g.standardSettings.name.toLowerCase() === control.value.toLowerCase() && g.id !== this.group?.id
      );
      return isDuplicate ? { mustBeUnique: true } : null;
    };
  }

  private initForm(manifest: SouthConnectorManifest) {
    if (manifest.id === 'mqtt') {
      // Defense in depth alongside hiding the 'threshold' option in the template for MQTT groups —
      // matches the item modal's mqttCachingStrategyValidator.
      this.form.controls.cachingStrategy.addValidators(control =>
        control.value === 'threshold' ? { mqttThresholdNotAvailable: true } : null
      );
      this.form.controls.cachingStrategy.updateValueAndValidity();
    }

    if (this.group) {
      this.form.patchValue({
        name: this.group.standardSettings.name,
        scanModeId:
          (this.group as SouthItemGroupCommandDTO).standardSettings.scanModeId ||
          (this.group as SouthItemGroupDTO).standardSettings.scanMode.id,
        startTimeOffset: this.group.historySettings.startTimeOffset ?? 0,
        endTimeOffset: this.group.historySettings.endTimeOffset ?? 0,
        maxReadInterval: this.group.historySettings.maxReadInterval ?? 3600,
        readDelay: this.group.historySettings.readDelay ?? 200,
        recoveryStrategy: this.group.historySettings.recoveryStrategy ?? 'oldest',
        emptyIntervalStrategy: this.group.historySettings.emptyIntervalStrategy ?? 'keep',
        cachingStrategy: this.group.historySettings.cachingStrategy ?? 'allValues',
        thresholdType: this.group.historySettings.thresholdType ?? 'absolute',
        threshold: this.group.historySettings.threshold ?? null,
        rangeLow: this.group.historySettings.rangeLow ?? null,
        rangeHigh: this.group.historySettings.rangeHigh ?? null,
        maxCachingInterval: this.group.historySettings.maxCachingInterval ?? null
      });
    }
  }

  canDismiss(): Observable<boolean> | boolean {
    if (this.form.dirty) {
      return this.unsavedChangesConfirmation.confirmUnsavedChanges();
    }
    return true;
  }

  cancel() {
    this.modal.dismiss();
  }

  /** Deletes the group once confirmed: the modal closes without command */
  delete() {
    this.deleteGroup!().subscribe(() => this.modal.close(null));
  }

  /** The caching settings of the group, those its caching strategy uses: the others are not kept */
  private cachingSettings(
    formValue: ReturnType<typeof this.form.getRawValue>
  ): Pick<
    SouthItemGroupCommandDTO['historySettings'],
    'cachingStrategy' | 'thresholdType' | 'threshold' | 'rangeLow' | 'rangeHigh' | 'maxCachingInterval'
  > {
    const strategy = formValue.cachingStrategy;
    const threshold = strategy === 'threshold';
    const percentage = threshold && formValue.thresholdType === 'percentage';
    return {
      cachingStrategy: strategy,
      thresholdType: threshold ? formValue.thresholdType : null,
      threshold: threshold ? formValue.threshold : null,
      rangeLow: percentage ? formValue.rangeLow : null,
      rangeHigh: percentage ? formValue.rangeHigh : null,
      maxCachingInterval: strategy !== 'allValues' ? formValue.maxCachingInterval : null
    };
  }

  save() {
    if (!this.form.valid) {
      // an invalid reading setting is shown
      this.readingOpen.update(open => open || READING_CONTROLS.some(name => this.form.controls[name].invalid));
      return;
    }

    const formValue = this.form.getRawValue();
    const command: SouthItemGroupCommandDTO = {
      id: this.group?.id || '',
      standardSettings: {
        name: formValue.name!,
        scanModeId: formValue.scanModeId!
      },
      historySettings: {
        startTimeOffset: formValue.startTimeOffset ?? null,
        endTimeOffset: formValue.endTimeOffset ?? null,
        maxReadInterval: formValue.maxReadInterval! ?? null,
        readDelay: formValue.readDelay! ?? null,
        recoveryStrategy: formValue.recoveryStrategy! ?? null,
        emptyIntervalStrategy: formValue.emptyIntervalStrategy! ?? null,
        ...this.cachingSettings(formValue)
      }
    };
    this.modal.close({ mode: this.mode(), group: command });
  }
}

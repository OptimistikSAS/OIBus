import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, forwardRef, inject, input, OnInit, output, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, FormsModule, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ValidationErrorsComponent } from 'ngx-valdemort';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ItemLightDTO, SouthConnectorLightDTO, SouthItemGroupDTO, SouthItemGroupLightDTO } from '@oibus/shared/api/south-connector.model';
import { SourceOriginSouthDTO, TransformerDTO, TransformerDTOWithOptions, TransformerSourceDTO } from '@oibus/shared/api/transformer.model';
import { OIBusObjectAttribute } from '@oibus/shared/connector/form.model';
import { InputType } from '@oibus/shared/connector/transformer-manifest.model';
import { DataSourceType } from '@oibus/shared/domain/transformer.model';

import { SouthConnectorService } from '../../../services/south-connector.service';
import { addAttributeToForm, addEnablingConditions } from '../../../shared/form/dynamic-form.builder';
import { FormControlValidationDirective } from '../../../shared/form/form-control-validation.directive';
import { OIBUS_FORM_MODE } from '../../../shared/form/oibus-form-mode.token';
import { OIBusObjectFormControlComponent } from '../../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import {
  compareSettings,
  countChanges,
  SettingSummary,
  summarizeSettings
} from '../../../shared/form/oibus-settings-summary/settings-summary';
import { RequiredFieldDirective } from '../../../shared/form/required-field.directive';
import { ValErrorDelayDirective } from '../../../shared/form/val-error-delay.directive';
import { ModalStepsComponent } from '../../../shared/modal-steps/modal-steps.component';
import { submitsOnEnter } from '../../../shared/modal-steps/wizard-steps';
import { OIBusSouthTypeEnumPipe } from '../../../shared/oibus-south-type-enum.pipe';
import { ChecklistItem, ItemChecklistComponent } from '../../../shared/transformer/item-checklist/item-checklist.component';
import { SelectExistingTransformerComponent } from '../../../shared/transformer/select-existing-transformer/select-existing-transformer.component';
import { getAssociatedInputType, isTransformerApplicable } from '../../../shared/utils/utils';
import { formatTransformerSource, transformerName } from '../../north-summary';
import { findDefaultTransformer, resolveItemRouting, RoutedTransformer, secretsSource } from '../transformer-routing';
import { NorthTransformerTestComponent, TransformerTestItemSource } from '../transformer-test/transformer-test.component';

/** The source (and, for a south, the scope) a transformer is created for */
export interface TransformerSourcePreset {
  dataSourceType: DataSourceType;
  south?: SouthConnectorLightDTO;
  group?: SouthItemGroupLightDTO;
  items?: Array<ItemLightDTO>;
  /**
   * What to choose the transformer for, when neither a group nor items are given: by default, all the data of the source.
   * Otherwise, some of it only: a group or items of a south, or one data source of the OIBus API.
   */
  selection?: 'group' | 'items' | 'data-source';
}

/** What the editor of a transformer is opened with: the transformer edited, or the source of a new one */
export interface TransformerEditorSetup {
  southConnectors: Array<SouthConnectorLightDTO>;
  scanModes: Array<ScanModeDTO>;
  certificates: Array<CertificateDTO>;
  transformers: Array<TransformerDTO>;
  supportedOutputTypes: Array<string>;
  /** The transformers of the North, to tell what the edited one would send */
  existingTransformers: Array<TransformerDTOWithOptions>;
  /** The transformer edited, `null` for a new one */
  edited: TransformerDTOWithOptions | null;
  /** For a new transformer, its source and what of its data to choose */
  preset: TransformerSourcePreset | null;
  /** The history query whose transformer is edited, its source: `null` for the transformers of a North */
  history?: EditorHistorySource | null;
}

/**
 * A history query, the source of its transformers as the engine runs it: the history query is the south of its items, which
 * have neither group nor scan mode, and none of them is left out of a transformer.
 */
export interface EditorHistorySource {
  /** The history query, as the south of its transformers */
  south: SouthConnectorLightDTO;
  items: Array<ChecklistItem>;
  /** Whether the history query is saved: its items can then be tested */
  saved: boolean;
}

/** The items of the source of a transformer, with the groups of a south */
interface SourceItems {
  id: string;
  items: Array<ChecklistItem>;
  groups: Array<SouthItemGroupDTO>;
}

/** The steps of the editor: the data the transformer handles, then the transformer */
export type TransformerModalStep = 'data' | 'transformer';

/** A transformer as summed up to count what changed since it was saved: its source and the transformer, and its options */
export interface TransformerSummary {
  source: Array<SettingSummary>;
  options: Array<SettingSummary>;
}

/** What a transformer being configured would send of the items of its south */
export interface TransformerImpact {
  /** The items it would send */
  sent: number;
  /** Among them, the ones currently dropped */
  newlySent: number;
  /** Among them, the ones currently sent through another transformer */
  takenOver: number;
  /** The items of its scope another transformer applying first still sends */
  kept: number;
}

/** The id of the transformer being created, to tell how the items of its south would be routed */
const NEW_TRANSFORMER_ID = '\0new';

const toItemLight = (item: ItemLightDTO): ItemLightDTO => ({
  id: item.id,
  name: item.name,
  enabled: item.enabled,
  createdBy: item.createdBy,
  updatedBy: item.updatedBy,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

/** The south of a source as the API takes it: a south of the list also has its item counts, which it refuses */
const toSouthLight = (south: SouthConnectorLightDTO): SouthConnectorLightDTO => ({
  id: south.id,
  name: south.name,
  type: south.type,
  description: south.description,
  enabled: south.enabled,
  createdBy: south.createdBy,
  updatedBy: south.updatedBy,
  createdAt: south.createdAt,
  updatedAt: south.updatedAt
});

interface TransformerSourceOption {
  dataSourceType: DataSourceType | null;
  south: SouthConnectorLightDTO | null;
}

/**
 * The editor of a transformer of a North, in two steps: the data it handles, then the transformer and its options, tried
 * out beside them. It is shown under the transformer in the modal of its source, which saves the transformers of the source.
 */
@Component({
  selector: 'oi-north-transformer-editor',
  templateUrl: './north-transformer-editor.component.html',
  styleUrls: ['./north-transformer-editor.component.scss', '../routing-rows.scss'],
  imports: [
    ReactiveFormsModule,
    RequiredFieldDirective,
    FormsModule,
    TranslateDirective,
    TranslatePipe,
    OIBusObjectFormControlComponent,
    OIBusSouthTypeEnumPipe,
    FormControlValidationDirective,
    ValErrorDelayDirective,
    ValidationErrorsComponent,
    NorthTransformerTestComponent,
    SelectExistingTransformerComponent,
    ItemChecklistComponent,
    ModalStepsComponent,
    NgTemplateOutlet
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [
    {
      provide: OIBUS_FORM_MODE,
      // a copied transformer keeps the secrets left empty, as an edited one
      useFactory: (component: NorthTransformerEditorComponent) => () => (component.copiedFrom() ? 'edit' : component.mode()),
      deps: [forwardRef(() => NorthTransformerEditorComponent)]
    }
  ]
})
export class NorthTransformerEditorComponent implements OnInit {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translateService = inject(TranslateService);

  /** What the editor is opened with: see `TransformerEditorSetup` */
  readonly setup = input<TransformerEditorSetup | null>(null);
  /** Emits the transformer once its data is chosen and its options are valid */
  readonly applied = output<TransformerDTOWithOptions>();
  readonly cancelled = output<void>();
  readonly mode = signal<'create' | 'edit'>('create');
  readonly steps: ReadonlyArray<TransformerModalStep> = ['data', 'transformer'];
  /** The data step is shown first only when the data is to be chosen: a new transformer for all the data starts on the transformer */
  readonly step = signal<TransformerModalStep>('transformer');
  /** Whether the transformer is configured from scratch or copied from an existing North/History attachment (create mode only). */
  readonly creationMode = signal<'new' | 'from-north' | 'from-history'>('new');
  /** The saved transformer copied, whose secrets are kept (create mode only) */
  readonly copiedFrom = signal<string | null>(null);
  /** Stable source descriptor for the embedded transformer-test panel (updated on source change). */
  readonly transformerTestSource = signal<TransformerTestItemSource>({ kind: 'none' });
  readonly form: FormGroup<{
    source: FormControl<TransformerSourceOption>;
    apiDataSourceId: FormControl<string | null>;
    transformer: FormControl<TransformerDTO | null>;
    options: FormGroup;
  }> = this.fb.group({
    source: this.fb.control<TransformerSourceOption>(
      {
        dataSourceType: null,
        south: null
      },
      Validators.required
    ),
    apiDataSourceId: this.fb.control<string | null>(null),
    transformer: this.fb.control<TransformerDTO | null>(null, Validators.required),
    options: this.fb.group({})
  });
  /** Emits on every change of the form, so that what changed is kept up to date */
  private readonly formEvents = toSignal(this.form.events);
  /** The transformer as currently configured, summed up */
  readonly currentSummary = computed(() => {
    this.formEvents();
    // the scope of a south source is kept apart from the form
    this.selectionType();
    this.selectedGroup();
    this.selectedItems();
    this.excludeItems();
    return this.summarize();
  });
  /** The transformer as it was when opened for edition, to count what changed in the footer: null for a new one */
  readonly savedSummary = signal<TransformerSummary | null>(null);
  /** How many settings changed since the transformer was saved: null for a new one */
  readonly changeCount = computed(() => {
    const saved = this.savedSummary();
    if (!saved) return null;
    const summary = this.currentSummary();
    return countChanges(compareSettings(summary.source, saved.source)) + countChanges(compareSettings(summary.options, saved.options));
  });
  private allTransformers: Array<TransformerDTO> = [];
  readonly selectableOutputs = signal<Array<TransformerDTO>>([]);
  readonly supportedOutputTypes = signal<Array<string>>([]);
  /** The type of the data of the selected source (`null` when none is selected). */
  readonly sourceDataType = signal<InputType | null>(null);
  /** The south the transformer is configured for (`null` for the other sources) */
  readonly selectedSouth = signal<SouthConnectorLightDTO | null>(null);
  readonly manifest = signal<OIBusObjectAttribute | null>(null);
  readonly scanModes = signal<Array<ScanModeDTO>>([]);
  readonly certificates = signal<Array<CertificateDTO>>([]);
  readonly southConnectors = signal<Array<SouthConnectorLightDTO>>([]);
  private existingTransformerWithOptions: TransformerDTOWithOptions | null = null;

  readonly selectedItems = signal<Array<ItemLightDTO>>([]);
  readonly selectionType = signal<'all' | 'group' | 'items'>('all');
  /** Whether the selected items are left out of a transformer applying to all the items (of the south or of the group) */
  readonly excludeItems = signal(false);
  readonly availableGroups = signal<Array<SouthItemGroupLightDTO>>([]);
  readonly selectedGroup = signal<SouthItemGroupLightDTO | null>(null);
  /** Whether the source is set by the line it is configured from (or by the edited transformer): it is shown, not chosen */
  readonly presetSource = signal(false);
  /** The type of the source chosen (`null` until it is) */
  readonly sourceType = signal<DataSourceType | null>(null);
  /** Whether all the data of the source can be chosen: not when the transformer is added as an exception (a group, items, a data source) */
  readonly allItemsChoice = signal(true);
  /** For the OIBus API, whether the transformer handles all its data sources or one of them */
  readonly apiScope = signal<'all' | 'one'>('all');
  /** Shown when Next is clicked without source */
  readonly sourceRequired = signal(false);
  /** Whether the data of the transformer is chosen: its source, and the group, items or data source it handles */
  readonly dataChosen = computed(() => {
    this.formEvents();
    const { source, apiDataSourceId } = this.form.controls;
    return !!source.value.dataSourceType && this.scopeChosen() && (this.apiScope() === 'all' || !!apiDataSourceId.value);
  });
  /** Whether there is data to choose: what of a south or of the OIBus API (and the source itself when it is not set) */
  readonly hasDataStep = computed(() => !this.presetSource() || this.sourceType() === 'south' || this.sourceType() === 'oibus-api');
  /** The transformers of the North, to tell which items the configured one would send */
  readonly existingTransformers = signal<Array<TransformerDTOWithOptions>>([]);
  /** Whether the OIBus API and the OIAnalytics setpoints can be chosen as the source of a new transformer */
  readonly oibusApiAvailable = signal(true);
  readonly setpointsAvailable = signal(true);
  /** The selected south, with its groups and items */
  readonly southConnector = signal<SourceItems | null>(null);
  /** The history query whose transformer is edited: `null` for the transformers of a North */
  readonly history = signal<EditorHistorySource | null>(null);
  /** Shown when specific items are chosen without any */
  readonly itemsRequired = signal(false);

  /** What the transformer would send of the items of its south, given the transformers of the North and their order */
  readonly impact = computed<TransformerImpact | null>(() => {
    const southConnector = this.southConnector();
    const source = this.southSource();
    if (!southConnector || !source || !this.scopeChosen()) return null;
    const id = this.existingTransformerWithOptions?.id ?? NEW_TRANSFORMER_ID;
    const existing: Array<RoutedTransformer> = this.existingTransformers();
    const candidate: RoutedTransformer = { id, source };
    // An edited transformer keeps its place in the list, a new one comes last
    const transformers = existing.some(transformer => transformer.id === id)
      ? existing.map(transformer => (transformer.id === id ? candidate : transformer))
      : [...existing, candidate];
    const impact: TransformerImpact = { sent: 0, newlySent: 0, takenOver: 0, kept: 0 };
    for (const item of southConnector.items) {
      const itemRef = { id: item.id, groupId: item.group?.id ?? null };
      if (resolveItemRouting(transformers, southConnector.id, itemRef)?.transformer.id === id) {
        impact.sent++;
        const before = resolveItemRouting(existing, southConnector.id, itemRef);
        if (!before) {
          impact.newlySent++;
        } else if (before.transformer.id !== id) {
          impact.takenOver++;
        }
      } else if (this.inScope(source, item)) {
        impact.kept++;
      }
    }
    return impact;
  });

  /** The ids of the items of the south the transformer applies to, the first one being tested beside the options */
  readonly scopeItemIds = computed<Array<string>>(() => {
    const southConnector = this.southConnector();
    const source = this.southSource();
    if (!southConnector || !source) return [];
    return southConnector.items.filter(item => this.inScope(source, item)).map(item => item.id);
  });

  /** The transformer the data of the source goes through unless another one is chosen, listed first */
  readonly suggestedId = computed(
    () => findDefaultTransformer(this.selectableOutputs(), this.sourceDataType(), this.supportedOutputTypes())?.id ?? null
  );

  /** The items which can be left out: those of the group, or all the items of the south */
  readonly leaveOutCandidates = computed<Array<ChecklistItem>>(() => {
    const items = this.southConnector()?.items ?? [];
    const group = this.selectionType() === 'group' ? this.selectedGroup() : null;
    return group ? items.filter(item => item.group?.id === group.id) : items;
  });

  /** The number of items of each group of the south, by group id */
  readonly groupItemCounts = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.southConnector()?.items ?? []) {
      if (item.group) counts.set(item.group.id, (counts.get(item.group.id) ?? 0) + 1);
    }
    return counts;
  });

  /** The data the transformer handles, in a few words, recalled on the transformer step */
  readonly scopeSummary = computed<string | null>(() => {
    this.formEvents();
    const translate = (key: string, params?: Record<string, unknown>) =>
      this.translateService.instant(`north.transformers.modal.summary.${key}`, params);
    if (this.sourceType() === 'oibus-api') {
      const dataSourceId = this.form.controls.apiDataSourceId.value;
      return this.apiScope() === 'one' && dataSourceId ? translate('data-source', { id: dataSourceId }) : translate('all-data-sources');
    }
    if (!this.selectedSouth()) return null;
    const items = this.selectedItems();
    if (this.selectionType() === 'items') {
      return items.length === 1 ? items[0].name : translate('items', { count: items.length });
    }
    const group = this.selectionType() === 'group' ? this.selectedGroup() : null;
    const scope = group ? translate('group', { name: group.name }) : translate('all-items');
    return this.excludeItems() && items.length ? `${scope} · ${translate('left-out', { count: items.length })}` : scope;
  });

  ngOnInit() {
    const setup = this.setup();
    if (!setup) return;
    this.history.set(setup.history ?? null);
    this.existingTransformers.set(setup.existingTransformers);
    const { southConnectors, scanModes, certificates, transformers, supportedOutputTypes } = setup;
    if (setup.edited) {
      this.prepareForEdition(southConnectors, scanModes, certificates, transformers, supportedOutputTypes, setup.edited);
    } else {
      this.prepareForCreation(southConnectors, scanModes, certificates, transformers, supportedOutputTypes, setup.preset);
    }
  }

  prepareForCreation(
    southConnectors: Array<SouthConnectorLightDTO>,
    scanModes: Array<ScanModeDTO>,
    certificates: Array<CertificateDTO>,
    transformers: Array<TransformerDTO>,
    supportedOutputTypes: Array<string>,
    preset: TransformerSourcePreset | null = null
  ) {
    this.mode.set('create');
    this.southConnectors.set(southConnectors);
    this.scanModes.set(scanModes);
    this.certificates.set(certificates);
    this.allTransformers = transformers;
    this.supportedOutputTypes.set(supportedOutputTypes);
    this.buildForm();
    // a new transformer starts with its data, preset or chosen first
    this.step.set('data');
    if (!preset) return;
    this.presetSource.set(true);
    this.form.controls.source.setValue({ dataSourceType: preset.dataSourceType, south: preset.south ?? null });
    if (preset.group) {
      this.selectionType.set('group');
      this.selectedGroup.set(preset.group);
    } else if (preset.items?.length) {
      this.selectionType.set('items');
      this.selectedItems.set(preset.items);
    } else if (preset.selection === 'data-source') {
      this.setApiScope('one');
    } else if (preset.selection) {
      this.setSelectionType(preset.selection);
    }
    // an exception is added for some of the data only, which is chosen first
    this.allItemsChoice.set(!preset.group && !preset.items?.length && !preset.selection);
    // the setpoints have no data to choose
    if (!this.hasDataStep()) this.step.set('transformer');
  }

  prepareForEdition(
    southConnectors: Array<SouthConnectorLightDTO>,
    scanModes: Array<ScanModeDTO>,
    certificates: Array<CertificateDTO>,
    transformers: Array<TransformerDTO>,
    supportedOutputTypes: Array<string>,
    transformerWithOptionsToEdit: TransformerDTOWithOptions
  ) {
    this.mode.set('edit');
    this.presetSource.set(true);
    this.southConnectors.set(southConnectors);
    this.scanModes.set(scanModes);
    this.certificates.set(certificates);
    this.allTransformers = transformers;
    this.supportedOutputTypes.set(supportedOutputTypes);
    this.existingTransformerWithOptions = transformerWithOptionsToEdit;
    this.selectedItems.set([]);
    if (transformerWithOptionsToEdit.source.type === 'south') {
      // Pre-load items and groups if editing with a south connector
      this.selectedSouth.set(transformerWithOptionsToEdit.source.south);
      this.loadSouth(transformerWithOptionsToEdit.source.south.id);
      this.selectedItems.set(transformerWithOptionsToEdit.source.items);
      const excludedItems = transformerWithOptionsToEdit.source.excludedItems ?? [];
      if (transformerWithOptionsToEdit.source.items.length === 0 && excludedItems.length > 0) {
        this.excludeItems.set(true);
        this.selectedItems.set(excludedItems);
      }
      if (transformerWithOptionsToEdit.source.group) {
        this.selectionType.set('group');
        this.selectedGroup.set(transformerWithOptionsToEdit.source.group);
      } else if (this.selectedItems().length > 0) {
        this.selectionType.set('items');
      } else {
        this.selectionType.set('all');
      }
    }

    const sourceValue = {
      dataSourceType: transformerWithOptionsToEdit.source.type,
      south: transformerWithOptionsToEdit.source.type === 'south' ? (transformerWithOptionsToEdit.source.south ?? null) : null
    };
    this.buildForm();
    this.updateSelectableOutput(sourceValue);
    // the edited transformer stays listed, even when it would no longer be proposed for its source
    if (!this.selectableOutputs().some(transformer => transformer.id === transformerWithOptionsToEdit.transformer.id)) {
      this.selectableOutputs.update(transformers => [transformerWithOptionsToEdit.transformer, ...transformers]);
    }
    this.createOptionsForm(transformerWithOptionsToEdit.transformer);

    // trigger rebuild of options form
    this.form.patchValue(
      {
        source: sourceValue,
        apiDataSourceId:
          transformerWithOptionsToEdit.source.type === 'oibus-api' ? (transformerWithOptionsToEdit.source.dataSourceId ?? null) : null,
        transformer: transformerWithOptionsToEdit.transformer,
        options: transformerWithOptionsToEdit.options
      },
      { emitEvent: false }
    );
    this.form.controls.source.disable({ emitEvent: false });
    if (transformerWithOptionsToEdit.source.type === 'oibus-api' && transformerWithOptionsToEdit.source.dataSourceId) {
      this.setApiScope('one');
    }
    // an exception stays an exception: the transformer for all the data is changed from the source
    this.allItemsChoice.set(this.selectionType() === 'all' && this.apiScope() === 'all');
    this.step.set('transformer');
    this.savedSummary.set(this.summarize());
  }

  buildForm() {
    this.form.controls.source.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(source => {
      this.updateSelectableOutput(source);
      // In 'from-north'/'from-history' mode the transformer/options come from the copy-picker, not from the Output
      // select below, so changing the source shouldn't wipe them out. Otherwise, the obvious transformer for the data of
      // the source is proposed.
      if (this.creationMode() === 'new') {
        this.form.patchValue({
          transformer: findDefaultTransformer(this.selectableOutputs(), this.sourceDataType(), this.supportedOutputTypes()),
          options: {}
        });
      }
      this.sourceRequired.set(false);
      this.selectionType.set('all');
      this.setApiScope('all');
      this.excludeItems.set(false);
      this.selectedItems.set([]);
      this.selectedGroup.set(null);
      this.availableGroups.set([]);
      this.southConnector.set(null);
      if (source.south) {
        this.loadSouth(source.south.id);
      }
    });

    this.form.controls.transformer.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(newTransformer => {
      if (newTransformer) {
        this.createOptionsForm(newTransformer);
      } else {
        this.form.setControl('options', this.fb.group({}));
      }
    });
  }

  createOptionsForm(newTransformer: TransformerDTO) {
    const manifest = newTransformer.manifest;
    this.manifest.set(manifest);
    this.form.setControl('options', this.fb.group({}));
    for (const attribute of manifest.attributes) {
      addAttributeToForm(this.fb, this.form.controls.options, attribute);
    }
    addEnablingConditions(this.form.controls.options, manifest.enablingConditions);
  }

  setCreationMode(mode: 'new' | 'from-north' | 'from-history') {
    this.creationMode.set(mode);
    this.copiedFrom.set(null);
    this.form.patchValue({ transformer: null, options: {} });
  }

  isSelectedTransformer(transformer: TransformerDTO): boolean {
    return this.form.controls.transformer.value?.id === transformer.id;
  }

  /** Picks one of the transformers available for the source */
  selectTransformer(transformer: TransformerDTO) {
    if (this.isSelectedTransformer(transformer)) return;
    this.form.controls.transformer.setValue(transformer);
    this.form.controls.transformer.markAsDirty();
  }

  transformerName(transformer: TransformerDTO): string {
    return transformerName(transformer, this.translateService);
  }

  /** Called when the user picks an already-configured transformer attachment to copy as a starting point. */
  applyExistingTransformer(selection: { id: string; transformer: TransformerDTO; options: Record<string, unknown> }) {
    this.copiedFrom.set(selection.id);
    this.createOptionsForm(selection.transformer);
    this.form.patchValue({ transformer: selection.transformer, options: selection.options }, { emitEvent: false });
  }

  /** The saved transformer holding the secrets left empty in the options: the one edited or copied */
  secretsSource(): string | undefined {
    const transformer = this.form.controls.transformer.value;
    const edited = this.existingTransformerWithOptions;
    return transformer
      ? secretsSource({
          id: edited?.id ?? '',
          transformer,
          retrieveSecretsFromTransformer: edited?.retrieveSecretsFromTransformer ?? this.copiedFrom() ?? undefined
        })
      : undefined;
  }

  /** Whether the transformer was changed since the editor opened */
  isDirty(): boolean {
    return this.form.dirty || (this.changeCount() ?? 0) > 0;
  }

  cancel() {
    this.cancelled.emit();
  }

  /** Pressing Enter in a field goes to the transformer step, or saves the transformer */
  onEnter(event: Event) {
    if (submitsOnEnter(event)) {
      event.preventDefault();
      this.save();
    }
  }

  /** Opens a step: the transformer step once the data is chosen */
  goTo(step: TransformerModalStep) {
    if (step === 'transformer') {
      this.next();
    } else {
      this.step.set(step);
    }
  }

  /** Goes to the transformer step once the data is chosen, or shows what to fix */
  next() {
    if (!this.checkData()) return;
    this.step.set('transformer');
  }

  /** Submitting the form: from the data step, goes to the transformer; from the transformer step, applies it */
  save(): boolean {
    if (this.step() === 'data') {
      this.next();
      return false;
    }
    return this.apply();
  }

  /**
   * Applies the transformer from any step, or shows what to fix on the step to fix it: whether it was applied. An edited
   * transformer left unchanged is applied as it was.
   */
  apply(): boolean {
    if (!this.checkData()) {
      this.step.set('data');
      return false;
    }
    if (!this.form.valid) {
      this.form.markAllAsTouched();
      this.step.set('transformer');
      return false;
    }
    const edited = this.existingTransformerWithOptions;
    if (edited && this.changeCount() === 0) {
      this.applied.emit(edited);
      return true;
    }
    const retrieveSecretsFromTransformer = this.secretsSource();
    this.applied.emit({
      id: edited ? edited.id : `temp_${Date.now()}`,
      source: this.source()!,
      transformer: this.form.controls.transformer.value!,
      options: this.form.value.options,
      ...(retrieveSecretsFromTransformer && { retrieveSecretsFromTransformer })
    });
    return true;
  }

  /** Whether the data of the transformer is chosen, showing what is missing otherwise */
  private checkData(): boolean {
    this.checkItems();
    this.sourceRequired.set(!this.form.controls.source.value.dataSourceType);
    this.form.controls.apiDataSourceId.markAsTouched();
    return this.dataChosen();
  }

  /** The source of the transformer, as configured: `null` until it is chosen */
  private source(): TransformerSourceDTO | null {
    const sourceType = this.existingTransformerWithOptions
      ? this.existingTransformerWithOptions.source.type
      : this.form.controls.source.value.dataSourceType;
    switch (sourceType) {
      case 'south':
        return this.southSource();
      case 'oibus-api':
        // Without data source, the transformer applies to every data source
        return {
          type: 'oibus-api',
          dataSourceId: (this.apiScope() === 'one' && this.form.controls.apiDataSourceId.value) || undefined
        };
      case 'oianalytics-setpoint':
        return { type: 'oianalytics-setpoint' };
      default:
        return null;
    }
  }

  /** The transformer as currently configured, summed up: see `currentSummary` */
  private summarize(): TransformerSummary {
    const transformer = this.form.controls.transformer.value;
    const source = this.source();
    const manifest = this.manifest();
    return {
      source: [
        {
          kind: 'text',
          labelKey: 'north.transformers.source',
          text: source ? formatTransformerSource({ source }, this.translateService).trim() : null
        },
        {
          kind: 'text',
          labelKey: 'north.transformers.list.transformer',
          text: transformer ? transformerName(transformer, this.translateService) : null
        }
      ],
      options:
        transformer && manifest
          ? summarizeSettings(manifest, this.form.controls.options.value, {
              translateService: this.translateService,
              scanModes: this.scanModes(),
              certificates: this.certificates()
            })
          : []
    };
  }

  /** Whether the group or the items of a south source are chosen: without, the transformer would apply to all the items */
  private scopeChosen(): boolean {
    if (this.selectionType() === 'group') return !!this.selectedGroup();
    return this.selectionType() !== 'items' || this.selectedItems().length > 0;
  }

  /** Whether the chosen scope is fine, telling what is missing otherwise */
  private checkItems(): boolean {
    this.itemsRequired.set(!!this.selectedSouth() && !this.scopeChosen());
    return !this.itemsRequired();
  }

  /** The south source of the transformer, as configured */
  southSource(): SourceOriginSouthDTO | null {
    const south = this.selectedSouth();
    if (!south) return null;
    const selectedGroup = this.selectedGroup();
    return {
      type: 'south',
      south: toSouthLight(south),
      group: this.selectionType() === 'group' && selectedGroup ? { id: selectedGroup.id, name: selectedGroup.name } : undefined,
      items: this.selectionType() === 'items' ? this.selectedItems().map(toItemLight) : [],
      excludedItems: this.selectionType() !== 'items' && this.excludeItems() ? this.selectedItems().map(toItemLight) : []
    };
  }

  compareSource(o1: TransformerSourceOption | null, o2: TransformerSourceOption | null): boolean {
    if (!o1 || !o2) return o1 === o2;
    // Compare Input Types
    if (o1.dataSourceType !== o2.dataSourceType) return false;
    // Compare South Connectors (handle objects or nulls)
    return (o1.south?.id ?? null) === (o2.south?.id ?? null);
  }

  compareGroups(g1: SouthItemGroupLightDTO | null, g2: SouthItemGroupLightDTO | null): boolean {
    return g1 && g2 ? g1.id === g2.id : g1 === g2;
  }

  private updateSelectableOutput(source: TransformerSourceOption) {
    // Keep the embedded test panel's source in sync (only south sources can run an item).
    const history = this.history();
    if (history) {
      this.transformerTestSource.set(
        history.saved ? { kind: 'history', id: history.south.id, southType: history.south.type } : { kind: 'none' }
      );
    } else {
      this.transformerTestSource.set(
        source.south ? { kind: 'south', id: source.south.id, southType: source.south.type } : { kind: 'none' }
      );
    }

    this.selectedSouth.set(source.south);
    this.sourceType.set(source.dataSourceType);
    const dataType = this.getSourceDataType(source);
    this.sourceDataType.set(dataType);
    const applicable = this.allTransformers.filter(element => isTransformerApplicable(element, dataType, this.supportedOutputTypes()));
    const suggested = findDefaultTransformer(applicable, dataType, this.supportedOutputTypes());
    this.selectableOutputs.set(suggested ? [suggested, ...applicable.filter(element => element !== suggested)] : applicable);
  }

  /** Loads the groups and items of the south, to choose the scope of the transformer and to tell which items it would send */
  private loadSouth(southId: string) {
    const history = this.history();
    if (history) {
      this.southConnector.set({ id: history.south.id, items: history.items, groups: [] });
      return;
    }
    this.southConnectorService.findById(southId).subscribe(southConnector => {
      // The source may have changed in the meantime
      if (this.selectedSouth()?.id !== southId) return;
      this.southConnector.set(southConnector);
      this.availableGroups.set(southConnector.groups.map(group => ({ id: group.id, name: group.standardSettings.name })));
    });
  }

  /** Whether an item is in the scope of a south source: listed, in its group, or not left out of all the items */
  private inScope(source: SourceOriginSouthDTO, item: ChecklistItem): boolean {
    if (source.items.length > 0) return source.items.some(element => element.id === item.id);
    if ((source.excludedItems ?? []).some(element => element.id === item.id)) return false;
    return !source.group || item.group?.id === source.group.id;
  }

  /** The type of the data the source sends, `null` when no source is selected. */
  private getSourceDataType(source: TransformerSourceOption): InputType | null {
    switch (source.dataSourceType) {
      case 'south':
        return source.south ? getAssociatedInputType(source.south.type) : null;
      case 'oianalytics-setpoint':
        // The setpoints are records: their reference and value
        return 'record-list';
      case 'oibus-api':
        return 'file';
      default:
        return null;
    }
  }

  /** The items checked in the list: the items of the transformer, or the ones it leaves out */
  setSelectedItems(items: Array<ItemLightDTO>) {
    this.itemsRequired.set(false);
    this.selectedItems.set(items);
  }

  setSelectionType(type: 'all' | 'group' | 'items') {
    this.selectionType.set(type);
    this.itemsRequired.set(false);
    this.excludeItems.set(false);
    if (type !== 'items') {
      this.selectedItems.set([]);
    }
    if (type !== 'group') {
      this.selectedGroup.set(null);
    }
  }

  selectGroup(group: SouthItemGroupLightDTO | null) {
    this.itemsRequired.set(false);
    this.selectedGroup.set(group);
    // only the items of the group can be left out of it
    const groupItemIds = new Set(this.leaveOutCandidates().map(item => item.id));
    this.selectedItems.update(items => items.filter(item => groupItemIds.has(item.id)));
  }

  /** Leaves (or no longer leaves) some items out of the transformer applying to all the items */
  setExcludeItems(exclude: boolean) {
    this.excludeItems.set(exclude);
    this.selectedItems.set([]);
  }

  /** Handles all the data sources of the OIBus API, or one of them, whose id is then required */
  setApiScope(scope: 'all' | 'one') {
    this.apiScope.set(scope);
    const control = this.form.controls.apiDataSourceId;
    control.setValidators(scope === 'one' ? Validators.required : null);
    if (scope === 'all') {
      control.setValue(null, { emitEvent: false });
    }
    control.updateValueAndValidity({ emitEvent: false });
  }

  /** The icon of a choice, filled when it is selected */
  radioIcon(selected: boolean): string {
    return selected ? 'fa-solid fa-circle-dot text-primary' : 'fa-regular fa-circle text-body-secondary';
  }

  /** What the transformer would send, in one sentence */
  impactSentence(impact: TransformerImpact): string {
    const translate = (key: string, count: number) => this.translateService.instant(`north.transformers.modal.impact.${key}`, { count });
    const parts = [translate('sent', impact.sent)];
    if (impact.newlySent) parts.push(translate('newly-sent', impact.newlySent));
    if (impact.takenOver) parts.push(translate('taken-over', impact.takenOver));
    if (impact.kept) parts.push(translate('kept', impact.kept));
    return parts.join(' · ');
  }
}

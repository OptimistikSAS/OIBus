import { ChangeDetectionStrategy, Component, computed, DestroyRef, forwardRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, FormsModule, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal, NgbDropdown, NgbDropdownAnchor, NgbDropdownItem, NgbDropdownMenu } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ItemLightDTO } from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions, TransformerDTO } from '@oibus/shared/api/transformer.model';
import { OIBusObjectAttribute } from '@oibus/shared/connector/form.model';
import { OIBusSouthType } from '@oibus/shared/connector/south-manifest.model';
import { InputType } from '@oibus/shared/connector/transformer-manifest.model';

import {
  NorthTransformerTestComponent,
  TransformerTestItemSource
} from '../../../north/north-transformers/transformer-test/transformer-test.component';
import { addAttributeToForm, addEnablingConditions } from '../../../shared/form/dynamic-form.builder';
import { FormControlValidationDirective } from '../../../shared/form/form-control-validation.directive';
import { OIBUS_FORM_MODE } from '../../../shared/form/oibus-form-mode.token';
import { OIBusObjectFormControlComponent } from '../../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { RequiredFieldDirective } from '../../../shared/form/required-field.directive';
import { PillComponent } from '../../../shared/pill/pill.component';
import { ObservableState, SaveButtonComponent } from '../../../shared/save-button/save-button.component';
import { SelectExistingTransformerComponent } from '../../../shared/transformer/select-existing-transformer/select-existing-transformer.component';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { getAssociatedInputType, isTransformerApplicable } from '../../../shared/utils/utils';

@Component({
  selector: 'oi-edit-history-query-transformer-modal',
  templateUrl: './edit-history-query-transformer-modal.component.html',
  styleUrl: './edit-history-query-transformer-modal.component.scss',
  imports: [
    ReactiveFormsModule,
    RequiredFieldDirective,
    FormsModule,
    TranslateDirective,
    SaveButtonComponent,
    TranslatePipe,
    OIBusObjectFormControlComponent,
    FormControlValidationDirective,
    NgbDropdown,
    NgbDropdownAnchor,
    NgbDropdownMenu,
    NgbDropdownItem,
    PillComponent,
    NorthTransformerTestComponent,
    SelectExistingTransformerComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  viewProviders: [
    {
      provide: OIBUS_FORM_MODE,
      useFactory: (component: EditHistoryQueryTransformerModalComponent) => () => component.mode(),
      deps: [forwardRef(() => EditHistoryQueryTransformerModalComponent)]
    }
  ]
})
export class EditHistoryQueryTransformerModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly state = new ObservableState();
  readonly mode = signal<'create' | 'edit'>('create');
  /** Whether the transformer is configured from scratch or copied from an existing North/History attachment (create mode only). */
  readonly creationMode = signal<'new' | 'from-north' | 'from-history'>('new');
  /** True when opened from history-query-detail (saves directly to API); false when opened from edit-history-query (changes are applied in-memory). */
  readonly directSave = signal(true);
  readonly form: FormGroup<{
    transformer: FormControl<TransformerDTO | null>;
    options: FormGroup;
  }> = this.fb.group({
    transformer: this.fb.control<TransformerDTO | null>(null, Validators.required),
    options: this.fb.group({})
  });
  /** The transformer and options of the form, also changed by code (copy from an existing attachment, options form rebuilt) */
  readonly selectedTransformer = signal<TransformerDTO | null>(null);
  readonly selectedOptions = signal<Record<string, unknown>>({});
  private allTransformers: Array<TransformerDTO> = [];
  readonly selectableOutputs = signal<Array<TransformerDTO>>([]);
  readonly supportedOutputTypes = signal<Array<string>>([]);
  /** The type of the data of the history query's south (`null` until it is known). */
  readonly sourceDataType = signal<InputType | null>(null);
  readonly manifest = signal<OIBusObjectAttribute | null>(null);
  readonly scanModes = signal<Array<ScanModeDTO>>([]);
  readonly certificates = signal<Array<CertificateDTO>>([]);
  private southType: OIBusSouthType | null = null;
  private existingTransformerWithOptions: HistoryTransformerDTOWithOptions | null = null;
  /** History query id (present only when saved); enables the "from item" test input. */
  private historyId: string | null = null;
  /** Stable source descriptor for the embedded transformer-test panel. */
  readonly transformerTestSource = signal<TransformerTestItemSource>({ kind: 'none' });

  private selectableItems: Array<ItemLightDTO> = [];
  readonly selectedItems = signal<Array<ItemLightDTO>>([]);
  readonly selectionType = signal<'all' | 'items'>('all');
  /** The ids of the items the transformer applies to, the first one being tested; `null` for all the items */
  readonly scopeItemIds = computed(() => (this.selectionType() === 'items' ? this.selectedItems().map(item => item.id) : null));
  readonly searchResults = signal<Array<ItemLightDTO>>([]);
  readonly filteredItems = signal<Array<ItemLightDTO>>([]);
  readonly totalSearchResults = signal(0);
  readonly itemSearchText = signal('');
  readonly searchInteracted = signal(false);

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.syncFormValue());
  }

  filterItems() {
    const searchText = this.itemSearchText().toLowerCase();
    const matchingItems = this.selectableItems.filter(item => item.name.toLowerCase().includes(searchText));
    const searchResults = matchingItems.filter(item => !this.selectedItems().some(element => element.id === item.id));
    this.searchResults.set(searchResults);
    this.totalSearchResults.set(searchResults.length);
    this.filteredItems.set(matchingItems.slice(0, 10));
  }

  onSearchTextChange(searchText: string) {
    this.itemSearchText.set(searchText);
    this.filterItems();
  }

  onDropdownOpenChange(isOpen: boolean) {
    if (isOpen) {
      // Items should already be pre-loaded, but just in case
      if (this.filteredItems().length === 0) {
        this.filterItems();
      }
    }
  }

  prepareForCreation(
    southType: OIBusSouthType,
    scanModes: Array<ScanModeDTO>,
    certificates: Array<CertificateDTO>,
    transformers: Array<TransformerDTO>,
    supportedOutputTypes: Array<string>,
    selectableItems: Array<ItemLightDTO>,
    historyId: string | null = null
  ) {
    this.mode.set('create');
    this.historyId = historyId;
    this.southType = southType;
    this.scanModes.set(scanModes);
    this.certificates.set(certificates);
    this.allTransformers = transformers;
    this.supportedOutputTypes.set(supportedOutputTypes);
    this.selectableItems = selectableItems;
    this.buildForm();

    // Pre-load items
    this.filterItems();
  }

  prepareForEdition(
    southType: OIBusSouthType,
    scanModes: Array<ScanModeDTO>,
    certificates: Array<CertificateDTO>,
    transformers: Array<TransformerDTO>,
    supportedOutputTypes: Array<string>,
    selectableItems: Array<ItemLightDTO>,
    transformerWithOptionsToEdit: HistoryTransformerDTOWithOptions,
    historyId: string | null = null
  ) {
    this.mode.set('edit');
    this.historyId = historyId;
    this.southType = southType;
    this.scanModes.set(scanModes);
    this.certificates.set(certificates);
    this.existingTransformerWithOptions = transformerWithOptionsToEdit;
    this.allTransformers = transformers;
    this.supportedOutputTypes.set(supportedOutputTypes);
    // copied, so that the edited transformer is left untouched until the modal is saved
    this.selectedItems.set([...transformerWithOptionsToEdit.items]);
    this.selectionType.set(transformerWithOptionsToEdit.items.length > 0 ? 'items' : 'all');
    this.selectableItems = selectableItems;

    this.buildForm();
    this.createOptionsForm(transformerWithOptionsToEdit.transformer);
    // trigger rebuild of options form
    this.form.patchValue(
      { transformer: transformerWithOptionsToEdit.transformer, options: transformerWithOptionsToEdit.options },
      { emitEvent: false }
    );
    this.syncFormValue();

    // Pre-load items
    this.filterItems();
  }

  buildForm() {
    this.transformerTestSource.set(
      this.historyId && this.southType ? { kind: 'history', id: this.historyId, southType: this.southType } : { kind: 'none' }
    );
    this.form.controls.transformer.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(newTransformer => {
      if (newTransformer) {
        this.createOptionsForm(newTransformer);
      } else {
        this.form.setControl('options', this.fb.group({}));
      }
    });
    this.updateSelectableOutput(this.southType!);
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
    this.form.patchValue({ transformer: null, options: {} });
  }

  /** Called when the user picks an already-configured transformer attachment to copy as a starting point. */
  applyExistingTransformer(selection: { transformer: TransformerDTO; options: Record<string, unknown> }) {
    this.createOptionsForm(selection.transformer);
    this.form.patchValue({ transformer: selection.transformer, options: selection.options }, { emitEvent: false });
    this.syncFormValue();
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

  save() {
    if (!this.form.valid) {
      return;
    }

    const result: HistoryTransformerDTOWithOptions = {
      id: this.existingTransformerWithOptions ? this.existingTransformerWithOptions.id : `temp_${Date.now()}`,
      transformer: this.form.value.transformer!,
      options: this.form.value.options,
      items:
        this.selectionType() === 'all'
          ? []
          : this.selectedItems().map(item => ({
              id: item.id,
              name: item.name,
              enabled: item.enabled,
              createdBy: item.createdBy,
              updatedBy: item.updatedBy,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt
            }))
    };
    this.modal.close(result);
  }

  compareTransformers(t1: TransformerDTO | null, t2: TransformerDTO | null): boolean {
    return t1 && t2 ? t1.id === t2.id : t1 === t2;
  }

  private syncFormValue() {
    this.selectedTransformer.set(this.form.controls.transformer.value);
    this.selectedOptions.set(this.form.controls.options.value);
  }

  private updateSelectableOutput(southType: OIBusSouthType) {
    const dataType = getAssociatedInputType(southType);
    this.sourceDataType.set(dataType);
    this.selectableOutputs.set(
      this.allTransformers.filter(element => isTransformerApplicable(element, dataType, this.supportedOutputTypes()))
    );
  }

  toggleItem(item: ItemLightDTO) {
    if (this.isItemSelected(item)) {
      this.selectedItems.update(selectedItems => selectedItems.filter(i => i.id !== item.id));
      if (item.name.toLowerCase().includes(this.itemSearchText().toLowerCase())) {
        this.searchResults.update(searchResults => [...searchResults, item]);
      }
    } else {
      this.selectedItems.update(selectedItems => [...selectedItems, item]);
      this.searchResults.update(searchResults => searchResults.filter(i => i.id !== item.id));
    }
  }

  isItemSelected(item: ItemLightDTO): boolean {
    return this.selectedItems().some(i => i.id === item.id);
  }

  removeItem(itemToRemove: ItemLightDTO) {
    this.selectedItems.update(selectedItems => selectedItems.filter(item => item.id !== itemToRemove.id));
  }

  setSelectionType(type: 'all' | 'items') {
    this.selectionType.set(type);
    if (type !== 'items') {
      this.selectedItems.set([]);
      this.searchInteracted.set(false);
      this.searchResults.set([]);
      this.filteredItems.set([]);
      this.totalSearchResults.set(0);
    } else {
      this.filterItems();
    }
  }

  selectAllResults() {
    const newItems = this.searchResults().filter(item => !this.isItemSelected(item));
    this.selectedItems.update(selectedItems => [...selectedItems, ...newItems]);
    // Clear search results since all items are now selected
    this.searchResults.set([]);
    this.totalSearchResults.set(0);
  }

  removeAllItems() {
    this.selectedItems.set([]);
    // Refresh search results to include previously selected items
    this.filterItems();
  }
}

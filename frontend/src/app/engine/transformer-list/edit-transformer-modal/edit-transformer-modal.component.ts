import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { Observable, startWith, switchMap } from 'rxjs';

import { CustomTransformerCommandDTO, CustomTransformerDTO, TransformerDTO } from '@oibus/shared/api/transformer.model';
import { OIBusAttribute } from '@oibus/shared/connector/form.model';
import { INPUT_TYPES, InputType, OUTPUT_TYPES, OutputType } from '@oibus/shared/connector/transformer-manifest.model';
import { DEFAULT_CUSTOM_TRANSFORMER_MAX_INPUT_SIZE, maxCustomTransformerInputSize } from '@oibus/shared/domain/engine.model';
import { CUSTOM_TRANSFORMER_LANGUAGES, TransformerLanguage } from '@oibus/shared/domain/transformer.model';

import { EngineService } from '../../../services/engine.service';
import { TransformerService } from '../../../services/transformer.service';
import { ConfirmationService } from '../../../shared/confirmation.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../../shared/form/form-validation-directives';
import { ManifestAttributesArrayComponent } from '../../../shared/form/manifest-builder/manifest-attributes-array/manifest-attributes-array.component';
import { OiCodeBlockComponent } from '../../../shared/form/oi-code-block/oi-code-block.component';
import { positiveInteger } from '../../../shared/form/validators';
import { OibusInputDataTypeEnumPipe } from '../../../shared/oibus-input-data-type-enum.pipe';
import { OibusOutputDataTypeEnumPipe } from '../../../shared/oibus-output-data-type-enum.pipe';
import { OIBusTransformerLanguageEnumPipe } from '../../../shared/oibus-transformer-language-enum.pipe';
import { ObservableState, SaveButtonComponent } from '../../../shared/save-button/save-button.component';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { TransformerTestComponent } from '../transformer-test/transformer-test.component';

@Component({
  selector: 'oi-edit-transformer-modal',
  templateUrl: './edit-transformer-modal.component.html',
  styleUrl: './edit-transformer-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    TranslateDirective,
    OI_FORM_VALIDATION_DIRECTIVES,
    OiCodeBlockComponent,
    SaveButtonComponent,
    OibusInputDataTypeEnumPipe,
    OibusOutputDataTypeEnumPipe,
    OIBusTransformerLanguageEnumPipe,
    ManifestAttributesArrayComponent,
    TranslatePipe,
    TransformerTestComponent
  ]
})
export class EditTransformerModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly transformerService = inject(TransformerService);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly engineService = inject(EngineService);

  readonly mode = signal<'create' | 'edit'>('create');
  readonly state = new ObservableState();

  readonly customTransformer = signal<CustomTransformerDTO | null>(null);

  readonly inputTypes = INPUT_TYPES;
  readonly outputTypes = OUTPUT_TYPES;
  readonly languages = CUSTOM_TRANSFORMER_LANGUAGES;
  /** The largest maximum input size, half the custom transformer memory set in the engine settings: null until known */
  readonly maxInputSizeLimit = signal<number | null>(null);

  readonly form = this.fb.group({
    name: ['', Validators.required],
    description: '',
    inputType: [null as InputType | null, Validators.required],
    outputType: [null as OutputType | null, Validators.required],
    timeout: [2000, [Validators.required, Validators.min(100)]],
    maxInputSize: [DEFAULT_CUSTOM_TRANSFORMER_MAX_INPUT_SIZE, [Validators.required, positiveInteger, Validators.min(1)]],
    language: [null as TransformerLanguage | null, Validators.required],
    customCode: ['', Validators.required],
    attributes: this.fb.control([] as Array<OIBusAttribute>)
  });

  private readonly formValue = toSignal(this.form.valueChanges.pipe(startWith(this.form.value)));
  private readonly formValid = toSignal(this.form.statusChanges.pipe(startWith(this.form.status)));
  readonly language = toSignal(this.form.controls.language.valueChanges, { initialValue: this.form.controls.language.value });

  constructor() {
    this.engineService
      .getEngineSettings()
      .pipe(takeUntilDestroyed())
      .subscribe(settings => {
        const limit = maxCustomTransformerInputSize(settings.transformation.customTransformerMemory);
        this.maxInputSizeLimit.set(limit);
        const control = this.form.controls.maxInputSize;
        control.setValidators([Validators.required, positiveInteger, Validators.min(1), Validators.max(limit)]);
        // A new transformer gets the default, within the memory of the sandbox
        if (this.mode() === 'create' && control.pristine) {
          control.setValue(Math.min(DEFAULT_CUSTOM_TRANSFORMER_MAX_INPUT_SIZE, limit));
        }
        control.updateValueAndValidity();
      });
    this.form.controls.language.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      if (this.mode() === 'create') {
        this.generateCodeTemplate();
      }
    });
  }

  readonly transformerCommand = computed<CustomTransformerCommandDTO | null>(() => {
    if (this.formValid() !== 'VALID') return null;
    if (this.mode() === 'edit' && !this.customTransformer()) return null;
    const formValue = this.formValue()!;
    return {
      type: 'custom',
      inputType: formValue.inputType!,
      outputType: formValue.outputType!,
      language: formValue.language!,
      name: formValue.name!,
      description: formValue.description!,
      timeout: formValue.timeout!,
      maxInputSize: formValue.maxInputSize!,
      customCode: formValue.customCode!,
      customManifest: {
        type: 'object',
        key: 'options',
        translationKey: 'configuration.oibus.manifest.transformers.choose-transformer-modal.options',
        attributes: formValue.attributes!,
        enablingConditions: [],
        validators: [],
        displayProperties: {
          visible: true,
          wrapInBox: false
        }
      }
    };
  });

  prepareForCreation() {
    this.mode.set('create');
    this.generateCodeTemplate();
  }

  private generateCodeTemplate() {
    const template = this.getCodeTemplate();
    this.form.patchValue({ customCode: template });
  }

  private getCodeTemplate(): string {
    const language = this.form.controls.language.value || 'javascript';
    if (language === 'typescript') {
      return `// Custom transformer function
// This function will be called for each input data
function transform(inputData: string, source: string, filename: string, options: any): { data: any; filename: string; numberOfElement?: number } {
  // Parse the input data
  let data = inputData;
  try {
    data = JSON.parse(inputData);
  } catch (e) {
    data = inputData;
  }

  // Your transformation logic here
  // data: the parsed input data to transform
  // options: the transformer options configured by the user
  // Return the transformed data in the expected format

  return {
    data: data,
    filename: filename,
    numberOfElement: Array.isArray(data) ? data.length : 1
  };
}`;
    } else {
      return `// Custom transformer function
// This function will be called for each input data
function transform(inputData, source, filename, options) {
  let data = inputData;
  // Parse the input data
  try {
    data = JSON.parse(inputData);
  } catch (e) {
    data = inputData;
  }

  // Your transformation logic here
  // data: the parsed input data to transform
  // options: the transformer options configured by the user
  // Return the transformed data in the expected format

  return {
    data: data,
    filename: filename,
    numberOfElement: Array.isArray(data) ? data.length : 1
  };
}`;
    }
  }

  prepareForEdition(transformer: CustomTransformerDTO) {
    this.mode.set('edit');
    this.customTransformer.set(transformer);
    this.form.patchValue({
      name: transformer.name,
      description: transformer.description,
      timeout: transformer.timeout,
      maxInputSize: transformer.maxInputSize,
      customCode: transformer.customCode,
      attributes: transformer.manifest.attributes,
      inputType: transformer.inputType,
      outputType: transformer.outputType,
      language: transformer.language
    });
  }

  canDismiss(): Observable<boolean> | boolean {
    if (this.form?.dirty) {
      return this.unsavedChangesConfirmation.confirmUnsavedChanges();
    }
    return true;
  }

  cancel() {
    this.modal.dismiss();
  }

  save() {
    const command = this.transformerCommand();
    if (!command) return;

    let obs: Observable<TransformerDTO>;
    const customTransformer = this.customTransformer();
    if (this.mode() === 'create') {
      obs = this.transformerService.create(command);
    } else {
      obs = this.confirmationService
        .confirm({
          messageKey: 'configuration.oibus.manifest.transformers.confirm-edit',
          interpolateParams: { name: customTransformer!.name }
        })
        .pipe(
          switchMap(() => this.transformerService.update(customTransformer!.id, command)),
          switchMap(() => this.transformerService.findById(customTransformer!.id))
        );
    }
    obs.pipe(this.state.pendingUntilFinalization()).subscribe(transformer => {
      this.modal.close(transformer);
    });
  }
}

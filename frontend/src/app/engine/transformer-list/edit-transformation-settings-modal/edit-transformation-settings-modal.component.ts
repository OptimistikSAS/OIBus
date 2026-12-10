import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { DEFAULT_TRANSFORMATION_SETTINGS, TRANSFORMATION_SETTINGS_BOUNDS } from '@oibus/shared/domain/engine.model';

import { EngineService } from '../../../services/engine.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../../shared/form/form-validation-directives';
import { positiveInteger } from '../../../shared/form/validators';
import { NotificationService } from '../../../shared/notification.service';

/** The validators of a transformation setting: a whole number within its bounds */
const bounded = ({ min, max }: { min: number; max: number }) => [
  Validators.required,
  positiveInteger,
  Validators.min(min),
  Validators.max(max)
];

@Component({
  selector: 'oi-edit-transformation-settings-modal',
  templateUrl: './edit-transformation-settings-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, TranslateDirective, ReactiveFormsModule, OI_FORM_VALIDATION_DIRECTIVES]
})
export class EditTransformationSettingsModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly engineService = inject(EngineService);
  private readonly notificationService = inject(NotificationService);

  readonly form = inject(NonNullableFormBuilder).group({
    // In MiB
    largeFileSize: [DEFAULT_TRANSFORMATION_SETTINGS.largeFileSize, bounded(TRANSFORMATION_SETTINGS_BOUNDS.largeFileSize)],
    maxConcurrentLargeFiles: [
      DEFAULT_TRANSFORMATION_SETTINGS.maxConcurrentLargeFiles,
      bounded(TRANSFORMATION_SETTINGS_BOUNDS.maxConcurrentLargeFiles)
    ],
    maxConcurrentCustomTransformers: [
      DEFAULT_TRANSFORMATION_SETTINGS.maxConcurrentCustomTransformers,
      bounded(TRANSFORMATION_SETTINGS_BOUNDS.maxConcurrentCustomTransformers)
    ],
    // In MiB
    customTransformerMemory: [
      DEFAULT_TRANSFORMATION_SETTINGS.customTransformerMemory,
      bounded(TRANSFORMATION_SETTINGS_BOUNDS.customTransformerMemory)
    ]
  });

  initialize(settings: EngineSettingsDTO) {
    this.form.setValue({ ...settings.transformation });
  }

  save() {
    if (!this.form.valid) {
      return;
    }
    this.engineService.updateEngineTransformation(this.form.getRawValue()).subscribe(() => {
      this.notificationService.success('engine.transformation-settings.updated');
      this.modal.close();
    });
  }

  cancel() {
    this.modal.dismiss();
  }
}

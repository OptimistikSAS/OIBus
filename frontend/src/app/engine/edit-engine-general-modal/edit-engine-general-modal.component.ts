import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { STANDARD_CERTIFICATE_AUTHORITIES, StandardCertificateAuthorities } from '@oibus/shared/domain/engine.model';

import { EngineService } from '../../services/engine.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { NotificationService } from '../../shared/notification.service';

@Component({
  selector: 'oi-edit-engine-general-modal',
  templateUrl: './edit-engine-general-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, TranslateDirective, ReactiveFormsModule, OI_FORM_VALIDATION_DIRECTIVES]
})
export class EditEngineGeneralModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly engineService = inject(EngineService);
  private readonly notificationService = inject(NotificationService);

  readonly form = inject(NonNullableFormBuilder).group({
    name: ['', Validators.required],
    description: [''],
    standardCertificateAuthorities: ['bundled' as StandardCertificateAuthorities]
  });
  readonly standardCertificateAuthorities = STANDARD_CERTIFICATE_AUTHORITIES;

  initialize(settings: EngineSettingsDTO) {
    this.form.patchValue({
      name: settings.general.name,
      description: settings.general.description ?? '',
      standardCertificateAuthorities: settings.general.standardCertificateAuthorities
    });
  }

  save() {
    if (!this.form.valid) {
      return;
    }
    const { name, description, standardCertificateAuthorities } = this.form.getRawValue();
    this.engineService
      .updateEngineGeneral({ name, description: description.trim() || null, standardCertificateAuthorities })
      .subscribe(() => {
        this.notificationService.success('engine.updated');
        this.modal.close();
      });
  }

  cancel() {
    this.modal.dismiss();
  }
}

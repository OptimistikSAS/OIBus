import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { CertificateService } from '../../services/certificate.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';

/**
 * Adds the host key of an SSH server to the store, as a trusted entry: from a `.pub` file or a line of a `known_hosts` file
 */
@Component({
  selector: 'oib-import-ssh-host-key-modal',
  templateUrl: './import-ssh-host-key-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, OI_FORM_VALIDATION_DIRECTIVES, SaveButtonComponent]
})
export class ImportSshHostKeyModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly certificateService = inject(CertificateService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);

  readonly state = new ObservableState();
  readonly error = signal<string | null>(null);
  readonly form = this.fb.group({
    name: ['', Validators.required],
    description: '',
    publicKey: ['', Validators.required]
  });

  canDismiss(): Observable<boolean> | boolean {
    return this.form.dirty ? this.unsavedChangesConfirmation.confirmUnsavedChanges() : true;
  }

  cancel() {
    this.modal.dismiss();
  }

  save() {
    if (!this.form.valid) {
      return;
    }
    this.error.set(null);
    this.certificateService
      .importSshHostKey(this.form.getRawValue())
      .pipe(this.state.pendingUntilFinalization())
      .subscribe({
        next: (certificate: CertificateDTO) => this.modal.close(certificate),
        error: (message: string) => this.error.set(message)
      });
  }
}

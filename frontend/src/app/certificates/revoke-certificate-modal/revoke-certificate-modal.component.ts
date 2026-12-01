import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { CertificateService } from '../../services/certificate.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';

/**
 * Revokes a certificate, once its consequences are shown: what uses it, and that it is never presented nor trusted any
 * more. The reason is optional.
 */
@Component({
  selector: 'oib-revoke-certificate-modal',
  templateUrl: './revoke-certificate-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, OI_FORM_VALIDATION_DIRECTIVES]
})
export class RevokeCertificateModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly certificateService = inject(CertificateService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly revokedCertificate = signal<CertificateDTO | null>(null);
  readonly pending = signal(false);
  readonly error = signal<string | null>(null);
  readonly form = this.fb.group({ reason: ['', Validators.maxLength(1024)] });

  prepare(certificate: CertificateDTO) {
    this.revokedCertificate.set(certificate);
  }

  cancel() {
    this.modal.dismiss();
  }

  revoke() {
    const certificate = this.revokedCertificate();
    if (!certificate || !this.form.valid) {
      return;
    }
    this.pending.set(true);
    this.error.set(null);
    const reason = this.form.controls.reason.value.trim();
    this.certificateService.revoke(certificate.id, { reason: reason || null }).subscribe({
      next: () => this.modal.close(),
      error: (message: string) => {
        this.pending.set(false);
        this.error.set(message);
      }
    });
  }
}

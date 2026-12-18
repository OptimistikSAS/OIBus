import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { CertificateAuthorityDTO, CertificateDTO } from '@oibus/shared/api/certificate.model';

import { CertificateService } from '../../services/certificate.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { authorityName } from '../certificate-display';

/**
 * Revokes a certificate, once its consequences are shown: what uses it, and that it is never presented nor trusted any
 * more. Or a certification authority of Node.js or of the operating system, once the servers reached through it are shown.
 * The reason is optional.
 */
@Component({
  selector: 'oi-revoke-certificate-modal',
  templateUrl: './revoke-certificate-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, OI_FORM_VALIDATION_DIRECTIVES]
})
export class RevokeCertificateModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly certificateService = inject(CertificateService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly revokedCertificate = signal<CertificateDTO | null>(null);
  readonly revokedAuthority = signal<CertificateAuthorityDTO | null>(null);
  /** The name of what is revoked: the common name of a certification authority */
  readonly name = computed(() => {
    const authority = this.revokedAuthority();
    return authority ? authorityName(authority) : (this.revokedCertificate()?.name ?? '');
  });
  readonly pending = signal(false);
  readonly error = signal<string | null>(null);
  readonly form = this.fb.group({ reason: ['', Validators.maxLength(1024)] });

  prepare(certificate: CertificateDTO) {
    this.revokedCertificate.set(certificate);
  }

  prepareAuthority(authority: CertificateAuthorityDTO) {
    this.revokedAuthority.set(authority);
  }

  cancel() {
    this.modal.dismiss();
  }

  revoke() {
    const certificate = this.revokedCertificate();
    const authority = this.revokedAuthority();
    if ((!certificate && !authority) || !this.form.valid) {
      return;
    }
    this.pending.set(true);
    this.error.set(null);
    const command = { reason: this.form.controls.reason.value.trim() || null };
    const revocation = authority
      ? this.certificateService.revokeAuthority(authority.fingerprint, command)
      : this.certificateService.revoke(certificate!.id, command);
    revocation.subscribe({
      next: () => this.modal.close(),
      error: (message: string) => {
        this.pending.set(false);
        this.error.set(message);
      }
    });
  }
}

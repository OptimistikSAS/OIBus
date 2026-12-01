import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { CERTIFICATE_PURPOSES, CertificatePurpose } from '@oibus/shared/domain/certificate.model';

/** How a certificate is added to the store */
export type CertificateAddMethod = 'generate' | 'import' | 'ssh-host-key';

/** What is added to the store, and how */
export interface CertificateAddChoice {
  purpose: CertificatePurpose;
  method: CertificateAddMethod;
}

/** The ways of adding a certificate of a purpose: trusted, imported or an SSH host key; presented, generated or imported */
export function addMethodsOf(purpose: CertificatePurpose): ReadonlyArray<CertificateAddMethod> {
  return purpose === 'trust' ? ['import', 'ssh-host-key'] : ['generate', 'import'];
}

/**
 * The first step of adding a certificate to the store: what it is for (trusting a server or a certification authority,
 * presenting it as a server, or as a client), then how it is added
 */
@Component({
  selector: 'oib-add-certificate-modal',
  templateUrl: './add-certificate-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe]
})
export class AddCertificateModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly purposes = CERTIFICATE_PURPOSES;
  /** True when the purpose is given (by the field of a connector): only the way of adding it is asked */
  readonly purposePreset = signal(false);
  readonly form = this.fb.group({
    purpose: this.fb.control<CertificatePurpose>('trust'),
    method: this.fb.control<CertificateAddMethod>('import')
  });
  private readonly purpose = toSignal(this.form.controls.purpose.valueChanges, { initialValue: this.form.controls.purpose.value });
  readonly methods = computed(() => addMethodsOf(this.purpose()));

  constructor() {
    this.form.controls.purpose.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(purpose => this.form.controls.method.setValue(addMethodsOf(purpose)[0]));
  }

  /** Asks only how a certificate of the given purpose is added */
  prepare(purpose: CertificatePurpose) {
    this.purposePreset.set(true);
    this.form.controls.purpose.setValue(purpose);
  }

  cancel() {
    this.modal.dismiss();
  }

  next() {
    const choice: CertificateAddChoice = this.form.getRawValue();
    this.modal.close(choice);
  }
}

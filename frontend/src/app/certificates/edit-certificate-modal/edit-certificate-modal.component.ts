import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { distinctUntilChanged, Observable, switchMap } from 'rxjs';

import { CertificateCommandDTO, CertificateDTO } from '@oibus/shared/api/certificate.model';
import { CERTIFICATE_KEY_TYPES, CertificateKeyType, CertificatePurpose, EC_KEY_SIZES } from '@oibus/shared/domain/certificate.model';

import { CertificateService } from '../../services/certificate.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { checkedPurposes, KeyPairPurposesComponent, keyPairPurposesGroup, setKeyPairPurposes } from '../key-pair-purposes';

/** The key size of a new certificate: RSA 4096, or EC P-256 */
const DEFAULT_KEY_SIZES: Record<CertificateKeyType, number> = { rsa: 4096, ec: 256 };
const RSA_KEY_SIZE_VALIDATORS = [Validators.required, Validators.min(2048), Validators.max(16384)];

@Component({
  selector: 'oib-edit-certificate-modal',
  templateUrl: './edit-certificate-modal.component.html',
  styleUrl: './edit-certificate-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    ReactiveFormsModule,
    TranslateDirective,
    OI_FORM_VALIDATION_DIRECTIVES,
    SaveButtonComponent,
    KeyPairPurposesComponent
  ]
})
export class EditCertificateModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly certificateService = inject(CertificateService);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly mode = signal<'create' | 'edit'>('create');
  /** A trusted certificate has no private key: it is not regenerated */
  readonly trusted = signal(false);
  readonly state = new ObservableState();
  private certificate: CertificateDTO | null = null;
  /** The key types offered: only RSA when the certificate is created for OPC UA or the Azure authentication */
  readonly keyTypes = signal<ReadonlyArray<CertificateKeyType>>(CERTIFICATE_KEY_TYPES);
  readonly ecKeySizes = EC_KEY_SIZES;
  readonly form = this.fb.group({
    name: ['', Validators.required],
    description: '',
    // what a certificate OIBus presents is for (a trusted certificate is only trusted)
    purposes: keyPairPurposesGroup(this.fb),
    regenerateCertificate: true,
    certificateOptions: this.fb.group({
      commonName: ['', Validators.required],
      countryName: ['', Validators.required],
      stateOrProvinceName: ['', Validators.required],
      localityName: ['', Validators.required],
      organizationName: ['', Validators.required],
      keyType: this.fb.control<CertificateKeyType>('rsa'),
      keySize: [DEFAULT_KEY_SIZES.rsa, RSA_KEY_SIZE_VALIDATORS],
      daysBeforeExpiry: [3650, Validators.required]
    })
  });

  readonly keyType = toSignal(this.form.controls.certificateOptions.controls.keyType.valueChanges, {
    initialValue: this.form.controls.certificateOptions.controls.keyType.value
  });

  /** Whether the certificate is (re)generated, as a signal for the template (the form is also patched by `prepareForEdition()`) */
  readonly regenerateCertificate = toSignal(this.form.controls.regenerateCertificate.valueChanges, {
    initialValue: this.form.controls.regenerateCertificate.value
  });

  constructor() {
    this.form.controls.regenerateCertificate.valueChanges.pipe(takeUntilDestroyed()).subscribe(next => {
      if (next) {
        this.form.controls.certificateOptions.enable();
      } else {
        this.form.controls.certificateOptions.disable();
      }
    });
    // An RSA key size is a number of bits, an EC key size the size of its curve. Enabling the options emits the key type
    // again: only a change of key type resets the size
    const { keyType, keySize } = this.form.controls.certificateOptions.controls;
    keyType.valueChanges.pipe(distinctUntilChanged(), takeUntilDestroyed()).subscribe(next => {
      keySize.setValidators(next === 'ec' ? Validators.required : RSA_KEY_SIZE_VALIDATORS);
      keySize.setValue(DEFAULT_KEY_SIZES[next]);
    });
  }

  /**
   * @param options.keyTypes the key types the certificate may have: all of them by default, only RSA for OPC UA or the Azure
   * authentication
   * @param options.purpose what the certificate is for, checked
   * @param options.purposeLocked whether the purpose cannot be unchecked: the one of the field the certificate is created for
   */
  prepareForCreation(
    options: { keyTypes?: ReadonlyArray<CertificateKeyType>; purpose?: CertificatePurpose; purposeLocked?: boolean } = {}
  ) {
    const keyTypes = options.keyTypes ?? CERTIFICATE_KEY_TYPES;
    this.mode.set('create');
    this.keyTypes.set(keyTypes);
    this.form.controls.certificateOptions.controls.keyType.setValue(keyTypes[0]);
    const purpose = options.purpose ?? 'client-authentication';
    setKeyPairPurposes(this.form.controls.purposes, [purpose], options.purposeLocked ? purpose : undefined);
  }

  prepareForEdition(certificate: CertificateDTO) {
    this.mode.set('edit');
    this.certificate = certificate;
    this.trusted.set(certificate.kind === 'trusted');

    this.form.patchValue({
      name: certificate.name,
      description: certificate.description,
      regenerateCertificate: false
    });
    if (certificate.kind === 'key-pair') {
      setKeyPairPurposes(this.form.controls.purposes, certificate.purposes);
    } else {
      this.form.controls.purposes.disable();
    }
    // Regenerated with the same key by default
    const { keyType, keySize } = this.form.controls.certificateOptions.controls;
    if (certificate.keyType === 'rsa' || certificate.keyType === 'ec') {
      keyType.setValue(certificate.keyType);
      // An imported EC key may be on a curve OIBus does not generate (P-521): its default curve is kept then
      if (certificate.keySize && (certificate.keyType === 'rsa' || (EC_KEY_SIZES as ReadonlyArray<number>).includes(certificate.keySize))) {
        keySize.setValue(certificate.keySize);
      }
    }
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
    if (!this.form.valid) {
      return;
    }

    const formValue = this.form.value;

    const command: CertificateCommandDTO = {
      name: formValue.name!,
      description: formValue.description!,
      // kept for a trusted certificate
      ...(this.trusted() ? {} : { purposes: checkedPurposes(this.form.controls.purposes) }),
      regenerateCertificate: formValue.regenerateCertificate!,
      options:
        formValue.certificateOptions == null
          ? null
          : {
              commonName: formValue.certificateOptions.commonName!,
              countryName: formValue.certificateOptions.countryName!,
              stateOrProvinceName: formValue.certificateOptions.stateOrProvinceName!,
              localityName: formValue.certificateOptions.localityName!,
              organizationName: formValue.certificateOptions.organizationName!,
              keyType: formValue.certificateOptions.keyType!,
              keySize: formValue.certificateOptions.keySize!,
              daysBeforeExpiry: formValue.certificateOptions.daysBeforeExpiry!
            }
    };

    let obs: Observable<CertificateDTO>;
    if (this.mode() === 'create') {
      obs = this.certificateService.create(command);
    } else {
      obs = this.certificateService
        .update(this.certificate!.id, command)
        .pipe(switchMap(() => this.certificateService.findById(this.certificate!.id)));
    }
    obs.pipe(this.state.pendingUntilFinalization()).subscribe(certificate => {
      this.modal.close(certificate);
    });
  }
}

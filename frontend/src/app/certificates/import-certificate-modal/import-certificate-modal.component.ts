import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal, NgbCollapse } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map, Observable } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { CertificateKind, CertificatePurpose } from '@oibus/shared/domain/certificate.model';

import { CertificateService } from '../../services/certificate.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { checkedPurposes, KeyPairPurposesComponent, keyPairPurposesGroup, setKeyPairPurposes } from '../key-pair-purposes';

const MAX_FILE_SIZE = 1024 * 1024; // 1 MB

/** A content of the import: the certificate, its private key, or its certificate chain */
type ContentField = 'certificate' | 'privateKey' | 'certificateChain';
/** Where a content comes from: a file chosen or dropped, or its PEM text pasted */
export type ContentSource = 'file' | 'text';

/** The name of the file sent for a pasted content: the backend reads it as any uploaded file */
const PASTED_FILE_NAMES: Record<ContentField, string> = {
  certificate: 'certificate.pem',
  privateKey: 'private-key.pem',
  certificateChain: 'certificate-chain.pem'
};

@Component({
  selector: 'oib-import-certificate-modal',
  templateUrl: './import-certificate-modal.component.html',
  styleUrl: './import-certificate-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    TranslateDirective,
    TranslatePipe,
    OI_FORM_VALIDATION_DIRECTIVES,
    SaveButtonComponent,
    NgbCollapse,
    NgTemplateOutlet,
    KeyPairPurposesComponent
  ]
})
export class ImportCertificateModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly certificateService = inject(CertificateService);
  private readonly unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly state = new ObservableState();
  readonly error = signal<string | null>(null);
  readonly fileError = signal<string | null>(null);

  readonly initializeFile = new File([''], 'Choose a file');
  readonly certificateFile = signal<File>(this.initializeFile);
  readonly privateKeyFile = signal<File>(this.initializeFile);
  readonly certificateChainFile = signal<File>(this.initializeFile);

  /** A certificate OIBus presents, with its private key, or a certificate it trusts (certification authority, server) */
  readonly kind = signal<CertificateKind>('key-pair');
  readonly form = this.fb.group({
    // what a certificate OIBus presents is for
    purposes: keyPairPurposesGroup(this.fb),
    name: ['', Validators.required],
    description: '',
    privateKeyPassphrase: '',
    certificateSource: this.fb.control<ContentSource>('file'),
    certificateText: ['', Validators.maxLength(MAX_FILE_SIZE)],
    privateKeySource: this.fb.control<ContentSource>('file'),
    privateKeyText: ['', Validators.maxLength(MAX_FILE_SIZE)],
    certificateChainSource: this.fb.control<ContentSource>('file'),
    certificateChainText: ['', Validators.maxLength(MAX_FILE_SIZE)]
  });
  private readonly formValid = toSignal(this.form.statusChanges.pipe(map(status => status === 'VALID')), {
    initialValue: this.form.valid
  });
  private readonly formValue = toSignal(this.form.valueChanges.pipe(map(() => this.form.getRawValue())), {
    initialValue: this.form.getRawValue()
  });

  readonly canSave = computed(
    () => this.formValid() && this.content('certificate') !== null && (this.kind() === 'trusted' || this.content('privateKey') !== null)
  );

  /**
   * @param purpose what the certificate imported is for: trusted, or presented with its private key
   * @param purposeLocked whether the purpose of a certificate presented cannot be unchecked: the one of the field the
   * certificate is imported for
   */
  prepare(purpose: CertificatePurpose, purposeLocked = false) {
    if (purpose === 'trust') {
      this.kind.set('trusted');
      this.form.controls.purposes.disable();
    } else {
      this.kind.set('key-pair');
      setKeyPairPurposes(this.form.controls.purposes, [purpose], purposeLocked ? purpose : undefined);
    }
  }

  source(field: ContentField): ContentSource {
    return this.formValue()[`${field}Source`];
  }

  /** The content to send for a field: the file chosen, or a file of the PEM text pasted; null when none is given */
  private content(field: ContentField): File | null {
    if (this.source(field) === 'text') {
      const text = this.formValue()[`${field}Text`].trim();
      return text ? new File([`${text}\n`], PASTED_FILE_NAMES[field], { type: 'application/x-pem-file' }) : null;
    }
    const file = this[`${field}File`]();
    return file === this.initializeFile ? null : file;
  }

  /** The name of the file chosen for a field */
  fileName(field: ContentField): string {
    return this[`${field}File`]().name;
  }

  onFileSelected(field: ContentField, file: File) {
    if (file.size > MAX_FILE_SIZE) {
      this.fileError.set('file-too-large');
      return;
    }
    this.fileError.set(null);
    this[`${field}File`].set(file);
  }

  onDragOver(e: Event) {
    e.preventDefault();
  }

  onDrop(field: ContentField, e: DragEvent) {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      this.onFileSelected(field, file);
    }
  }

  onInputChange(field: ContentField, e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      this.onFileSelected(field, file);
    }
    input.value = '';
  }

  canDismiss(): Observable<boolean> | boolean {
    const hasFile =
      this.certificateFile() !== this.initializeFile ||
      this.privateKeyFile() !== this.initializeFile ||
      this.certificateChainFile() !== this.initializeFile;
    if (this.form.dirty || hasFile) {
      return this.unsavedChangesConfirmation.confirmUnsavedChanges();
    }
    return true;
  }

  cancel() {
    this.modal.dismiss();
  }

  save() {
    if (!this.canSave()) {
      return;
    }

    this.error.set(null);
    const formValue = this.form.getRawValue();
    const trusted = this.kind() === 'trusted';
    this.certificateService
      .importCertificate(
        {
          name: formValue.name,
          description: formValue.description,
          privateKeyPassphrase: !trusted && formValue.privateKeyPassphrase ? formValue.privateKeyPassphrase : null,
          purposes: trusted ? null : checkedPurposes(this.form.controls.purposes)
        },
        {
          certificate: this.content('certificate')!,
          privateKey: trusted ? null : this.content('privateKey'),
          certificateChain: trusted ? null : this.content('certificateChain')
        }
      )
      .pipe(this.state.pendingUntilFinalization())
      .subscribe({
        next: (certificate: CertificateDTO) => this.modal.close(certificate),
        error: (message: string) => this.error.set(message)
      });
  }
}

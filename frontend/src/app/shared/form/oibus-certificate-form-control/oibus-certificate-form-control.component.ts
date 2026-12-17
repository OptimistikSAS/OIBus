import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ControlContainer, FormGroupName, ReactiveFormsModule } from '@angular/forms';

import { TranslateDirective, TranslateService } from '@ngx-translate/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { OIBusCertificateAttribute } from '@oibus/shared/connector/form.model';

import { CertificateCreator } from '../../../certificates/certificate-creator.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../form-validation-directives';
import { SelectOrCreateComponent } from '../select-or-create/select-or-create.component';

@Component({
  selector: 'oi-oibus-certificate-form-control',
  templateUrl: './oibus-certificate-form-control.component.html',
  viewProviders: [
    {
      provide: ControlContainer,
      useExisting: FormGroupName
    }
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, OI_FORM_VALIDATION_DIRECTIVES, SelectOrCreateComponent]
})
export class OibusCertificateFormControlComponent implements OnInit {
  private readonly certificateCreatorService = inject(CertificateCreator);
  private readonly controlContainer = inject(ControlContainer);
  private readonly translateService = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  /** The id of the certificate the control holds */
  private readonly selectedId = signal<string | null>(null);
  /** Whether the control is enabled: a disabled control is not used, and the form does not warn about it */
  private readonly enabled = signal(false);

  readonly certificateAttribute = input.required<OIBusCertificateAttribute>();
  readonly certificates = input.required<Array<CertificateDTO>>();
  /**
   * The certificates of the store the attribute can select: of its purpose and format, not revoked, with a key type it
   * accepts. The certificate selected stays offered, marked, when it can no longer be selected (revoked...), so that the user
   * sees which one the connector uses until selecting another one.
   */
  readonly offeredCertificates = computed(() =>
    this.certificates().flatMap(certificate => {
      if (this.isSelectable(certificate)) {
        return [certificate];
      }
      if (certificate.id !== this.selectedId()) {
        return [];
      }
      const label = certificate.status === 'revoked' ? 'engine.certificate.revoked-option' : 'engine.certificate.unsuitable-option';
      return [{ ...certificate, name: this.translateService.instant(label, { name: certificate.name }) }];
    })
  );
  /**
   * Adds a certificate the attribute can select: of its purpose and format (an SSH host key, a certificate trusted, or a
   * key pair generated or imported), of a key type it accepts (OPC UA and the Azure authentication only accept RSA)
   */
  readonly certificateCreator = computed(() => {
    const { purpose, format, keyTypes } = this.certificateAttribute();
    return this.certificateCreatorService.creatorFor({ purpose, format, keyTypes }, certificate => this.isSelectable(certificate));
  });
  /**
   * Prefixed by the groups nesting the control under the settings, when there are: nested settings can have the key of
   * another certificate (the OPC UA certificate and the certificate authenticating the user are both `certificateId`)
   */
  readonly inputId = computed(() => [...(this.controlContainer.path ?? []).slice(1), this.certificateAttribute().key].join('-'));
  /** Whether to warn that no certificate is selected: the attribute warns about it, and the control is enabled */
  readonly warnedMissing = computed(() => !!this.certificateAttribute().warnedWhenEmpty && this.enabled() && !this.selectedId());

  ngOnInit(): void {
    const control = this.controlContainer.control?.get(this.certificateAttribute().key);
    if (!control) {
      return;
    }
    const update = () => {
      this.selectedId.set(control.value);
      this.enabled.set(control.enabled);
    };
    update();
    // the value, and whether the control is enabled, also change from outside (loading the settings, enabling conditions)
    control.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(update);
  }

  /** Whether the attribute can select the certificate: of its purpose and format, not revoked, of a key type it accepts */
  private isSelectable(certificate: CertificateDTO): boolean {
    const attribute = this.certificateAttribute();
    return (
      certificate.status === 'active' &&
      certificate.purposes.includes(attribute.purpose) &&
      certificate.format === (attribute.format ?? 'x509') &&
      this.hasAcceptedKeyType(certificate)
    );
  }

  /** Whether the attribute accepts the key type of the certificate: any when it names none */
  private hasAcceptedKeyType(certificate: CertificateDTO): boolean {
    const keyTypes: ReadonlyArray<string> | undefined = this.certificateAttribute().keyTypes;
    return !keyTypes || (certificate.keyType !== null && keyTypes.includes(certificate.keyType));
  }
}

import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { AbstractControl, FormControl, FormGroup, NonNullableFormBuilder, ReactiveFormsModule, ValidationErrors } from '@angular/forms';

import { TranslateDirective } from '@ngx-translate/core';

import { CertificatePurpose, KEY_PAIR_CERTIFICATE_PURPOSES } from '@oibus/shared/domain/certificate.model';

import { OI_FORM_VALIDATION_DIRECTIVES } from '../shared/form/form-validation-directives';

type KeyPairPurpose = (typeof KEY_PAIR_CERTIFICATE_PURPOSES)[number];

/** The purposes of a certificate presented by OIBus, with its private key, as checkboxes: at least one is checked */
export type KeyPairPurposesForm = FormGroup<Record<KeyPairPurpose, FormControl<boolean>>>;

function atLeastOnePurpose(group: AbstractControl): ValidationErrors | null {
  return Object.values((group as KeyPairPurposesForm).getRawValue()).some(checked => checked) ? null : { purposeRequired: true };
}

export function keyPairPurposesGroup(fb: NonNullableFormBuilder): KeyPairPurposesForm {
  return fb.group(
    { 'server-authentication': fb.control(false), 'client-authentication': fb.control(false) },
    { validators: atLeastOnePurpose }
  );
}

/**
 * Checks the given purposes
 * @param locked a purpose which cannot be unchecked: the one of the field the certificate is added for
 */
export function setKeyPairPurposes(group: KeyPairPurposesForm, purposes: ReadonlyArray<CertificatePurpose>, locked?: CertificatePurpose) {
  for (const purpose of KEY_PAIR_CERTIFICATE_PURPOSES) {
    const control = group.controls[purpose];
    control.setValue(purposes.includes(purpose));
    if (purpose === locked) {
      control.disable();
    } else {
      control.enable();
    }
  }
  group.updateValueAndValidity();
}

export function checkedPurposes(group: KeyPairPurposesForm): Array<CertificatePurpose> {
  const value = group.getRawValue();
  return KEY_PAIR_CERTIFICATE_PURPOSES.filter(purpose => value[purpose]);
}

/**
 * The purposes of a certificate presented by OIBus: as a server (HTTPS), as a client (OPC UA, TLS client, Azure...), or both
 */
@Component({
  selector: 'oib-key-pair-purposes',
  template: `
    <fieldset class="form-group" [formGroup]="group()">
      <legend class="form-label fs-6" translate="engine.certificate.purposes.title"></legend>
      @for (purpose of purposes; track purpose) {
        <div class="form-check form-check-inline">
          <input class="form-check-input" type="checkbox" [formControlName]="purpose" [id]="'purpose-' + purpose" />
          <label class="form-check-label" [for]="'purpose-' + purpose" [translate]="'engine.certificate.purposes.' + purpose"></label>
        </div>
      }
      <val-errors [control]="group()">
        <ng-template valError="purposeRequired"><span translate="engine.certificate.purposes.required"></span></ng-template>
      </val-errors>
    </fieldset>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, OI_FORM_VALIDATION_DIRECTIVES]
})
export class KeyPairPurposesComponent {
  readonly group = input.required<KeyPairPurposesForm>();
  readonly purposes = KEY_PAIR_CERTIFICATE_PURPOSES;
}

import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import {
  AbstractControl,
  ControlContainer,
  FormArray,
  FormControl,
  FormGroup,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators
} from '@angular/forms';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { AllowedAddress, getAllowedAddressFamily } from '@oibus/shared/domain/engine.model';

import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { trackControl } from '../../shared/form/tracked-control';

export type AllowedAddressForm = FormGroup<{ address: FormControl<string>; description: FormControl<string> }>;
export type AllowedAddressesForm = FormArray<AllowedAddressForm>;

/** An IP address or a CIDR range, as the backend accepts them */
function allowedAddressValidator(control: AbstractControl<string>): ValidationErrors | null {
  const address = control.value?.trim();
  return !address || getAllowedAddressFamily(address) ? null : { invalidAddress: true };
}

/** The same address can't be allowed twice */
function uniqueAddressesValidator(control: AbstractControl): ValidationErrors | null {
  const addresses = (control as AllowedAddressesForm).controls.map(group => group.controls.address.value.trim()).filter(Boolean);
  return new Set(addresses).size === addresses.length ? null : { mustBeUnique: true };
}

function allowedAddressForm(fb: NonNullableFormBuilder, allowedAddress: AllowedAddress): AllowedAddressForm {
  return fb.group({
    address: [allowedAddress.address, [Validators.required, allowedAddressValidator]],
    description: [allowedAddress.description]
  });
}

/** The form of a list of allowed addresses, for an `oib-allowed-addresses` component */
export function allowedAddressesForm(fb: NonNullableFormBuilder): AllowedAddressesForm {
  return fb.array<AllowedAddressForm>([], { validators: uniqueAddressesValidator });
}

/** Replaces the allowed addresses of the form (when a modal is initialized with the current settings) */
export function setAllowedAddresses(fb: NonNullableFormBuilder, form: AllowedAddressesForm, allowedAddresses: Array<AllowedAddress>) {
  form.clear({ emitEvent: false });
  for (const allowedAddress of allowedAddresses) {
    form.push(allowedAddressForm(fb, allowedAddress), { emitEvent: false });
  }
  form.updateValueAndValidity();
}

/**
 * The allowed addresses of the form, trimmed. A disabled list (of a disabled service) is kept but not validated: its
 * empty, invalid or repeated addresses are left out, as the backend would reject them.
 */
export function toAllowedAddresses(form: AllowedAddressesForm): Array<AllowedAddress> {
  const allowedAddresses: Array<AllowedAddress> = [];
  for (const { address, description } of form.getRawValue()) {
    const trimmed = address.trim();
    if (!getAllowedAddressFamily(trimmed) || allowedAddresses.some(allowed => allowed.address === trimmed)) {
      continue;
    }
    allowedAddresses.push({ address: trimmed, description: description.trim() });
  }
  return allowedAddresses;
}

/**
 * Edits a list of allowed addresses (IP addresses and CIDR ranges, with their description), in a table where addresses
 * are added and removed. The list is a form array of the form containing the component (built by `allowedAddressesForm`),
 * whose validation errors are displayed when that form is submitted.
 */
@Component({
  selector: 'oib-allowed-addresses',
  templateUrl: './allowed-addresses.component.html',
  styleUrl: './allowed-addresses.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, OI_FORM_VALIDATION_DIRECTIVES],
  // the controls of the template belong to the form containing the component
  viewProviders: [{ provide: ControlContainer, useFactory: () => inject(ControlContainer, { skipSelf: true }) }]
})
export class AllowedAddressesComponent {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly controlContainer = inject(ControlContainer, { skipSelf: true });

  /** The name of the form array in the form containing the component */
  readonly arrayName = input.required<string>();
  /** Prefix of the ids of the inputs, unique in the page */
  readonly idPrefix = input.required<string>();

  private readonly form = computed(() => this.controlContainer.control!.get(this.arrayName()) as AllowedAddressesForm);
  /** The form is filled by the modal initializing it, outside of this component */
  private readonly trackedForm = trackControl(() => this.form());
  readonly rows = computed(() => this.trackedForm()?.controls ?? []);

  add() {
    this.form().push(allowedAddressForm(this.fb, { address: '', description: '' }));
  }

  remove(index: number) {
    this.form().removeAt(index);
  }
}

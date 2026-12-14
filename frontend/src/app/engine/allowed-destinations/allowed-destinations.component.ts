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

import { AllowedDestination, isValidDestinationHost } from '@oibus/shared/domain/engine.model';

import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { trackControl } from '../../shared/form/tracked-control';

export type AllowedDestinationForm = FormGroup<{
  host: FormControl<string>;
  port: FormControl<number | null>;
  description: FormControl<string>;
}>;
export type AllowedDestinationsForm = FormArray<AllowedDestinationForm>;

/** A host name, a `*.domain` wildcard, an IP address, a CIDR range or `*`, as the backend accepts them */
function destinationHostValidator(control: AbstractControl<string>): ValidationErrors | null {
  const host = control.value?.trim();
  return !host || isValidDestinationHost(host) ? null : { invalidDestinationHost: true };
}

/** The key of a destination: its host (compared without case) and its port */
const toKey = (host: string, port: number | null): string => `${host.trim().toLowerCase()}:${port ?? '*'}`;

/** The same destination can't be allowed twice */
function uniqueDestinationsValidator(control: AbstractControl): ValidationErrors | null {
  const keys = (control as AllowedDestinationsForm).controls
    .filter(group => group.controls.host.value.trim())
    .map(group => toKey(group.controls.host.value, group.controls.port.value));
  return new Set(keys).size === keys.length ? null : { mustBeUnique: true };
}

function allowedDestinationForm(fb: NonNullableFormBuilder, destination: AllowedDestination): AllowedDestinationForm {
  return fb.group({
    host: [destination.host, [Validators.required, destinationHostValidator]],
    port: fb.control<number | null>(destination.port, [Validators.min(1), Validators.max(65535), Validators.pattern(/^\d+$/)]),
    description: [destination.description]
  });
}

/** A proxy server forwards requests to at least one destination: it refuses every request without */
function atLeastOneDestinationValidator(control: AbstractControl): ValidationErrors | null {
  return (control as AllowedDestinationsForm).length > 0 ? null : { noDestination: true };
}

/** The form of a list of allowed destinations, for an `oi-allowed-destinations` component */
export function allowedDestinationsForm(fb: NonNullableFormBuilder): AllowedDestinationsForm {
  return fb.array<AllowedDestinationForm>([], { validators: [atLeastOneDestinationValidator, uniqueDestinationsValidator] });
}

/** Replaces the allowed destinations of the form (when a modal is initialized with the current settings) */
export function setAllowedDestinations(fb: NonNullableFormBuilder, form: AllowedDestinationsForm, destinations: Array<AllowedDestination>) {
  form.clear({ emitEvent: false });
  for (const destination of destinations) {
    form.push(allowedDestinationForm(fb, destination), { emitEvent: false });
  }
  form.updateValueAndValidity();
}

/**
 * The allowed destinations of the form, trimmed. A disabled list (of a disabled proxy server) is kept but not validated:
 * its empty, invalid or repeated destinations are left out, as the backend would reject them.
 */
export function toAllowedDestinations(form: AllowedDestinationsForm): Array<AllowedDestination> {
  const destinations: Array<AllowedDestination> = [];
  for (const { host, port, description } of form.getRawValue()) {
    const trimmed = host.trim();
    const validPort = port === null || (Number.isInteger(port) && port >= 1 && port <= 65535);
    if (
      !isValidDestinationHost(trimmed) ||
      !validPort ||
      destinations.some(allowed => toKey(allowed.host, allowed.port) === toKey(trimmed, port))
    ) {
      continue;
    }
    destinations.push({ host: trimmed, port, description: description.trim() });
  }
  return destinations;
}

/**
 * Edits the destinations a proxy server forwards requests to (a host, its port, and a description), in a table where
 * destinations are added and removed. The list is a form array of the form containing the component (built by
 * `allowedDestinationsForm`), whose validation errors are displayed when that form is submitted.
 */
@Component({
  selector: 'oi-allowed-destinations',
  templateUrl: './allowed-destinations.component.html',
  styleUrl: './allowed-destinations.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, OI_FORM_VALIDATION_DIRECTIVES],
  // the controls of the template belong to the form containing the component
  viewProviders: [{ provide: ControlContainer, useFactory: () => inject(ControlContainer, { skipSelf: true }) }]
})
export class AllowedDestinationsComponent {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly controlContainer = inject(ControlContainer, { skipSelf: true });

  /** The name of the form array in the form containing the component */
  readonly arrayName = input.required<string>();
  /** Prefix of the ids of the inputs, unique in the page */
  readonly idPrefix = input.required<string>();

  private readonly form = computed(() => this.controlContainer.control!.get(this.arrayName()) as AllowedDestinationsForm);
  /** The form is filled by the modal initializing it, outside of this component */
  private readonly trackedForm = trackControl(() => this.form());
  readonly rows = computed(() => this.trackedForm()?.controls ?? []);

  add() {
    this.form().push(allowedDestinationForm(this.fb, { host: '', port: null, description: '' }));
  }

  remove(index: number) {
    this.form().removeAt(index);
  }
}

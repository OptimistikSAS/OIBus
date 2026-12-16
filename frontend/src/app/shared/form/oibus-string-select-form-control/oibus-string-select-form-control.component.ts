import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ControlContainer, FormGroupName, ReactiveFormsModule } from '@angular/forms';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { OIBusStringSelectAttribute } from '@oibus/shared/connector/form.model';

import { OI_FORM_VALIDATION_DIRECTIVES } from '../form-validation-directives';

/**
 * A select of predefined values, warning under it when the value selected is one the attribute warns about (a security risk,
 * a deprecated option), while the control is enabled: a disabled control is not used.
 */
@Component({
  selector: 'oi-oibus-string-select-form-control',
  templateUrl: './oibus-string-select-form-control.component.html',
  viewProviders: [
    {
      provide: ControlContainer,
      useExisting: FormGroupName
    }
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslatePipe, TranslateDirective, OI_FORM_VALIDATION_DIRECTIVES]
})
export class OIBusStringSelectFormControlComponent implements OnInit {
  private readonly controlContainer = inject(ControlContainer);
  private readonly destroyRef = inject(DestroyRef);

  readonly stringSelectAttribute = input.required<OIBusStringSelectAttribute>();
  /** The value selected the attribute warns about, null when none is */
  readonly warnedValue = signal<string | null>(null);

  ngOnInit() {
    const warnedValues = this.stringSelectAttribute().warnedValues ?? [];
    const control = this.controlContainer.control?.get(this.stringSelectAttribute().key);
    if (!control || warnedValues.length === 0) {
      return;
    }
    const update = () => this.warnedValue.set(control.enabled && warnedValues.includes(control.value) ? control.value : null);
    update();
    // the value, and whether the control is enabled, also change from outside (loading the settings, enabling conditions)
    control.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(update);
  }
}

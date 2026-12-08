import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { ControlContainer, FormGroupName, ReactiveFormsModule } from '@angular/forms';

import { TranslateDirective } from '@ngx-translate/core';

import { OIBusCodeAttribute } from '@oibus/shared/connector/form.model';

import { OI_FORM_VALIDATION_DIRECTIVES } from '../form-validation-directives';
import { OiCodeBlockComponent } from '../oi-code-block/oi-code-block.component';

@Component({
  selector: 'oi-oibus-code-form-control',
  templateUrl: './oibus-code-form-control.component.html',
  viewProviders: [
    {
      provide: ControlContainer,
      useExisting: FormGroupName
    }
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, OI_FORM_VALIDATION_DIRECTIVES, OiCodeBlockComponent]
})
export class OIBusCodeFormControlComponent {
  readonly codeAttribute = input.required<OIBusCodeAttribute>();
}

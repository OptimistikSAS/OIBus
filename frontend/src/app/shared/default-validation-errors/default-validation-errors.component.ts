import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { DisplayMode, ValdemortConfig, ValdemortModule } from 'ngx-valdemort';

@Component({
  selector: 'oi-default-validation-errors',
  templateUrl: './default-validation-errors.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, ValdemortModule, DecimalPipe, TranslatePipe]
})
export class DefaultValidationErrorsComponent {
  constructor() {
    const valdemortConfig = inject(ValdemortConfig);
    valdemortConfig.errorsClasses = 'invalid-feedback';
    valdemortConfig.displayMode = DisplayMode.ONE;
  }
}

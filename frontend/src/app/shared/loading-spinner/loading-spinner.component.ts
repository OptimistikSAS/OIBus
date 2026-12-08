import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'oi-loading-spinner',
  templateUrl: './loading-spinner.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LoadingSpinnerComponent {}

import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'oi-help',
  templateUrl: './oi-help.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgbTooltip, TranslatePipe]
})
export class OiHelpComponent {
  readonly url = input.required<string>();
}

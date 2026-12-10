import { ChangeDetectionStrategy, Component, output } from '@angular/core';

import { TranslateDirective } from '@ngx-translate/core';

/**
 * The entry of a south connector page to its data source: exploring it, then adding what it holds as items or, with discovery,
 * keeping them in sync with it. The page shows this button only for a connector that explores its data source.
 */
@Component({
  selector: 'oi-explore-button',
  templateUrl: './explore-button.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective]
})
export class ExploreButtonComponent {
  readonly explore = output();
}

import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { TranslateDirective } from '@ngx-translate/core';

/**
 * The lines of a region which is loading, shaped as the content to come so that the page does not jump once it is there.
 * A spinner is only for what loads inside a control (e.g. a button).
 */
@Component({
  selector: 'oi-skeleton',
  templateUrl: './skeleton.component.html',
  styleUrl: './skeleton.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective],
  host: { role: 'status' }
})
export class SkeletonComponent {
  /** How many lines to draw, about as many as the content has */
  readonly rows = input(5);

  readonly lines = computed(() => Array.from({ length: this.rows() }, (_, index) => index));
}

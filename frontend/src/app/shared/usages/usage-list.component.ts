import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { Usage, USAGE_CATEGORIES } from './usage';

/** What uses an element, by category (souths, norths, history queries, engine), each linking to its page, once loaded */
@Component({
  selector: 'oib-usage-list',
  templateUrl: './usage-list.component.html',
  styles: `
    .usage-details::before {
      content: '(';
    }
    .usage-details::after {
      content: ')';
    }
    .usage-detail:not(:last-child)::after {
      content: ', ';
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, RouterLink]
})
export class UsageListComponent {
  /** The usages, null while they are loaded */
  readonly usages = input.required<ReadonlyArray<Usage> | null>();
  /** True when the usages could not be loaded */
  readonly unavailable = input(false);
  /** Emitted when a link is followed, e.g. to close the modal showing the list */
  readonly navigate = output();

  readonly categories = computed(() =>
    USAGE_CATEGORIES.map(category => ({ category, usages: (this.usages() ?? []).filter(usage => usage.category === category) })).filter(
      entry => entry.usages.length > 0
    )
  );
}

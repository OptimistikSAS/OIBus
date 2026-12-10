import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { TranslateDirective, TranslateService } from '@ngx-translate/core';

import { OIBusSettingsSummaryComponent } from '../../shared/form/oibus-settings-summary/oibus-settings-summary.component';
import { CachingFormValue, summarizeCaching } from '../north-summary';

/**
 * The cache settings of a North connector or a history query, on their detail pages: when and how fast the cache is sent
 * (its trigger conditions and throttling), the errors and the archive showing on demand.
 */
@Component({
  selector: 'oi-caching-summary',
  template: `
    <oi-oibus-settings-summary [settings]="summary()" />
    <button
      type="button"
      class="btn btn-link btn-sm px-0 toggle-caching"
      [attr.aria-expanded]="expanded()"
      (click)="expanded.set(!expanded())"
      [translate]="expanded() ? 'north.caching.show-less' : 'north.caching.show-more'"
    ></button>
  `,
  imports: [OIBusSettingsSummaryComponent, TranslateDirective],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class CachingSummaryComponent {
  private readonly translateService = inject(TranslateService);

  readonly caching = input.required<CachingFormValue>();
  /** Whether all the cache settings show */
  readonly expanded = signal(false);

  readonly summary = computed(() =>
    summarizeCaching(this.caching(), this.translateService, () => false, this.expanded() ? 'all' : 'sending')
  );
}

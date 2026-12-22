import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { InterpolationParameters, TranslateDirective } from '@ngx-translate/core';

/**
 * Why a region has nothing to show:
 * - `empty`: nothing exists yet, the action creates the first one
 * - `no-results`: the search or the filters hide everything, the action resets them (it never creates)
 * - `no-data`: nothing was recorded, e.g. over the time range displayed
 * - `error`: the content could not be read
 */
export type EmptyStateKind = 'empty' | 'no-results' | 'no-data' | 'error';

const ICONS: Record<EmptyStateKind, string> = {
  empty: 'fa-inbox',
  'no-results': 'fa-magnifying-glass',
  'no-data': 'fa-chart-line',
  error: 'fa-triangle-exclamation'
};

/**
 * What a region shows when it has no content: what is missing, how to get it, and at most one action, projected:
 *
 * ```
 * <oi-empty-state kind="no-results" heading="north.none-match">
 *   <button type="button" class="btn btn-cancel btn-sm" (click)="resetFilters()" translate="common.reset-filters"></button>
 * </oi-empty-state>
 * ```
 */
@Component({
  selector: 'oi-empty-state',
  templateUrl: './empty-state.component.html',
  styleUrl: './empty-state.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective],
  host: { '[class.compact]': 'compact()', '[class.error]': "kind() === 'error'" }
})
export class EmptyStateComponent {
  readonly kind = input<EmptyStateKind>('empty');
  /** The translation key of what is missing */
  readonly heading = input.required<string>();
  /** The translation key of what would appear here, and how */
  readonly description = input<string>();
  readonly descriptionParams = input<InterpolationParameters>({});
  /** In a modal or a part of a panel, where there is little room */
  readonly compact = input(false);

  readonly icon = computed(() => ICONS[this.kind()]);
}

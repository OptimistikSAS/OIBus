import { ChangeDetectionStrategy, Component, inject, linkedSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';

import { SectionAnchorDirective } from '../section-anchor/section-anchor.directive';
import { SectionLinkComponent } from '../section-anchor/section-link.component';

export type ActivityTab = 'metrics' | 'metrics-history' | 'logs';

/**
 * The activity of a connector or a history query on its page: its metrics, their history and its logs, one tab at a time.
 * The tab shown is the fragment of the URL, so that a link (or a reload) shows it. The page gives the content of the tab
 * shown (`tab()`), to load only that one:
 *
 * ```html
 * <oi-activity-section #activity>
 *   @switch (activity.tab()) { ... }
 * </oi-activity-section>
 * ```
 */
@Component({
  selector: 'oi-activity-section',
  templateUrl: './activity-section.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'd-block' },
  imports: [RouterLink, TranslateDirective, SectionAnchorDirective, SectionLinkComponent]
})
export class ActivitySectionComponent {
  private readonly route = inject(ActivatedRoute);

  readonly tabs: ReadonlyArray<{ fragment: ActivityTab; label: string }> = [
    { fragment: 'metrics', label: 'common.activity.metrics' },
    { fragment: 'metrics-history', label: 'common.activity.history' },
    { fragment: 'logs', label: 'common.activity.logs' }
  ];
  private readonly fragment = toSignal(this.route.fragment, { initialValue: null });
  /** The tab shown: the one of the fragment, else the last one shown (the fragment may name another section) */
  readonly tab = linkedSignal<string | null, ActivityTab>({
    source: this.fragment,
    computation: (fragment, previous) => this.tabs.find(tab => tab.fragment === fragment)?.fragment ?? previous?.value ?? 'metrics'
  });
}

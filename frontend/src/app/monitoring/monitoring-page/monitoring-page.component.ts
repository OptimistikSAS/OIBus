import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';

/** The tabs of the Monitoring page, each a child route */
const MONITORING_TABS = ['metrics', 'logs', 'audit'] as const;

/**
 * The Monitoring page: what OIBus keeps of its activity (the metrics history, the logs and the audit trail), one tab each.
 */
@Component({
  selector: 'oib-monitoring-page',
  templateUrl: './monitoring-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, RouterLink, RouterLinkActive, RouterOutlet]
})
export class MonitoringPageComponent {
  readonly tabs = MONITORING_TABS;
}

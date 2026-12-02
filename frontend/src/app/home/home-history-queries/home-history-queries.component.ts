import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { HistoryQueryService } from '../../services/history-query.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { OIBusNorthTypeEnumPipe } from '../../shared/oibus-north-type-enum.pipe';
import { OIBusSouthTypeEnumPipe } from '../../shared/oibus-south-type-enum.pipe';
import { pollMetrics } from '../../shared/polling';

/** The history queries running, refreshed as the metrics of the home page, with a link to the page of the history queries */
@Component({
  selector: 'oib-home-history-queries',
  imports: [TranslateDirective, TranslatePipe, RouterLink, DatetimePipe, OIBusSouthTypeEnumPipe, OIBusNorthTypeEnumPipe],
  templateUrl: './home-history-queries.component.html',
  styleUrl: './home-history-queries.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HomeHistoryQueriesComponent {
  private readonly historyQueryService = inject(HistoryQueryService);
  /** null until loaded */
  private readonly historyQueries = toSignal(
    pollMetrics(() => this.historyQueryService.list()),
    { initialValue: null }
  );
  readonly running = computed(() => this.historyQueries()?.filter(historyQuery => historyQuery.status === 'RUNNING') ?? null);
}

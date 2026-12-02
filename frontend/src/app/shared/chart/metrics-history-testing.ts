import { Provider } from '@angular/core';

import { of } from 'rxjs';

import testData from '../../../test/test-data';
import { createMock } from '../../../test/vitest-create-mock';
import { AuditService } from '../../services/audit.service';
import { MetricsHistoryService } from '../../services/metrics-history.service';

/**
 * Mocked metrics history and audit services, returning the metrics history of the test data and no configuration change:
 * for the pages showing the metrics history of a connector, when it is not under test
 */
export function provideMetricsHistoryTesting(): Array<Provider> {
  return [
    {
      provide: MetricsHistoryService,
      useFactory: () =>
        createMock(MetricsHistoryService, {
          getEngineMetrics: () => of(testData.metricsHistory.engine),
          getLogCounts: () => of(testData.metricsHistory.logCounts),
          getSouthMetrics: () => of(testData.metricsHistory.south),
          getNorthMetrics: () => of(testData.metricsHistory.north),
          getHistoryQueryMetrics: () => of(testData.metricsHistory.historyQueries)
        })
    },
    { provide: AuditService, useFactory: () => createMock(AuditService, { getHistory: () => of([]) }) }
  ];
}

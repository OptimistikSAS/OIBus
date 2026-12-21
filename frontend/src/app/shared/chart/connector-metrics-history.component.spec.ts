import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Settings } from 'luxon';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { AuditLogDTO } from '@oibus/shared/internal/audit.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { AuditService } from '../../services/audit.service';
import { MetricsHistoryService } from '../../services/metrics-history.service';
import { provideCurrentUser } from '../current-user-testing';
import { provideNgbConfigTesting } from '../form/oi-ngb-testing';
import { ConnectorMetricsHistoryComponent, MetricsHistoryOwner } from './connector-metrics-history.component';

const NOW = '2026-01-01T00:20:00.000Z';
const realNow = Settings.now;
const LAST_DAY = { start: '2025-12-31T00:20:00.000Z', end: NOW };

const auditEntry = (createdAt: string): AuditLogDTO => ({
  id: createdAt,
  entityType: 'south_connector',
  entityId: 'southId1',
  action: 'UPDATE',
  previousState: null,
  newState: null,
  entity: { exists: true, name: 'South 1', parentId: null },
  user: { id: 'userId1', friendlyName: 'Admin' },
  apiTokenName: null,
  createdAt
});

@Component({
  template: `<oi-connector-metrics-history [owner]="owner()" ownerId="southId1" />`,
  imports: [ConnectorMetricsHistoryComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestComponent {
  readonly owner = signal<MetricsHistoryOwner>('south');
}

class ConnectorMetricsHistoryComponentTester {
  readonly fixture = TestBed.createComponent(TestComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly chartTitles = this.root.getByRole('heading');
  readonly markers = this.root.getByCss('.oi-chart-marker');
  readonly preset = this.root.getByLabelText('Time range');
  readonly empty = this.root.getByText('No data over this time range');

  titles() {
    return this.chartTitles.elements().map(element => element.textContent);
  }
}

describe('ConnectorMetricsHistoryComponent', () => {
  let metricsHistoryService: MockObject<MetricsHistoryService>;
  let auditService: MockObject<AuditService>;

  beforeEach(() => {
    const millis = Date.parse(NOW);
    Settings.now = () => millis;
    metricsHistoryService = createMock(MetricsHistoryService);
    metricsHistoryService.getSouthMetrics.mockReturnValue(
      of({
        ...testData.metricsHistory.south,
        periods: testData.metricsHistory.south.periods.filter(period => period.southId === 'southId1')
      })
    );
    metricsHistoryService.getNorthMetrics.mockReturnValue(of(testData.metricsHistory.north));
    metricsHistoryService.getHistoryQueryMetrics.mockReturnValue(of(testData.metricsHistory.historyQueries));
    metricsHistoryService.getLogCounts.mockReturnValue(of(testData.metricsHistory.logCounts));
    auditService = createMock(AuditService);
    auditService.getHistory.mockReturnValue(of([auditEntry('2026-01-01T00:05:00.000Z'), auditEntry('2025-01-01T00:00:00.000Z')]));
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideNgbConfigTesting(),
        provideCurrentUser(),
        { provide: MetricsHistoryService, useValue: metricsHistoryService },
        { provide: AuditService, useValue: auditService }
      ]
    });
  });

  afterEach(() => {
    Settings.now = realNow;
  });

  test('should show the history of a South connector over the last day, with its configuration changes', async () => {
    const tester = new ConnectorMetricsHistoryComponentTester();

    await expect.element(tester.chartTitles).toHaveLength(3);
    expect(tester.titles()).toEqual(['Values retrieved (per minute)', 'Runs', 'Warnings and errors']);
    expect(metricsHistoryService.getSouthMetrics).toHaveBeenCalledWith(LAST_DAY, ['southId1']);
    expect(metricsHistoryService.getLogCounts).toHaveBeenCalledWith(LAST_DAY, ['southId1']);
    expect(auditService.getHistory).toHaveBeenCalledWith('south_connector', 'southId1');
    // only the change of the time range, on each chart
    await expect.element(tester.markers).toHaveLength(3);
    await expect
      .element(tester.markers.first())
      .toHaveAttribute('title', expect.stringContaining('Update South connector: South 1 (by Admin,'));
  });

  test('should show the files retrieved by a South connector retrieving files', async () => {
    metricsHistoryService.getSouthMetrics.mockReturnValue(of(testData.metricsHistory.south));
    const tester = new ConnectorMetricsHistoryComponentTester();

    await expect.element(tester.chartTitles).toHaveLength(4);
    expect(tester.titles()).toContain('Files retrieved (per minute)');
  });

  test('should show the history of a North connector and of a history query', async () => {
    const tester = new ConnectorMetricsHistoryComponentTester();
    tester.fixture.componentInstance.owner.set('north');

    await expect.element(tester.chartTitles).toHaveLength(6);
    expect(tester.titles()).toEqual([
      'Contents sent (per minute)',
      'Cache size',
      'Contents waiting to be sent',
      'Contents waiting for their transformation',
      'Delivery delay',
      'Warnings and errors'
    ]);
    expect(auditService.getHistory).toHaveBeenLastCalledWith('north_connector', 'southId1');

    tester.fixture.componentInstance.owner.set('history-query');
    await expect.element(tester.root.getByRole('heading', { name: 'Progress' })).toBeVisible();
    expect(tester.titles()).toEqual([
      'Progress',
      'Values retrieved (per minute)',
      'Contents sent (per minute)',
      'Cache size',
      'Warnings and errors'
    ]);
    expect(metricsHistoryService.getHistoryQueryMetrics).toHaveBeenCalledWith(LAST_DAY, ['southId1']);
  });

  test('should read another time range, and show the charts without the configuration changes when they cannot be read', async () => {
    auditService.getHistory.mockReturnValue(throwError(() => new Error('forbidden')));
    const tester = new ConnectorMetricsHistoryComponentTester();
    await expect.element(tester.chartTitles).toHaveLength(3);
    await expect.element(tester.markers).toHaveLength(0);

    await tester.preset.selectOptions('Last hour');

    await expect
      .poll(() => metricsHistoryService.getSouthMetrics)
      .toHaveBeenLastCalledWith({ start: '2025-12-31T23:20:00.000Z', end: NOW }, ['southId1']);
  });

  test('should tell when the history cannot be read', async () => {
    metricsHistoryService.getSouthMetrics.mockReturnValue(throwError(() => new Error('failed')));
    const tester = new ConnectorMetricsHistoryComponentTester();

    await expect.element(tester.empty).toBeVisible();
  });
});

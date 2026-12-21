import { inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';

import { Settings } from 'luxon';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { HistoryQueryMetricsPeriodDTO, MetricsHistoryDTO, SouthMetricsPeriodDTO } from '@oibus/shared/api/metrics-history.model';
import { AuditLogDTO } from '@oibus/shared/internal/audit.model';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import testData from '../../test/test-data';
import { createMock, MockObject, stubRoute } from '../../test/vitest-create-mock';
import { AuditService } from '../services/audit.service';
import { HistoryQueryService } from '../services/history-query.service';
import { MetricsHistoryService } from '../services/metrics-history.service';
import { NorthConnectorService } from '../services/north-connector.service';
import { SouthConnectorService } from '../services/south-connector.service';
import { provideCurrentUser } from '../shared/current-user-testing';
import { provideNgbConfigTesting } from '../shared/form/oi-ngb-testing';
import { toPage } from '../shared/utils/page.utils';
import { MonitoringComponent } from './monitoring.component';

const NOW = '2026-01-01T00:20:00.000Z';
const realNow = Settings.now;
const LAST_DAY = { start: '2025-12-31T00:20:00.000Z', end: NOW };

const auditEntry: AuditLogDTO = {
  id: 'audit1',
  entityType: 'north_connector',
  entityId: 'northId1',
  action: 'CREATE',
  previousState: null,
  newState: null,
  entity: { exists: true, name: 'North 1', parentId: null },
  user: { id: 'oianalytics', friendlyName: '' },
  apiTokenName: null,
  createdAt: '2026-01-01T00:12:00.000Z'
};

class MonitoringComponentTester {
  readonly fixture = TestBed.createComponent(MonitoringComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly sections = this.root.getByRole('heading', { level: 5 });
  readonly preset = this.root.getByLabelText('Time range');
  readonly refresh = this.root.getByRole('button', { name: 'Refresh' });
  readonly truncatedMarkers = this.root.getByCss('#truncated-markers');
  readonly noData = this.root.getByCss('#no-data');

  section(key: string) {
    return this.root.getByCss(`#${key}-section`);
  }

  legend(key: string, chart: string) {
    return this.section(key).getByCss('.oi-chart').filter({ hasText: chart }).getByCss('.u-legend .u-series .u-label');
  }

  legendLabels(key: string, chart: string) {
    return this.legend(key, chart)
      .elements()
      .map(element => element.textContent);
  }
}

describe('MonitoringComponent', () => {
  let metricsHistoryService: MockObject<MetricsHistoryService>;
  let auditService: MockObject<AuditService>;
  let southConnectorService: MockObject<SouthConnectorService>;

  beforeEach(() => {
    const millis = Date.parse(NOW);
    Settings.now = () => millis;
    metricsHistoryService = createMock(MetricsHistoryService);
    metricsHistoryService.getEngineMetrics.mockReturnValue(of(testData.metricsHistory.engine));
    metricsHistoryService.getLogCounts.mockReturnValue(of(testData.metricsHistory.logCounts));
    metricsHistoryService.getSouthMetrics.mockReturnValue(of(testData.metricsHistory.south));
    metricsHistoryService.getNorthMetrics.mockReturnValue(of(testData.metricsHistory.north));
    metricsHistoryService.getHistoryQueryMetrics.mockReturnValue(of(testData.metricsHistory.historyQueries));
    auditService = createMock(AuditService);
    auditService.search.mockReturnValue(of(toPage([auditEntry])));
    southConnectorService = createMock(SouthConnectorService);
    // the second South was deleted
    southConnectorService.list.mockReturnValue(of([testData.south.listLight[0]]));
    const northConnectorService = createMock(NorthConnectorService);
    northConnectorService.list.mockReturnValue(of(testData.north.listLight));
    const historyQueryService = createMock(HistoryQueryService);
    historyQueryService.list.mockReturnValue(throwError(() => new Error('failed')));
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideNgbConfigTesting(),
        provideCurrentUser(),
        provideRouter([]),
        { provide: ActivatedRoute, useFactory: () => stubRoute({ router: inject(Router) }) },
        { provide: MetricsHistoryService, useValue: metricsHistoryService },
        { provide: AuditService, useValue: auditService },
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: HistoryQueryService, useValue: historyQueryService }
      ]
    });
  });

  afterEach(() => {
    Settings.now = realNow;
  });

  test('should show the metrics history of the last day by section', async () => {
    const tester = new MonitoringComponentTester();

    await expect.element(tester.sections).toHaveLength(5);
    expect(tester.sections.elements().map(element => element.textContent)).toEqual([
      'Engine',
      'Warnings and errors',
      'South',
      'North',
      'History queries'
    ]);
    expect(metricsHistoryService.getEngineMetrics).toHaveBeenCalledWith(LAST_DAY);
    expect(metricsHistoryService.getSouthMetrics).toHaveBeenCalledWith(LAST_DAY);
    expect(auditService.search).toHaveBeenCalledWith({ ...LAST_DAY, page: 0 });
    await expect.element(tester.section('engine').getByRole('heading', { level: 6 })).toHaveLength(6);
    await expect.element(tester.legend('engine', 'Database sizes')).toHaveLength(5);
    expect(tester.legendLabels('engine', 'CPU')).toEqual(['Time', 'OIBus (share of a core)', 'Machine']);
  });

  test('should show a series per connector, history query and log scope', async () => {
    const tester = new MonitoringComponentTester();

    // a deleted connector is named after its id, an internal scope after its type
    await expect.element(tester.legend('south', 'Values retrieved')).toHaveLength(3);
    expect(tester.legendLabels('south', 'Values retrieved')).toEqual(['Time', 'South 1', 'southId2']);
    expect(tester.legendLabels('south', 'Files retrieved')).toEqual(['Time', 'South 1', 'southId2']);
    expect(tester.legendLabels('logs', 'Errors')).toEqual(['Time', 'Internal', 'South 1']);
    expect(tester.legendLabels('north', 'Cache size')).toEqual(['Time', 'North 1']);
    expect(tester.legendLabels('north', 'Contents waiting for their transformation')).toEqual(['Time', 'North 1']);
    expect(tester.legendLabels('history-queries', 'Progress')).toEqual(['Time', 'historyId1']);
    await expect
      .element(tester.root.getByCss('.oi-chart-marker').first())
      .toHaveAttribute('title', expect.stringContaining('Create North connector: North 1 (by OIAnalytics,'));
  });

  test('should not show the files retrieved when no South retrieves files', async () => {
    const valuesOnly: MetricsHistoryDTO<SouthMetricsPeriodDTO> = {
      ...testData.metricsHistory.south,
      periods: testData.metricsHistory.south.periods.map(period => ({ ...period, filesRetrieved: 0 }))
    };
    metricsHistoryService.getSouthMetrics.mockReturnValue(of(valuesOnly));
    const tester = new MonitoringComponentTester();

    await expect.element(tester.section('south').getByRole('heading', { level: 6 })).toHaveLength(1);
  });

  test('should tell when a chart shows only the largest history queries', async () => {
    const manyHistoryQueries: MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO> = {
      ...testData.metricsHistory.historyQueries,
      periods: Array.from({ length: 10 }, (_, index) => ({
        ...testData.metricsHistory.historyQueries.periods[0],
        historyQueryId: `historyId${index}`,
        progress: index / 10
      }))
    };
    metricsHistoryService.getHistoryQueryMetrics.mockReturnValue(of(manyHistoryQueries));
    const tester = new MonitoringComponentTester();

    await expect.element(tester.section('history-queries').getByRole('heading', { name: 'Progress (top 8 of 10)' })).toBeVisible();
    // the values retrieved add up: the others are a series
    expect(tester.legendLabels('history-queries', 'Values retrieved')).toContain('Others');
  });

  test('should keep the range chosen in the URL, and read the same range again on refresh', async () => {
    const tester = new MonitoringComponentTester();
    await expect.element(tester.sections).toHaveLength(5);

    await tester.preset.selectOptions('Last hour');

    await expect.poll(() => TestBed.inject(Router).url).toBe('/?range=last-hour');
    await expect
      .poll(() => metricsHistoryService.getEngineMetrics)
      .toHaveBeenLastCalledWith({ start: '2025-12-31T23:20:00.000Z', end: NOW });
    const calls = metricsHistoryService.getEngineMetrics.mock.calls.length;

    await tester.refresh.click();

    await expect.poll(() => metricsHistoryService.getEngineMetrics.mock.calls.length).toBe(calls + 1);
  });

  test('should read the custom range of the URL, and tell when the changes marked are only the latest', async () => {
    await TestBed.inject(Router).navigateByUrl('/?range=custom&start=2025-12-01T00:00:00.000Z&end=2025-12-02T00:00:00.000Z');
    auditService.search.mockReturnValue(of({ ...toPage([auditEntry]), totalPages: 2 }));
    const tester = new MonitoringComponentTester();

    await expect
      .element(tester.truncatedMarkers)
      .toHaveTextContent('Only the 1 latest configuration changes of the time range are marked on the charts.');
    expect(metricsHistoryService.getNorthMetrics).toHaveBeenCalledWith({
      start: '2025-12-01T00:00:00.000Z',
      end: '2025-12-02T00:00:00.000Z'
    });
  });

  test('should tell when the history cannot be read', async () => {
    metricsHistoryService.getEngineMetrics.mockReturnValue(throwError(() => new Error('failed')));
    const tester = new MonitoringComponentTester();

    await expect.element(tester.noData).toHaveTextContent('No data over this time range');
    expect(tester.sections.elements()).toHaveLength(0);
  });
});

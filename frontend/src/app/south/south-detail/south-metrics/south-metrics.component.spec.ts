import { TestBed } from '@angular/core/testing';

import { of, Subject } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import { SouthConnectorMetrics } from '@oibus/shared/domain/engine.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { provideCurrentUser } from '../../../shared/current-user-testing';
import { NotificationService } from '../../../shared/notification.service';
import { SouthMetricsComponent } from './south-metrics.component';

class SouthMetricsComponentTester {
  readonly fixture = TestBed.createComponent(SouthMetricsComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly since = this.root.getByCss('#metrics-since');
  readonly entries = this.root.getByCss('.oi-summary-entry');
  readonly resetButton = this.root.getByRole('button', { name: 'Reset metrics' });

  constructor(options: { manifest?: SouthConnectorManifest | null; metrics?: SouthConnectorMetrics } = {}) {
    this.fixture.componentRef.setInput('southConnector', testData.south.listLight[0]);
    this.fixture.componentRef.setInput('connectorMetrics', options.metrics ?? testData.south.metrics);
    if (options.manifest !== undefined) {
      this.fixture.componentRef.setInput('manifest', options.manifest);
    }
  }
}

describe('SouthMetricsComponent', () => {
  let southConnectorService: MockObject<SouthConnectorService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    southConnectorService = createMock(SouthConnectorService);
    notificationService = createMock(NotificationService);

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
  });

  test('should display the metrics with the given manifest', async () => {
    const tester = new SouthMetricsComponentTester({ manifest: testData.south.manifest });

    await expect.element(tester.since).toMatchTextContent(/^since /);
    // no last connection, value, file nor run in the fixture
    await expect.element(tester.entries).toHaveLength(2);
    await expect.element(tester.entries.nth(0)).toHaveTextContent('Number of values retrieved11');
    await expect.element(tester.entries.nth(1)).toHaveTextContent('Number of files retrieved11');
    expect(southConnectorService.getSouthManifest).not.toHaveBeenCalled();
  });

  test('should display the optional metrics', async () => {
    const tester = new SouthMetricsComponentTester({
      manifest: testData.south.manifest,
      metrics: {
        ...testData.south.metrics,
        numberOfValuesRetrieved: 0,
        numberOfFilesRetrieved: 0,
        lastConnection: '2020-03-15T10:00:00.000Z',
        lastValueRetrieved: { pointId: 'point1', timestamp: '2020-03-15T10:30:00.000Z', value: '12' },
        lastFileRetrieved: 'file.csv',
        lastRunStart: '2020-03-15T11:00:00.000Z',
        lastRunDuration: 2000
      }
    });

    await expect.element(tester.entries).toHaveLength(5);
    await expect.element(tester.entries.nth(0)).toMatchTextContent('Last connection');
    await expect.element(tester.entries.nth(1)).toMatchTextContent('Last run');
    await expect.element(tester.entries.nth(2)).toHaveTextContent('Last run duration2 s');
    await expect.element(tester.entries.nth(3)).toHaveTextContent('Last file retrievedfile.csv');
    await expect.element(tester.entries.nth(4)).toMatchTextContent(/^Last value retrieved.*"pointId": "point1"/);
    await expect.element(tester.entries.nth(4).getByCss('pre')).toMatchTextContent('"value": "12"');
  });

  test('should fetch the manifest of the connector type when none is given', async () => {
    const manifest$ = new Subject<SouthConnectorManifest>();
    southConnectorService.getSouthManifest.mockReturnValue(manifest$);
    const tester = new SouthMetricsComponentTester();

    await vi.waitFor(() => expect(southConnectorService.getSouthManifest).toHaveBeenCalledWith('folder-scanner'));
    await expect.element(tester.since).not.toBeInTheDocument();

    manifest$.next(testData.south.manifest);

    await expect.element(tester.since).toMatchTextContent(/^since /);
  });

  test('should reset the metrics', async () => {
    southConnectorService.resetMetrics.mockReturnValue(of(undefined));
    const tester = new SouthMetricsComponentTester({ manifest: testData.south.manifest });

    await tester.resetButton.click();

    expect(southConnectorService.resetMetrics).toHaveBeenCalledWith('southId1');
    expect(notificationService.success).toHaveBeenCalledWith('south.monitoring.metrics-reset');
  });
});

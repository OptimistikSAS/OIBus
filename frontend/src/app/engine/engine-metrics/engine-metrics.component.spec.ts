import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { EngineMetrics } from '@oibus/shared/domain/engine.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { EngineService } from '../../services/engine.service';
import { NotificationService } from '../../shared/notification.service';
import { EngineMetricsComponent } from './engine-metrics.component';

const MB = 1024 * 1024;
const metrics: EngineMetrics = {
  ...testData.engine.metrics,
  processCpuUsageInstant: 0.015,
  processCpuUsageAverage: 0.02,
  processUptime: 3_600_000,
  freeMemory: 100 * MB,
  totalMemory: 1000 * MB,
  minRss: 50 * MB,
  currentRss: 60 * MB,
  maxRss: 70 * MB
};

class EngineMetricsComponentTester {
  readonly fixture = TestBed.createComponent(EngineMetricsComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly rows = this.root.getByCss('.oib-summary-entry');
  readonly keyMetrics = this.root.getByCss('.key-metrics > div');
  readonly advancedToggle = this.root.getByRole('switch', { name: 'Advanced metrics' });
  readonly resetButton = this.root.getByRole('button', { name: 'Reset metrics' });

  constructor() {
    this.fixture.componentRef.setInput('metrics', metrics);
  }
}

describe('EngineMetricsComponent', () => {
  let engineService: MockObject<EngineService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    engineService = createMock(EngineService);
    notificationService = createMock(NotificationService);

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        { provide: EngineService, useValue: engineService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
  });

  test('should display the key metrics', async () => {
    const tester = new EngineMetricsComponentTester();

    await expect.element(tester.root).toMatchTextContent('Metrics');
    await expect.element(tester.advancedToggle).not.toBeChecked();
    await expect.element(tester.keyMetrics).toHaveLength(4);
    await expect.element(tester.keyMetrics.nth(0)).toMatchTextContent('CPU1.5%');
    await expect.element(tester.keyMetrics.nth(1)).toMatchTextContent('RAM60.0 MB');
    await expect.element(tester.keyMetrics.nth(2)).toMatchTextContent('Free memory10%');
    await expect.element(tester.keyMetrics.nth(3)).toMatchTextContent('Uptime1 h');
    await expect.element(tester.rows).toHaveLength(0);
    await expect.element(tester.resetButton).not.toBeInTheDocument();
  });

  test('should display the advanced metrics', async () => {
    const tester = new EngineMetricsComponentTester();

    await tester.advancedToggle.click();

    await expect.element(tester.keyMetrics).toHaveLength(0);
    await expect.element(tester.root).toMatchTextContent('since 1 Jan 2020');
    await expect.element(tester.rows).toHaveLength(9);
    await expect.element(tester.rows.nth(0)).toMatchTextContent('CPU usage (last second)1.50%');
    await expect.element(tester.rows.nth(1)).toMatchTextContent('CPU usage (average)2.00%');
    await expect.element(tester.rows.nth(2)).toMatchTextContent('Uptime1 hour');
    await expect.element(tester.rows.nth(3)).toMatchTextContent('Free memory10%');
    await expect.element(tester.rows.nth(4)).toMatchTextContent('RAM usage (min / current / max)50.0 / 60.0 / 70.0 MB');

    await tester.advancedToggle.click();
    await expect.element(tester.keyMetrics).toHaveLength(4);
  });

  test('should reset metrics', async () => {
    engineService.resetEngineMetrics.mockReturnValue(of(undefined));
    const tester = new EngineMetricsComponentTester();
    await tester.advancedToggle.click();

    await tester.resetButton.click();

    expect(engineService.resetEngineMetrics).toHaveBeenCalled();
    expect(notificationService.success).toHaveBeenCalledWith('engine.monitoring.metrics-reset');
  });
});

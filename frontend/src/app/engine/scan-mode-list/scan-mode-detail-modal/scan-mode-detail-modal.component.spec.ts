import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { EmptyRouteComponent } from '../../../../test/empty-route.component';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { ScanModeService } from '../../../services/scan-mode.service';
import { provideCurrentUser } from '../../../shared/current-user-testing';
import { LoadedUsages, Usage } from '../../../shared/usages/usage';
import { DisplayedExecution } from '../scan-mode-executions';
import { ScanModeDetailModalComponent } from './scan-mode-detail-modal.component';

const scanMode = testData.scanMode.list[0];

/** Usages already loaded */
function loaded(usages: Array<Usage>) {
  return signal<LoadedUsages>({ usages, unavailable: false });
}

class ScanModeDetailModalComponentTester {
  readonly fixture = TestBed.createComponent(ScanModeDetailModalComponent);
  readonly componentInstance = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 4 });
  readonly schedule = this.root.getByCss('#schedule');
  readonly cronMeaning = this.root.getByCss('#cron-meaning');
  readonly activationWindow = this.root.getByCss('#activation-window');
  readonly nextExecutions = this.root.getByCss('#next-executions li');
  readonly usages = this.root.getByCss('#usages li');
  readonly auditInfo = this.root.getByCss('#audit-info');
}

describe('ScanModeDetailModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let scanModeService: MockObject<ScanModeService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    scanModeService = createMock(ScanModeService);
    scanModeService.verifyCron.mockReturnValue(
      of({ isValid: true, errorMessage: '', nextExecutions: [], humanReadableForm: 'Every second' })
    );
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideRouter([{ path: '**', component: EmptyRouteComponent }]),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: ScanModeService, useValue: scanModeService }
      ]
    });
  });

  test('should show the schedule of a scan mode and what it means, its next executions and what uses it', async () => {
    const tester = new ScanModeDetailModalComponentTester();
    tester.componentInstance.prepare(
      { ...scanMode, createdBy: { ...scanMode.createdBy, friendlyName: 'Admin' } },
      loaded([
        {
          category: 'south',
          name: 'OPC UA',
          link: ['/south', 'southId'],
          details: [{ key: 'engine.scan-mode.usage.items', params: { count: 3 } }]
        }
      ]),
      signal([{ instant: '2099-01-01T00:00:00.000Z', today: false }])
    );

    await expect.element(tester.title).toHaveTextContent('scanMode1');
    await expect.element(tester.root.getByText('my first scanMode')).toBeVisible();
    await expect.element(tester.schedule).toHaveTextContent('* * * * * *');
    await expect.element(tester.cronMeaning).toHaveTextContent('Every second');
    expect(scanModeService.verifyCron).toHaveBeenCalledWith('* * * * * *');
    await expect.element(tester.activationWindow).toHaveTextContent('Always active');
    await expect.element(tester.nextExecutions).toHaveLength(1);
    await expect.element(tester.nextExecutions.first()).toHaveTextContent('1 Jan 2099, 01:00:00');
    await expect.element(tester.usages.first()).toMatchTextContent('OPC UA');
    await expect.element(tester.usages.first()).toMatchTextContent('Items: 3');
    await expect.element(tester.auditInfo).toBeVisible();
  });

  test('should show the activation window of an interval scan mode, and warn when it never fires again', async () => {
    const tester = new ScanModeDetailModalComponentTester();
    tester.componentInstance.prepare(
      {
        ...scanMode,
        type: 'interval',
        cron: '',
        interval: { value: 30, unit: 's' },
        activationWindow: { dateRange: { end: '2020-01-01T00:00:00.000Z' }, recurring: null },
        activationWindowExpired: true
      },
      loaded([]),
      signal([])
    );

    await expect.element(tester.schedule).toHaveTextContent('every 30 s');
    await expect.element(tester.cronMeaning).not.toBeInTheDocument();
    expect(scanModeService.verifyCron).not.toHaveBeenCalled();
    await expect.element(tester.activationWindow).toMatchTextContent('Active until 1 Jan 2020, 01:00, all day');
    await expect.element(tester.activationWindow).toMatchTextContent('This activation window can never fire again');
    await expect.element(tester.root.getByText('No upcoming execution')).toBeVisible();
    await expect.element(tester.root.getByText('Unused')).toBeVisible();
  });

  test('should be dismissed when closed or when a link is followed, and closed to edit the scan mode', async () => {
    const tester = new ScanModeDetailModalComponentTester();
    tester.componentInstance.prepare(
      scanMode,
      loaded([{ category: 'north', name: 'OIAnalytics', link: ['/north', 'northId'], details: [] }]),
      signal([])
    );

    await tester.root.getByRole('link', { name: 'OIAnalytics' }).click();
    await tester.root.getByRole('button', { name: 'Close' }).last().click();
    expect(activeModal.dismiss).toHaveBeenCalledTimes(2);

    await tester.root.getByRole('button', { name: 'Edit' }).click();
    expect(activeModal.close).toHaveBeenCalledOnce();
  });

  test('should follow the usages and the next executions while they are loaded, or when they cannot be', async () => {
    const tester = new ScanModeDetailModalComponentTester();
    const usages = signal<LoadedUsages>({ usages: null, unavailable: false });
    const nextExecutions = signal<Array<DisplayedExecution> | null>(null);
    tester.componentInstance.prepare(scanMode, usages, nextExecutions);

    await expect.element(tester.root.getByRole('status', { name: 'Loading what uses it' })).toBeVisible();
    await expect.element(tester.root.getByRole('status', { name: 'Next executions' })).toBeVisible();

    usages.set({ usages: [{ category: 'north', name: 'OIAnalytics', link: ['/north', 'northId'], details: [] }], unavailable: false });
    nextExecutions.set([{ instant: '2099-01-01T00:00:00.000Z', today: false }]);
    await expect.element(tester.usages).toHaveLength(1);
    await expect.element(tester.nextExecutions).toHaveLength(1);

    usages.set({ usages: null, unavailable: true });
    await expect.element(tester.root.getByText('Unavailable')).toBeVisible();
  });

  test('should show the milliseconds of the next executions of a scan mode ticking faster than every second', async () => {
    const tester = new ScanModeDetailModalComponentTester();
    tester.componentInstance.prepare(
      { ...scanMode, type: 'interval', cron: '', interval: { value: 250, unit: 'ms' } },
      loaded([]),
      signal([
        { instant: '2099-01-01T00:00:00.250Z', today: false },
        { instant: '2099-01-01T00:00:00.500Z', today: false }
      ])
    );

    await expect.element(tester.nextExecutions.first()).toHaveTextContent('1 Jan 2099, 01:00:00.250');
    await expect.element(tester.nextExecutions.last()).toHaveTextContent('1 Jan 2099, 01:00:00.500');
  });
});

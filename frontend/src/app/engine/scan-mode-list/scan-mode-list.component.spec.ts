import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { BehaviorSubject, EMPTY, of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { ScanModeUsage } from '@oibus/shared/domain/scan-mode.model';
import { ScanModeNextExecutionsDTO } from '@oibus/shared/internal/scan-mode.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { clickRowAction, openRowAction } from '../../../test/row-menu';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { ScanModeService } from '../../services/scan-mode.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { fakeModal, MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { UsagesModalComponent } from '../../shared/usages/usages-modal.component';
import { EditScanModeModalComponent } from './edit-scan-mode-modal/edit-scan-mode-modal.component';
import { ScanModeDetailModalComponent } from './scan-mode-detail-modal/scan-mode-detail-modal.component';
import { ScanModeListComponent } from './scan-mode-list.component';

class ScanModeListComponentTester {
  readonly fixture = TestBed.createComponent(ScanModeListComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 1 });
  readonly rows = this.root.getByCss('tbody tr');
  readonly names = this.root.getByCss('tbody tr .scan-mode-name');
  readonly addButton = this.root.getByRole('button', { name: 'Add a new scan mode' });
  readonly search = this.root.getByLabelText('Search by name, description or cron');
  readonly sortByName = this.root.getByRole('button', { name: 'Name' });
  readonly sortByUpdatedAt = this.root.getByRole('button', { name: 'Updated on' });
  readonly noScanMode = this.root.getByCss('#no-scan-mode');
  readonly noMatch = this.root.getByCss('#no-matching-scan-mode');
  readonly filterCount = this.root.getByCss('.filter-count');
  readonly resetFilters = this.root.getByRole('button', { name: 'Reset filters' });
  readonly pagination = this.root.getByCss('oi-pagination');

  row(scanMode: Pick<ScanModeDTO, 'id'>) {
    return this.root.getByTestId(`scan-mode-${scanMode.id}`);
  }

  rowButton(scanMode: Pick<ScanModeDTO, 'id'>, name: string) {
    return this.row(scanMode).getByRole('button', { name });
  }

  chip(name: string) {
    return this.root.getByRole('button', { name, exact: true });
  }

  /** The names of the scan modes displayed, once they are (they change a task after the URL) */
  async expectNames(expected: Array<string>) {
    await expect.poll(() => this.names.elements().map(element => element.textContent!.trim())).toEqual(expected);
  }
}

function buildScanMode(index: number, name: string, overrides: Partial<ScanModeDTO> = {}): ScanModeDTO {
  return { ...testData.scanMode.list[0], id: `scanMode${index}`, name, ...overrides };
}

const [scanMode1, scanMode2] = testData.scanMode.list;
const testUsages: Array<ScanModeUsage> = [
  { scanModeId: scanMode2.id, type: 'south', id: 'southId', name: 'OPC UA south', purpose: 'items', count: 12 },
  { scanModeId: scanMode2.id, type: 'south', id: 'southId', name: 'OPC UA south', purpose: 'groups', count: 1 },
  { scanModeId: scanMode2.id, type: 'north', id: 'northId', name: 'OIAnalytics', purpose: 'cache', count: 1 }
];
const nextExecutions: Array<ScanModeNextExecutionsDTO> = [
  { scanModeId: scanMode1.id, nextExecutions: ['2099-01-01T00:00:00.000Z', '2099-01-01T00:00:01.000Z', '2099-01-01T00:00:02.000Z'] },
  { scanModeId: scanMode2.id, nextExecutions: [] }
];

describe('ScanModeListComponent', () => {
  let scanModeService: MockObject<ScanModeService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;
  let modalService: MockModalService<
    EditScanModeModalComponent | ScanModeDetailModalComponent | AuditHistoryModalComponent | UsagesModalComponent
  >;
  let scanModes: BehaviorSubject<Array<ScanModeDTO>>;

  async function createTester(url = '/'): Promise<ScanModeListComponentTester> {
    await TestBed.inject(Router).navigateByUrl(url);
    return new ScanModeListComponentTester();
  }

  function queryParams() {
    const router = TestBed.inject(Router);
    return router.parseUrl(router.url).queryParams;
  }

  beforeEach(() => {
    scanModeService = createMock(ScanModeService, { created: signal([]) });
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    // like the real service, the list is emitted again after each modification
    scanModes = new BehaviorSubject(testData.scanMode.list);
    scanModeService.list.mockReturnValue(scanModes);
    scanModeService.listUsages.mockReturnValue(of(testUsages));
    scanModeService.listNextExecutions.mockReturnValue(of(nextExecutions));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        provideCurrentUser(),
        provideRouter([]),
        { provide: ScanModeService, useValue: scanModeService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  describe('with scan modes', () => {
    let tester: ScanModeListComponentTester;

    beforeEach(async () => {
      tester = await createTester();
      await expect.element(tester.rows).toHaveLength(2);
    });

    test('should display the scan modes sorted by name, excluding subscription', async () => {
      await expect.element(tester.title).toHaveTextContent('Scan modes(2)');
      await tester.expectNames(['scanMode1', 'scanMode2']);
      await expect.element(tester.row(scanMode1)).toMatchTextContent('my first scanMode');
      await expect.element(tester.row(scanMode1)).toMatchTextContent('* * * * * *');
      await expect.element(tester.root.getByRole('img', { name: 'This activation window can never fire again' })).not.toBeInTheDocument();
    });

    test('should display the next executions of each scan mode', async () => {
      const executions = tester.row(scanMode1).getByRole('list', { name: 'Next executions' }).getByRole('listitem');
      await expect.element(executions).toHaveLength(3);
      await expect.element(executions.first()).toHaveTextContent('1 Jan 2099, 01:00:00');
      await expect.element(tester.row(scanMode2)).toMatchTextContent('No upcoming execution');
      expect(scanModeService.listNextExecutions).toHaveBeenCalledWith(10);
    });

    test('should display what uses each scan mode, and show it', async () => {
      const usagesModal = createMock(UsagesModalComponent);
      modalService.mockClosedModal(usagesModal);

      await expect.element(tester.row(scanMode1)).toMatchTextContent('Unused');
      await expect.element(tester.row(scanMode2)).toMatchTextContent('South1North1');
      await tester.rowButton(scanMode2, 'Show what uses scanMode2').click();

      expect(usagesModal.prepare).toHaveBeenCalledWith('scanMode2', [
        {
          category: 'south',
          name: 'OPC UA south',
          link: ['/south', 'southId'],
          details: [
            { key: 'engine.scan-mode.usage.items', params: { count: 12 } },
            { key: 'engine.scan-mode.usage.groups', params: { count: 1 } }
          ]
        },
        {
          category: 'north',
          name: 'OIAnalytics',
          link: ['/north', 'northId'],
          details: [{ key: 'engine.scan-mode.usage.cache', params: { count: 1 } }]
        }
      ]);
    });

    test('should display the scan modes emitted again by the service', async () => {
      scanModes.next([scanMode2]);

      await expect.element(tester.rows).toHaveLength(1);
      await expect.element(tester.row(scanMode2)).toBeInTheDocument();
      // the usages and the next executions are reloaded with them
      expect(scanModeService.listUsages).toHaveBeenCalledTimes(2);
      expect(scanModeService.listNextExecutions).toHaveBeenCalledTimes(2);
    });

    test('should delete an unused scan mode', async () => {
      confirmationService.confirm.mockReturnValue(of(undefined));
      scanModeService.delete.mockReturnValue(of(undefined));

      await clickRowAction(tester.row(scanMode1), 'Delete…');

      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'engine.scan-mode.confirm-deletion',
        danger: true,
        interpolateParams: { name: 'scanMode1' }
      });
      expect(scanModeService.delete).toHaveBeenCalledWith('scanModeId1');
      expect(notificationService.success).toHaveBeenCalledWith('engine.scan-mode.deleted', { name: 'scanMode1' });
    });

    test('should not delete a scan mode in use', async () => {
      await expect.element(await openRowAction(tester.row(scanMode2), 'Delete…')).toHaveAttribute('aria-disabled', 'true');
    });

    test('should not delete a scan mode if not confirmed', async () => {
      confirmationService.confirm.mockReturnValue(EMPTY);

      await clickRowAction(tester.row(scanMode1), 'Delete…');

      expect(scanModeService.delete).not.toHaveBeenCalled();
    });

    test('should edit a scan mode', async () => {
      const fakeEditComponent = createMock(EditScanModeModalComponent);
      modalService.mockClosedModal(fakeEditComponent, { ...scanMode1, name: 'updated-scan-mode' });

      await tester
        .row(scanMode1)
        .getByRole('button', { name: /^Edit / })
        .click();

      expect(fakeEditComponent.prepareForEdition).toHaveBeenCalledWith(scanMode1);
      expect(notificationService.success).toHaveBeenCalledWith('engine.scan-mode.updated', { name: 'updated-scan-mode' });
    });

    test('should show the detail of a scan mode, kept in the URL while shown', async () => {
      const detail = createMock(ScanModeDetailModalComponent);
      const closed = new Subject<void>();
      modalService.mockOpenModal(detail, closed);

      await tester.rowButton(scanMode2, 'Show the details of scanMode2').click();

      const [shown, usages, nextExecutions] = detail.prepare.mock.calls[0];
      expect(shown).toEqual(scanMode2);
      expect(usages()).toEqual({
        usages: [expect.objectContaining({ name: 'OPC UA south' }), expect.objectContaining({ name: 'OIAnalytics' })],
        unavailable: false
      });
      expect(nextExecutions()).toEqual([]);
      await vi.waitFor(() => expect(queryParams()).toEqual({ scanMode: 'scanModeId2' }));

      closed.complete();

      await vi.waitFor(() => expect(queryParams()).toEqual({}));
    });

    test('should edit a scan mode from its detail', async () => {
      const edit = createMock(EditScanModeModalComponent);
      vi.spyOn(modalService, 'open')
        .mockReturnValueOnce(fakeModal(createMock(ScanModeDetailModalComponent), Promise.resolve()))
        .mockReturnValueOnce(fakeModal(edit));

      await tester.rowButton(scanMode1, 'Show the details of scanMode1').click();

      await vi.waitFor(() => expect(edit.prepareForEdition).toHaveBeenCalledWith(scanMode1));
    });

    test('should create a scan mode', async () => {
      const fakeEditComponent = createMock(EditScanModeModalComponent);
      modalService.mockClosedModal(fakeEditComponent, { ...scanMode1, name: 'new-scan-mode' });

      await tester.addButton.click();

      expect(fakeEditComponent.prepareForCreation).toHaveBeenCalled();
      expect(notificationService.success).toHaveBeenCalledWith('engine.scan-mode.created', { name: 'new-scan-mode' });
    });

    test('should not notify when the modal is dismissed', async () => {
      modalService.mockDismissedModal(createMock(EditScanModeModalComponent));

      await tester.addButton.click();

      expect(notificationService.success).not.toHaveBeenCalled();
    });

    test('should open the audit history modal with the scan mode entity type and id', async () => {
      const fakeAuditComponent = createMock(AuditHistoryModalComponent);
      modalService.mockClosedModal(fakeAuditComponent);

      await clickRowAction(tester.row(scanMode1), 'Audit trail');

      expect(fakeAuditComponent.prepare).toHaveBeenCalledWith('scan_mode', 'scanModeId1');
    });
  });

  test('should show the detail of the scan mode of the URL', async () => {
    const detail = createMock(ScanModeDetailModalComponent);
    modalService.mockOpenModal(detail, new Subject<void>());

    const usages = new Subject<Array<ScanModeUsage>>();
    scanModeService.listUsages.mockReturnValue(usages);
    const executions = new Subject<Array<ScanModeNextExecutionsDTO>>();
    scanModeService.listNextExecutions.mockReturnValue(executions);

    await createTester('/?scanMode=scanModeId2');

    // opened before the usages and the next executions are loaded, it follows them
    await vi.waitFor(() => expect(detail.prepare).toHaveBeenCalled());
    const [shown, shownUsages, shownExecutions] = detail.prepare.mock.calls[0];
    expect(shown).toEqual(scanMode2);
    expect(shownUsages()).toEqual({ usages: null, unavailable: false });
    expect(shownExecutions()).toBeNull();

    usages.next(testUsages);
    executions.next(nextExecutions);
    await vi.waitFor(() => expect(shownUsages().usages).toHaveLength(2));
    expect(shownExecutions()).toEqual([]);
  });

  test('should tell when what uses the scan modes cannot be loaded', async () => {
    scanModeService.listUsages.mockReturnValue(throwError(() => new Error('failed')));
    const tester = await createTester();

    await expect.element(tester.row(scanMode2)).toMatchTextContent('Unavailable');
    await expect.element(await openRowAction(tester.row(scanMode2), 'Delete…')).not.toHaveAttribute('aria-disabled');
  });

  test('should warn about an activation window that can never fire again, and summarize the windows', async () => {
    scanModes.next([
      buildScanMode(1, 'expired', {
        activationWindowExpired: true,
        activationWindow: { dateRange: { start: null, end: '2020-01-01T00:00:00.000Z' }, recurring: null }
      }),
      buildScanMode(2, 'not expired')
    ]);
    const tester = await createTester();

    await expect
      .element(tester.row({ id: 'scanMode1' }).getByRole('img', { name: 'This activation window can never fire again' }))
      .toBeInTheDocument();
    await expect.element(tester.row({ id: 'scanMode1' })).toMatchTextContent('Active until 1 Jan 2020, 01:00, all day');
    await expect.element(tester.row({ id: 'scanMode2' }).getByRole('img')).not.toBeInTheDocument();
  });

  test('should show the last executions fetched of a scan mode ticking faster than every second, and hide the past ones of the others', async () => {
    scanModes.next([
      buildScanMode(1, 'fast', { type: 'interval', cron: '', interval: { value: 100, unit: 'ms' } }),
      buildScanMode(2, 'slow')
    ]);
    scanModeService.listNextExecutions.mockReturnValue(
      of([
        { scanModeId: 'scanMode1', nextExecutions: ['2020-01-01T00:00:00.100Z', '2020-01-01T00:00:00.200Z', '2020-01-01T00:00:00.300Z'] },
        { scanModeId: 'scanMode2', nextExecutions: ['2020-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z'] }
      ])
    );
    const tester = await createTester();

    const fast = tester.row({ id: 'scanMode1' }).getByRole('listitem');
    await expect.element(fast).toHaveLength(3);
    await expect.element(fast.first()).toHaveTextContent('1 Jan 2020, 01:00:00.100');
    await expect.element(tester.row({ id: 'scanMode2' }).getByRole('listitem')).toHaveLength(1);
  });

  test('should search and filter the scan modes, kept in the URL', async () => {
    scanModes.next([
      buildScanMode(1, 'cron one', { cron: '0 0 * * * *' }),
      buildScanMode(2, 'interval one', { type: 'interval', cron: '', interval: { value: 30, unit: 's' } }),
      buildScanMode(3, 'windowed', {
        activationWindow: { dateRange: null, recurring: { timezone: 'Europe/Paris', daysOfWeek: [1], timeOfDay: null } }
      })
    ]);
    scanModeService.listUsages.mockReturnValue(
      of([{ scanModeId: 'scanMode1', type: 'north', id: 'northId', name: 'North', purpose: 'cache', count: 1 } satisfies ScanModeUsage])
    );
    const tester = await createTester();
    await expect.element(tester.rows).toHaveLength(3);

    await tester.chip('Interval').click();
    await vi.waitFor(() => expect(queryParams()).toEqual({ type: 'interval' }));
    await tester.expectNames(['interval one']);
    await expect.element(tester.filterCount).toHaveTextContent('1 of 3');

    await tester.resetFilters.click();
    await tester.chip('Restricted').click();
    await vi.waitFor(() => expect(queryParams()).toEqual({ window: 'restricted' }));
    await tester.expectNames(['windowed']);

    await tester.resetFilters.click();
    await tester.chip('Used').click();
    await vi.waitFor(() => expect(queryParams()).toEqual({ usage: 'used' }));
    await tester.expectNames(['cron one']);

    await tester.resetFilters.click();
    await tester.search.fill('0 0 *');
    await vi.waitFor(() => expect(queryParams()).toEqual({ search: '0 0 *' }));
    await tester.expectNames(['cron one']);

    await tester.search.fill('nothing');
    await expect.element(tester.noMatch).toBeVisible();
  });

  test('should show the filters and the search of the URL', async () => {
    const tester = await createTester('/?search=scanMode2&usage=used');

    await tester.expectNames(['scanMode2']);
    await expect.element(tester.search).toHaveValue('scanMode2');
    await expect.element(tester.chip('Used')).toHaveAttribute('aria-pressed', 'true');
  });

  test('should sort the scan modes by name and by update date, kept in the URL', async () => {
    scanModes.next([
      buildScanMode(1, 'b', { updatedAt: '2024-01-01' }),
      buildScanMode(2, 'c', { updatedAt: '2024-01-03' }),
      buildScanMode(3, 'a', { updatedAt: '2024-01-02' })
    ]);
    const tester = await createTester();
    await tester.expectNames(['a', 'b', 'c']);
    await expect.element(tester.sortByName.getByCss('.fa-sort-up')).toBeInTheDocument();

    await tester.sortByName.click();
    await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'name:desc' }));
    await tester.expectNames(['c', 'b', 'a']);
    await expect.element(tester.sortByName.getByCss('.fa-sort-down')).toBeInTheDocument();

    await tester.sortByUpdatedAt.click();
    await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'updatedAt:asc' }));
    await tester.expectNames(['b', 'a', 'c']);
    await expect.element(tester.sortByUpdatedAt.getByCss('.fa-sort-up')).toBeInTheDocument();
  });

  test('should paginate the scan modes', async () => {
    scanModes.next(Array.from({ length: 25 }, (_, index) => buildScanMode(index + 1, `Scan mode ${String(index + 1).padStart(2, '0')}`)));
    const tester = await createTester();
    await expect.element(tester.rows).toHaveLength(20);

    await tester.pagination.getByRole('link', { name: '2' }).click();

    await expect.element(tester.rows).toHaveLength(5);
    await expect.element(tester.names.first()).toHaveTextContent('Scan mode 21');
    await vi.waitFor(() => expect(queryParams()).toEqual({ page: '1' }));
  });

  test('should display an empty list', async () => {
    scanModes.next([]);
    const tester = await createTester();

    await expect.element(tester.noScanMode).toBeInTheDocument();
  });
});

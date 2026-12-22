import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { of, Subject } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { HistoryQueryLightDTO } from '@oibus/shared/api/history-query.model';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import { clickRowAction, openRowAction } from '../../test/row-menu';
import testData from '../../test/test-data';
import { createMock, MockObject } from '../../test/vitest-create-mock';
import { HistoryQueryService } from '../services/history-query.service';
import { AuditHistoryModalComponent } from '../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../shared/confirmation.service';
import { provideCurrentUser } from '../shared/current-user-testing';
import { MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { NotificationService } from '../shared/notification.service';
import { HistoryQueryEditorService } from './history-query-editor.service';
import { HistoryQueryListComponent } from './history-query-list.component';

class HistoryQueryListComponentTester {
  readonly fixture = TestBed.createComponent(HistoryQueryListComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly rows = this.root.getByCss('tbody tr');
  readonly createButton = this.root.getByRole('button', { name: 'Create a new history query' });
  readonly nameFilter = this.root.getByLabelText('Name');
  readonly clearButton = this.root.getByRole('button', { name: 'Clear' });
  readonly none = this.root.getByText('No history query yet');
  readonly pagination = this.root.getByCss('oi-pagination');

  cell(row: number, column: number) {
    return this.rows.nth(row).getByRole('cell').nth(column);
  }

  /** The names of the displayed history queries, in order */
  async expectNames(...names: Array<string>) {
    await expect.element(this.rows).toHaveLength(names.length);
    for (const [index, name] of names.entries()) {
      await expect.element(this.cell(index, 1)).toHaveTextContent(name);
    }
  }
}

const [running, pending] = testData.historyQueries.listLight;
const queries: Array<HistoryQueryLightDTO> = [
  { ...running, updatedAt: '2020-03-02T00:00:00.000Z' },
  { ...pending, updatedAt: '2020-03-03T00:00:00.000Z' },
  {
    ...pending,
    id: 'historyId3',
    name: 'Another query',
    status: 'FINISHED',
    southType: 'opcua',
    northType: 'console',
    updatedAt: '2020-03-01T00:00:00.000Z'
  }
];

describe('HistoryQueryListComponent', () => {
  let historyQueryService: MockObject<HistoryQueryService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;
  let historyQueryEditor: MockObject<HistoryQueryEditorService>;

  beforeEach(() => {
    historyQueryService = createMock(HistoryQueryService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    historyQueryEditor = createMock(HistoryQueryEditorService);
    historyQueryEditor.open.mockReturnValue(of(testData.historyQueries.list[0]));

    historyQueryService.list.mockReturnValue(of(queries));
    historyQueryService.start.mockReturnValue(of(undefined));
    historyQueryService.pause.mockReturnValue(of(undefined));
    historyQueryService.delete.mockReturnValue(of(undefined));
    confirmationService.confirm.mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideRouter([]),
        provideModalTesting(),
        { provide: HistoryQueryService, useValue: historyQueryService },
        { provide: NotificationService, useValue: notificationService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: HistoryQueryEditorService, useValue: historyQueryEditor }
      ]
    });
  });

  test('should display the history queries, most recently updated first', async () => {
    const tester = new HistoryQueryListComponentTester();

    await tester.expectNames('My second History Query', 'my first History Query', 'Another query');
    await expect.element(tester.cell(1, 0).getByRole('img')).toHaveAccessibleName('Running');
    await expect.element(tester.cell(1, 3)).toHaveTextContent('Microsoft SQL Server™');
    await expect.element(tester.cell(1, 4)).toHaveTextContent('OIAnalytics®');
    await expect.element(tester.pagination.getByRole('link')).toHaveLength(0);
    // the name opens the page of the history query
    await expect.element(tester.cell(1, 1).getByRole('link', { name: 'my first History Query' })).toHaveAttribute('href', '/historyId1');
  });

  test('should display a message when there is no history query', async () => {
    historyQueryService.list.mockReturnValue(of([]));
    const tester = new HistoryQueryListComponentTester();

    await expect.element(tester.none).toBeInTheDocument();
    await expect.element(tester.rows).not.toBeInTheDocument();
  });

  test('should paginate the history queries', async () => {
    const manyQueries = Array.from({ length: 20 }, (_, index) => ({ ...running, id: `id${index}`, name: `query ${index}` }));
    historyQueryService.list.mockReturnValue(of(manyQueries));
    const tester = new HistoryQueryListComponentTester();

    await expect.element(tester.rows).toHaveLength(15);
    await tester.pagination.getByRole('link', { name: '2' }).click();

    await expect.element(tester.rows).toHaveLength(5);
  });

  test('should sort by a column, then reverse the sort', async () => {
    const tester = new HistoryQueryListComponentTester();
    const southTypeHeader = tester.root.getByRole('button', { name: 'South type' });

    await southTypeHeader.click();
    await tester.expectNames('my first History Query', 'My second History Query', 'Another query');

    await southTypeHeader.click();
    await tester.expectNames('Another query', 'my first History Query', 'My second History Query');

    await tester.root.getByRole('button', { name: 'Name', exact: true }).click();
    await tester.expectNames('Another query', 'my first History Query', 'My second History Query');
  });

  test('should filter the list by name', async () => {
    const tester = new HistoryQueryListComponentTester();

    await tester.nameFilter.fill('FIRST');

    await tester.expectNames('my first History Query');
  });

  test('should filter the list by toggling a status filter, and clear it', async () => {
    const tester = new HistoryQueryListComponentTester();
    const runningChip = tester.root.getByRole('button', { name: 'Running' });

    await runningChip.click();
    await tester.expectNames('my first History Query');
    await expect.element(runningChip).toHaveClass('active');

    await tester.root.getByRole('button', { name: 'Finished' }).click();
    await tester.expectNames('my first History Query', 'Another query');

    await tester.clearButton.click();
    await expect.element(tester.rows).toHaveLength(3);
    await expect.element(tester.clearButton).not.toBeInTheDocument();
  });

  test('should filter the list by south type', async () => {
    const tester = new HistoryQueryListComponentTester();

    await tester.root.getByRole('button', { name: 'OPC UA®' }).click();
    await tester.expectNames('Another query');

    await tester.clearButton.click();
    await tester.root.getByRole('button', { name: 'Microsoft SQL Server™' }).click();
    await expect.element(tester.rows).toHaveLength(2);
  });

  test('should filter the list by north type', async () => {
    const tester = new HistoryQueryListComponentTester();

    await tester.root.getByRole('button', { name: 'File writer' }).click();

    await tester.expectNames('My second History Query');
  });

  test('should display the item progress indicator when numberOfItems is set', async () => {
    historyQueryService.list.mockReturnValue(of([{ ...running, currentItemNumber: 3, numberOfItems: 10 }, pending]));
    const tester = new HistoryQueryListComponentTester();

    await expect.element(tester.cell(0, 0)).toHaveTextContent('(3 / 10)');
    await expect.element(tester.cell(1, 0)).toHaveTextContent('');
  });

  test('should start a pending history query', async () => {
    const tester = new HistoryQueryListComponentTester();

    await clickRowAction(tester.rows.nth(0), 'Start');

    expect(historyQueryService.start).toHaveBeenCalledWith(pending.id);
    expect(historyQueryService.list).toHaveBeenCalledTimes(2);
    expect(notificationService.success).toHaveBeenCalledWith('history-query.started', { name: pending.name });
  });

  test('should pause a running history query and restart a finished one', async () => {
    const tester = new HistoryQueryListComponentTester();

    await clickRowAction(tester.rows.nth(1), 'Pause');
    expect(historyQueryService.pause).toHaveBeenCalledWith(running.id);
    expect(notificationService.success).toHaveBeenCalledWith('history-query.paused', { name: running.name });

    await clickRowAction(tester.rows.nth(2), 'Restart');
    expect(historyQueryService.start).toHaveBeenCalledWith('historyId3');
  });

  test('should only keep the start and the pause unavailable while a history query is paused', async () => {
    const paused = new Subject<void>();
    historyQueryService.pause.mockReturnValue(paused);
    const tester = new HistoryQueryListComponentTester();
    await clickRowAction(tester.rows.nth(1), 'Pause');

    await expect.element(await openRowAction(tester.rows.nth(1), 'Pause')).toBeDisabled();
    await page.getByCss('.dropdown-menu.show').getByRole('button', { name: 'Duplicate' }).click();
    expect(historyQueryEditor.open).toHaveBeenCalledWith({ duplicateId: running.id });

    paused.next();
    paused.complete();
    await expect.element(await openRowAction(tester.rows.nth(1), 'Pause')).toBeEnabled();
  });

  test('should delete a history query after confirmation', async () => {
    const tester = new HistoryQueryListComponentTester();
    await expect.element(tester.rows).toHaveLength(3);
    historyQueryService.list.mockReturnValue(of(queries.slice(1)));

    await clickRowAction(tester.rows.nth(1), 'Delete…');

    expect(confirmationService.confirm).toHaveBeenCalledWith({
      messageKey: 'history-query.confirm-deletion',
      danger: true,
      interpolateParams: { name: running.name }
    });
    expect(historyQueryService.delete).toHaveBeenCalledWith(running.id);
    expect(notificationService.success).toHaveBeenCalledWith('history-query.deleted', { name: running.name });
    await tester.expectNames('My second History Query', 'Another query');
  });

  test('should create a history query in the editor', async () => {
    const tester = new HistoryQueryListComponentTester();

    await tester.createButton.click();

    expect(historyQueryEditor.open).toHaveBeenCalledWith();
  });

  test('should edit a history query in the editor, reloading the list once it is saved', async () => {
    const tester = new HistoryQueryListComponentTester();
    await expect.element(tester.rows).toHaveLength(3);
    historyQueryService.list.mockClear();

    await tester.rows
      .nth(1)
      .getByRole('button', { name: /^Edit / })
      .click();

    expect(historyQueryEditor.open).toHaveBeenCalledWith({ historyQueryId: running.id });
    await vi.waitFor(() => expect(historyQueryService.list).toHaveBeenCalled());
  });

  test('should duplicate a history query in the editor', async () => {
    const tester = new HistoryQueryListComponentTester();

    await clickRowAction(tester.rows.nth(1), 'Duplicate');

    expect(historyQueryEditor.open).toHaveBeenCalledWith({ duplicateId: running.id });
  });

  test('should open the audit history modal with the history query entity type and id', async () => {
    const auditModal = createMock(AuditHistoryModalComponent);
    TestBed.inject<MockModalService<AuditHistoryModalComponent>>(MockModalService).mockClosedModal(auditModal);
    const tester = new HistoryQueryListComponentTester();

    await clickRowAction(tester.rows.nth(1), 'Audit trail');

    expect(auditModal.prepare).toHaveBeenCalledWith('history_query', running.id);
  });

  test('should display how many items of each history query are enabled', async () => {
    const tester = new HistoryQueryListComponentTester();

    // most recently updated first
    await expect.element(tester.rows.nth(0).getByCss('.item-count')).toHaveTextContent('1 / 1');
    await expect.element(tester.rows.nth(1).getByCss('.item-count')).toHaveTextContent('2 / 3');
  });

  describe('kept in the URL', () => {
    function queryParams() {
      const router = TestBed.inject(Router);
      return router.parseUrl(router.url).queryParams;
    }

    test('should show the search, the filters and the sort of the URL', async () => {
      await TestBed.inject(Router).navigateByUrl('/?name=query&status=PENDING&status=FINISHED&northType=console&sort=name:asc');
      const tester = new HistoryQueryListComponentTester();

      await tester.expectNames('Another query');
      await expect.element(tester.nameFilter).toHaveValue('query');
      await expect.element(tester.root.getByRole('button', { name: 'Finished' })).toHaveClass('active');
      await expect.element(tester.root.getByCss('.filter-count')).toHaveTextContent('1 of 3');
    });

    test('should keep the search, the filters and the sort in the URL', async () => {
      const tester = new HistoryQueryListComponentTester();

      await tester.root.getByCss('thead').getByRole('button', { name: 'Name' }).click();
      await tester.nameFilter.fill('query');
      await tester.root.getByRole('button', { name: 'Running' }).click();
      await tester.root.getByRole('button', { name: 'Microsoft SQL Server™' }).click();
      await tester.root.getByRole('button', { name: 'Console' }).click();

      await vi.waitFor(() =>
        expect(queryParams()).toEqual({ name: 'query', status: 'RUNNING', southType: 'mssql', northType: 'console', sort: 'name:asc' })
      );
      await expect.element(tester.rows).toHaveLength(0);

      await tester.root.getByRole('button', { name: 'Reset filters' }).click();

      await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'name:asc' }));
      await tester.expectNames('Another query', 'my first History Query', 'My second History Query');
    });
  });
});

import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { of, Subject } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { SouthConnectorListDTO } from '@oibus/shared/api/south-connector.model';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import { clickRowAction, openRowAction } from '../../test/row-menu';
import testData from '../../test/test-data';
import { createMock, MockObject } from '../../test/vitest-create-mock';
import { SouthConnectorService } from '../services/south-connector.service';
import { AuditHistoryModalComponent } from '../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../shared/confirmation.service';
import { MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { NotificationService } from '../shared/notification.service';
import { SouthEditorService } from './south-editor.service';
import { SouthListComponent } from './south-list.component';

// South 1 (folder-scanner, enabled), South 2 (mssql, disabled), South 3 (opcua, enabled)
const southConnectors = testData.south.listLight;

class SouthListComponentTester {
  readonly fixture = TestBed.createComponent(SouthListComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly rows = this.root.getByCss('tbody tr');
  readonly names = this.root.getByCss('tbody tr td:nth-child(2)');
  readonly createButton = this.root.getByRole('button', { name: 'Create a new south connector' });
  readonly searchName = this.root.getByLabelText('Name');
  readonly sortByName = this.root.getByRole('button', { name: 'Name' });
  readonly sortByType = this.root.getByRole('button', { name: 'Type' });
  readonly enabledChip = this.root.getByRole('button', { name: 'Enabled', exact: true });
  readonly disabledChip = this.root.getByRole('button', { name: 'Disabled', exact: true });
  readonly clearEnabledStates = this.root.getByCss('#clear-enabled-states-button');
  readonly clearTypes = this.root.getByCss('#clear-types-button');
  readonly empty = this.root.getByText('No south connector yet');
  readonly noMatch = this.root.getByText('No south connector matches the search or the filters');
  readonly pagination = this.root.getByCss('oi-pagination');
  readonly filterCount = this.root.getByCss('.filter-count');
  readonly resetFilters = this.root.getByRole('button', { name: 'Reset filters' });

  row(index: number) {
    return this.rows.nth(index);
  }

  typeChip(label: string) {
    return this.root.getByRole('button', { name: label, exact: true });
  }
}

function buildSouths(count: number): Array<SouthConnectorListDTO> {
  return Array.from({ length: count }, (_, index) => ({
    ...southConnectors[0],
    id: `south${index}`,
    name: `South ${String(index).padStart(2, '0')}`
  }));
}

describe('SouthListComponent', () => {
  let southConnectorService: MockObject<SouthConnectorService>;
  let notificationService: MockObject<NotificationService>;
  let confirmationService: MockObject<ConfirmationService>;
  let modalService: MockModalService<AuditHistoryModalComponent>;
  let southEditor: MockObject<SouthEditorService>;

  beforeEach(() => {
    southConnectorService = createMock(SouthConnectorService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    southEditor = createMock(SouthEditorService);
    southEditor.open.mockReturnValue(of(testData.south.list[0]));

    southConnectorService.list.mockReturnValue(of(southConnectors));
    southConnectorService.start.mockReturnValue(of(undefined));
    southConnectorService.stop.mockReturnValue(of(undefined));
    southConnectorService.delete.mockReturnValue(of(undefined));
    confirmationService.confirm.mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideRouter([]),
        provideModalTesting(),
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService },
        { provide: SouthEditorService, useValue: southEditor }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  test('should display the connectors sorted by name', async () => {
    const tester = new SouthListComponentTester();

    await expect.element(tester.rows).toHaveLength(southConnectors.length);
    await expect.element(tester.row(0)).toMatchTextContent('South 1');
    await expect.element(tester.row(0)).toMatchTextContent('Folder scanner');
    await expect.element(tester.row(0)).toMatchTextContent('my folder scanner');
    await expect.element(tester.row(2)).toMatchTextContent('South 3');
    // the name opens the page too
    await expect.element(tester.row(0).getByCss('a.oi-name-link')).toHaveAttribute('href', '/southId1');
  });

  test('should edit a connector in the editor, reloading the list once it is saved', async () => {
    const tester = new SouthListComponentTester();
    await expect.element(tester.rows).toHaveLength(southConnectors.length);
    southConnectorService.list.mockClear();

    await tester
      .row(0)
      .getByRole('button', { name: /^Edit / })
      .click();

    expect(southEditor.open).toHaveBeenCalledWith({ southId: 'southId1' });
    await vi.waitFor(() => expect(southConnectorService.list).toHaveBeenCalled());
  });

  test('should duplicate a connector in the editor', async () => {
    const tester = new SouthListComponentTester();

    await clickRowAction(tester.row(0), 'Duplicate');

    expect(southEditor.open).toHaveBeenCalledWith({ duplicateId: 'southId1' });
  });

  test('should display a caption when there is no connector', async () => {
    southConnectorService.list.mockReturnValue(of([]));
    const tester = new SouthListComponentTester();

    await expect.element(tester.empty).toBeVisible();
    await expect.element(tester.rows).toHaveLength(0);
  });

  test.each([
    { south: southConnectors[0], button: 'Stop', otherButton: 'Start', method: 'stop', message: 'south.stopped' },
    { south: southConnectors[1], button: 'Start', otherButton: 'Stop', method: 'start', message: 'south.started' }
  ] as const)('should $method a connector and reload the list', async ({ south, button, otherButton, method, message }) => {
    const tester = new SouthListComponentTester();
    const row = tester.row(southConnectors.indexOf(south));
    await expect.element(tester.rows).toHaveLength(southConnectors.length);
    southConnectorService.list.mockReturnValue(of(southConnectors.map(s => (s.id === south.id ? { ...s, enabled: !s.enabled } : s))));

    await clickRowAction(row, button);

    expect(southConnectorService[method]).toHaveBeenCalledWith(south.id);
    expect(notificationService.success).toHaveBeenCalledWith(message, { name: south.name });
    expect(southConnectorService.list).toHaveBeenCalledTimes(2);
    await expect.element(await openRowAction(row, otherButton)).toBeVisible();
  });

  test('should delete a connector after confirmation and reload the list', async () => {
    const tester = new SouthListComponentTester();
    await expect.element(tester.rows).toHaveLength(3);
    southConnectorService.list.mockReturnValue(of(southConnectors.slice(1)));

    await clickRowAction(tester.row(0), 'Delete…');

    expect(confirmationService.confirm).toHaveBeenCalledWith({
      messageKey: 'south.confirm-deletion',
      danger: true,
      interpolateParams: { name: 'South 1' }
    });
    expect(southConnectorService.delete).toHaveBeenCalledWith('southId1');
    expect(notificationService.success).toHaveBeenCalledWith('south.deleted', { name: 'South 1' });
    await expect.element(tester.rows).toHaveLength(2);
    await expect.element(tester.row(0)).toMatchTextContent('South 2');
  });

  test('should not delete a connector if not confirmed', async () => {
    confirmationService.confirm.mockReturnValue(of());
    const tester = new SouthListComponentTester();

    await clickRowAction(tester.row(0), 'Delete…');

    expect(southConnectorService.delete).not.toHaveBeenCalled();
  });

  test('should create a connector in the editor', async () => {
    const tester = new SouthListComponentTester();

    await tester.createButton.click();

    expect(southEditor.open).toHaveBeenCalledWith();
  });

  test('should open the audit history modal with the south connector entity type and id', async () => {
    const tester = new SouthListComponentTester();
    const fakeModalComponent = createMock(AuditHistoryModalComponent);
    modalService.mockClosedModal(fakeModalComponent);
    const open = vi.spyOn(modalService, 'open');

    await clickRowAction(tester.row(0), 'Audit trail');

    expect(open).toHaveBeenCalledWith(AuditHistoryModalComponent, { size: 'xl' });
    expect(fakeModalComponent.prepare).toHaveBeenCalledWith('south_connector', 'southId1');
  });

  test('should sort by name and type', async () => {
    const tester = new SouthListComponentTester();
    await expect.element(tester.names.nth(0)).toMatchTextContent('South 1');

    await tester.sortByName.click();
    await expect.element(tester.names.nth(0)).toMatchTextContent('South 3');
    await expect.element(tester.names.nth(2)).toMatchTextContent('South 1');

    await tester.sortByType.click();
    // folder-scanner < mssql < opcua
    await expect.element(tester.names.nth(0)).toMatchTextContent('South 1');
    await expect.element(tester.names.nth(1)).toMatchTextContent('South 2');
    await tester.sortByType.click();
    await expect.element(tester.names.nth(0)).toMatchTextContent('South 3');
  });

  test('should only keep the start and the stop unavailable while a connector stops', async () => {
    const stopped = new Subject<void>();
    southConnectorService.stop.mockReturnValue(stopped);
    const tester = new SouthListComponentTester();
    await clickRowAction(tester.row(0), 'Stop');

    await expect.element(await openRowAction(tester.row(0), 'Stop')).toBeDisabled();
    await page.getByCss('.dropdown-menu.show').getByRole('button', { name: 'Duplicate' }).click();
    expect(southEditor.open).toHaveBeenCalledWith({ duplicateId: 'southId1' });

    stopped.next();
    stopped.complete();
    await expect.element(await openRowAction(tester.row(0), 'Stop')).toBeEnabled();
  });

  test('should filter by name', async () => {
    const tester = new SouthListComponentTester();

    await tester.searchName.fill('south 2');

    await expect.element(tester.rows).toHaveLength(1);
    await expect.element(tester.row(0)).toMatchTextContent('South 2');

    await tester.searchName.fill('unknown');
    await expect.element(tester.noMatch).toBeVisible();
  });

  test('should filter by status', async () => {
    const tester = new SouthListComponentTester();

    await tester.disabledChip.click();
    await expect.element(tester.rows).toHaveLength(1);
    await expect.element(tester.row(0)).toMatchTextContent('South 2');

    await tester.enabledChip.click();
    await expect.element(tester.rows).toHaveLength(3);

    await tester.disabledChip.click();
    await expect.element(tester.rows).toHaveLength(2);
    await expect.element(tester.row(0)).toMatchTextContent('South 1');

    await tester.clearEnabledStates.click();
    await expect.element(tester.rows).toHaveLength(3);
    await expect.element(tester.clearEnabledStates).not.toBeInTheDocument();
  });

  test('should filter by type', async () => {
    const tester = new SouthListComponentTester();

    await tester.typeChip('OPC UA®').click();
    await expect.element(tester.rows).toHaveLength(1);
    await expect.element(tester.row(0)).toMatchTextContent('South 3');

    await tester.typeChip('Folder scanner').click();
    await expect.element(tester.rows).toHaveLength(2);

    await tester.typeChip('OPC UA®').click();
    await expect.element(tester.rows).toHaveLength(1);
    await expect.element(tester.row(0)).toMatchTextContent('South 1');

    await tester.clearTypes.click();
    await expect.element(tester.rows).toHaveLength(3);
  });

  test('should paginate and go back to the first page when filtering', async () => {
    southConnectorService.list.mockReturnValue(of(buildSouths(20)));
    const tester = new SouthListComponentTester();

    await expect.element(tester.rows).toHaveLength(15);
    await tester.pagination.getByRole('link', { name: '2' }).click();
    await expect.element(tester.rows).toHaveLength(5);
    await expect.element(tester.row(0)).toMatchTextContent('South 15');

    await tester.sortByName.click();
    await expect.element(tester.rows).toHaveLength(15);
    await expect.element(tester.row(0)).toMatchTextContent('South 19');
  });

  test('should display how many items of each connector are enabled', async () => {
    const tester = new SouthListComponentTester();

    await expect.element(tester.row(0).getByCss('.item-count')).toHaveTextContent('2 / 3');
    await expect.element(tester.row(1).getByCss('.item-count')).toHaveTextContent('0 / 0');
  });

  describe('kept in the URL', () => {
    async function createTester(url: string): Promise<SouthListComponentTester> {
      await TestBed.inject(Router).navigateByUrl(url);
      return new SouthListComponentTester();
    }

    function queryParams() {
      const router = TestBed.inject(Router);
      return router.parseUrl(router.url).queryParams;
    }

    test('should show the search, the filters and the sort of the URL', async () => {
      const tester = await createTester('/?name=south&status=true&type=opcua&type=folder-scanner&sort=name:desc');

      await expect.element(tester.rows).toHaveLength(2);
      await expect.element(tester.row(0)).toMatchTextContent('South 3');
      await expect.element(tester.row(1)).toMatchTextContent('South 1');
      await expect.element(tester.searchName).toHaveValue('south');
      await expect.element(tester.enabledChip).toHaveClass('active');
      await expect.element(tester.typeChip('OPC UA®')).toHaveClass('active');
      await expect.element(tester.filterCount).toHaveTextContent('2 of 3');
    });

    test('should only tell how many connectors the filters show once they are loaded', async () => {
      const loadedSouths = new Subject<Array<SouthConnectorListDTO>>();
      southConnectorService.list.mockReturnValue(loadedSouths);
      const tester = await createTester('/?type=opcua');

      await expect.element(tester.root.getByCss('oi-skeleton')).toBeInTheDocument();
      await expect.element(tester.filterCount).not.toBeInTheDocument();

      loadedSouths.next(southConnectors);

      await expect.element(tester.filterCount).toHaveTextContent('1 of 3');
    });

    test('should ignore the invalid values of the URL', async () => {
      const tester = await createTester('/?status=maybe&type=unknown&sort=description:asc&page=two');

      await expect.element(tester.rows).toHaveLength(3);
      await expect.element(tester.row(0)).toMatchTextContent('South 1');
      await expect.element(tester.filterCount).not.toBeInTheDocument();
    });

    test('should show a type of the URL that no connector has, to unselect it', async () => {
      const tester = await createTester('/?type=modbus');

      await expect.element(tester.noMatch).toBeVisible();
      await expect.element(tester.typeChip('Modbus')).toHaveClass('active');

      await tester.typeChip('Modbus').click();

      await expect.element(tester.rows).toHaveLength(3);
      await expect.element(tester.typeChip('Modbus')).not.toBeInTheDocument();
    });

    test('should keep the search, the filters, the sort and the page in the URL', async () => {
      southConnectorService.list.mockReturnValue(of(buildSouths(20)));
      const tester = await createTester('/?other=kept');

      await tester.pagination.getByRole('link', { name: '2' }).click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ page: '1', other: 'kept' }));

      // back to the first page
      await tester.sortByName.click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'name:desc', other: 'kept' }));

      await tester.searchName.fill('south 1');
      await vi.waitFor(() => expect(queryParams()).toEqual({ name: 'south 1', sort: 'name:desc', other: 'kept' }));
      await tester.enabledChip.click();
      await tester.typeChip('Folder scanner').click();
      await vi.waitFor(() =>
        expect(queryParams()).toEqual({ name: 'south 1', status: 'true', type: 'folder-scanner', sort: 'name:desc', other: 'kept' })
      );
      await expect.element(tester.filterCount).toHaveTextContent('10 of 20');

      await tester.resetFilters.click();

      await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'name:desc', other: 'kept' }));
      await expect.element(tester.searchName).toHaveValue('');
      await expect.element(tester.rows).toHaveLength(15);
    });

    test('should show the last page when the page of the URL is beyond', async () => {
      southConnectorService.list.mockReturnValue(of(buildSouths(20)));
      const tester = await createTester('/?page=5');

      await expect.element(tester.rows).toHaveLength(5);
      await expect.element(tester.row(0)).toMatchTextContent('South 15');
    });
  });
});

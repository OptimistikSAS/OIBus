import { Clipboard } from '@angular/cdk/clipboard';
import { inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';

import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { LogDTO } from '@oibus/shared/api/logs.model';
import {
  SouthConnectorFolderScannerDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorMQTTDTO,
  SouthItemLastValueResponse
} from '@oibus/shared/api/south-connector.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import { PresentedServerIdentity } from '@oibus/shared/domain/server-identity.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { buildSouthItemGroup, buildSouthItemGroupCommand, buildWorkflow } from '../../../test/builders';
import testData from '../../../test/test-data';
import { createMock, MockObject, stubRoute } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { ConfigurationWorkflowService } from '../../services/configuration-workflow.service';
import { EngineService } from '../../services/engine.service';
import { LogService } from '../../services/log.service';
import { ScanModeService } from '../../services/scan-mode.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { provideMetricsHistoryTesting } from '../../shared/chart/metrics-history-testing';
import { ConfirmationService } from '../../shared/confirmation.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { ExportItemModalComponent } from '../../shared/export-item-modal/export-item-modal.component';
import { fakeModal, MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { ServerTrustModalComponent } from '../../shared/server-trust/server-trust-modal/server-trust-modal.component';
import { TestConnectionResultModalComponent } from '../../shared/test-connection-result-modal/test-connection-result-modal.component';
import { emptyPage } from '../../shared/utils/page.utils';
import { SouthEditorService } from '../south-editor.service';
import { EditSouthItemGroupModalComponent } from '../south-items/edit-south-item-group-modal/edit-south-item-group-modal.component';
import EditSouthItemModalComponent from '../south-items/edit-south-item-modal/edit-south-item-modal.component';
import { ImportSouthItemsModalComponent } from '../south-items/import-south-items-modal/import-south-items-modal.component';
import { SelectGroupModalComponent } from '../south-items/select-group-modal/select-group-modal.component';
import { SaveGroupCommand } from '../south-items/south-item-groups';
import { ViewSouthItemModalComponent } from '../south-items/view-south-item-modal/view-south-item-modal.component';
import EditWorkflowModalComponent from '../south-workflows/edit-workflow-modal/edit-workflow-modal.component';
import ManageWorkflowsModalComponent from '../south-workflows/manage-workflows-modal/manage-workflows-modal.component';
import { SouthDetailComponent } from './south-detail.component';

const manifest = testData.south.manifest;
/** A manifest with discovery: its items can be kept in sync with the data source by items synchronisations */
const discoveryManifest: SouthConnectorManifest = { ...manifest, discovery: { kind: 'tree' } };
const scanModes = testData.scanMode.list;
const groupA = buildSouthItemGroup('groupA', 'Group A', scanModes[1]);

type FolderScannerItem = SouthConnectorFolderScannerDTO['items'][number];

function folderScannerSouth(): SouthConnectorFolderScannerDTO {
  const south = testData.south.list[0];
  if (south.type !== 'folder-scanner') {
    throw new Error('The first south connector of the test data must be a folder scanner');
  }
  return south;
}

const baseSouth = folderScannerSouth();

function buildItem(id: string, name: string, overrides: Partial<FolderScannerItem> = {}): FolderScannerItem {
  return { ...baseSouth.items[0], id, name, ...overrides };
}

// "item b" is first, to check the sort
const itemB = buildItem('itemB', 'item b', { createdAt: '2024-01-02T00:00:00.000Z' });
const itemA = buildItem('itemA', 'item a', { enabled: false, scanMode: scanModes[1], createdAt: '2024-01-03T00:00:00.000Z' });
const itemC = buildItem('itemC', 'item c', { group: groupA, createdAt: '2024-01-01T00:00:00.000Z' });

const southConnector: SouthConnectorFolderScannerDTO = { ...baseSouth, groups: [groupA], items: [itemB, itemA, itemC] };

class SouthDetailComponentTester {
  readonly fixture = TestBed.createComponent(SouthDetailComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  // the metrics panel has a title of the same id
  readonly title = this.root.getByRole('heading', { level: 1 });
  readonly editButton = this.root.getByRole('button', { name: 'Edit south connector' });
  readonly auditButton = this.root.getByRole('button', { name: 'View south connector audit history' });
  readonly stopButton = this.root.getByRole('button', { name: 'Stop south connector' });
  readonly startButton = this.root.getByRole('button', { name: 'Start south connector' });
  readonly copyCachePathButton = this.root.getByRole('button', { name: 'Copy cache path to clipboard' });
  readonly metrics = this.root.getByCss('oi-south-metrics');
  readonly activity = this.root.getByCss('#south-activity');

  activityTab(name: 'Metrics' | 'History' | 'Logs') {
    return this.activity.getByRole('tab', { name });
  }
  readonly exploreButton = this.root.getByCss('#explore');
  readonly testConnectionButton = this.root.getByRole('button', { name: 'Test settings' });
  readonly settings = this.root.getByCss('#south-settings .oi-summary-entry');
  readonly serverTrustPanel = this.root.getByCss('oi-server-trust-panel');
  readonly serverNotTrusted = this.root.getByCss('#server-not-trusted-status');
  readonly reviewServerIdentityButton = this.root.getByRole('button', { name: 'Review and trust' });

  readonly items = this.root.getByCss('#south-items');
  readonly itemsTitle = this.items.getByCss('.oi-section-title');
  readonly synchronisationsInfo = this.root.getByCss('#synchronisations-info');

  /** Opens the home of the items synchronisations, from the Explore button of a connector with discovery */
  async manageWorkflows() {
    await this.exploreButton.click();
  }
  readonly addItemButton = this.items.getByRole('button', { name: 'Add', exact: true });
  /** The menu of the actions on all the items: managing their groups, importing, exporting and deleting them */
  readonly itemsMenu = this.root.getByCss('#items-menu');
  readonly exportButton = this.root.getByCss('#export-items');
  readonly importButton = this.root.getByCss('#import-button');
  readonly deleteAllButton = this.root.getByCss('#delete-all');
  readonly search = this.items.getByRole('textbox', { name: 'Search' });
  /** The groups beside the items: selecting one shows its items */
  readonly groupsRail = this.items.getByRole('navigation', { name: 'Groups' });
  /** The name of the group whose items are shown */
  readonly selectedGroup = this.groupsRail.getByCss('[aria-current="true"] .oi-groups-rail-name');
  readonly scanModeFilter = this.items.getByRole('combobox', { name: 'Schedule' });
  readonly statusFilter = this.items.getByRole('combobox', { name: 'Status' });
  readonly selectAllCheckbox = this.items.getByRole('checkbox', { name: 'Select all the items shown' });
  /** The bar of the actions on the selected items, shown once some are selected */
  readonly bulkActions = this.items.getByRole('toolbar', { name: 'Actions on the selected items' });
  readonly rows = this.items.getByCss('tr.south-item');
  readonly itemNames = this.items.getByCss('tr.south-item td:nth-child(3)');
  readonly noItems = this.items.getByText('No items has been defined on this connector yet');
  readonly noMatch = this.items.getByText('No items match the search criteria');
  readonly pagination = this.items.getByCss('oi-pagination');

  row(index: number) {
    return this.rows.nth(index);
  }

  /** The entry of the groups rail: all the items, the items without group, or a group */
  groupEntry(name: string) {
    return this.groupsRail.getByRole('button', { name: new RegExp(`^${name}`) });
  }

  async selectGroup(name: string) {
    await this.groupEntry(name).click();
  }

  /** Views or edits an item with the buttons of its row, or runs one of the actions of its menu */
  async itemAction(index: number, action: 'Edit' | 'View and test' | 'Duplicate' | 'Audit trail' | 'Delete…') {
    if (action === 'Edit' || action === 'View and test') {
      await this.row(index)
        .getByCss(action === 'Edit' ? '.edit-item' : '.view-item')
        .click();
      return;
    }
    await this.row(index).getByCss('.item-menu').click();
    // the menu is rendered in the body, out of the table
    await page.getByCss('.dropdown-menu.show').getByRole('button', { name: action }).click();
  }

  sortBy(column: 'Status' | 'Name' | 'Group (Schedule)' | 'Updated') {
    return this.items.getByCss('thead').getByRole('button', { name: column, exact: true });
  }

  massAction(action: 'Enable' | 'Disable' | 'Move to group' | 'Delete') {
    return this.bulkActions.getByRole('button', { name: action, exact: true });
  }

  async expectItems(...names: Array<string>) {
    await expect.element(this.rows).toHaveLength(names.length);
    for (const [index, name] of names.entries()) {
      await expect.element(this.itemNames.nth(index)).toHaveTextContent(name);
    }
  }
}

/** Creates the component and waits for the connector to be loaded, so that the tests can then change the mocks. */
async function createTester(): Promise<SouthDetailComponentTester> {
  const tester = new SouthDetailComponentTester();
  await expect.element(tester.title).toBeVisible();
  return tester;
}

describe('SouthDetailComponent', () => {
  let southConnectorService: MockObject<SouthConnectorService>;
  let notificationService: MockObject<NotificationService>;
  let confirmationService: MockObject<ConfirmationService>;
  let configurationWorkflowService: MockObject<ConfigurationWorkflowService>;
  let clipboard: MockObject<Clipboard>;
  let modalService: MockModalService<unknown>;
  let scanModeService: MockObject<ScanModeService>;
  let southEditor: MockObject<SouthEditorService>;

  beforeEach(() => {
    southConnectorService = createMock(SouthConnectorService);
    scanModeService = createMock(ScanModeService, { created: signal([]) });
    const certificateService = createMock(CertificateService, { created: signal([]) });
    const engineService = createMock(EngineService, { info$: of(testData.engine.oIBusInfo) });
    engineService.getSecurityWarnings.mockReturnValue(of([]));
    const logService = createMock(LogService);
    notificationService = createMock(NotificationService);
    confirmationService = createMock(ConfirmationService);
    configurationWorkflowService = createMock(ConfigurationWorkflowService);
    clipboard = createMock(Clipboard);
    southEditor = createMock(SouthEditorService);

    scanModeService.list.mockReturnValue(of(scanModes));
    certificateService.list.mockReturnValue(of([]));
    logService.search.mockReturnValue(of(emptyPage<LogDTO>()));
    confirmationService.confirm.mockReturnValue(of(undefined));
    southConnectorService.findById.mockReturnValue(of(southConnector));
    southConnectorService.getSouthManifest.mockReturnValue(of(manifest));
    southConnectorService.getMetrics.mockReturnValue(of(testData.south.metrics));
    configurationWorkflowService.list.mockReturnValue(of([]));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideMetricsHistoryTesting(),
        provideRouter([]),
        provideCurrentUser(),
        provideModalTesting(),
        { provide: ActivatedRoute, useFactory: () => stubRoute({ params: { southId: southConnector.id }, router: inject(Router) }) },
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: ScanModeService, useValue: scanModeService },
        { provide: CertificateService, useValue: certificateService },
        { provide: EngineService, useValue: engineService },
        { provide: LogService, useValue: logService },
        { provide: NotificationService, useValue: notificationService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: ConfigurationWorkflowService, useValue: configurationWorkflowService },
        { provide: Clipboard, useValue: clipboard },
        { provide: SouthEditorService, useValue: southEditor }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  /** Mocks the next opened modal with a fake component, closed with the given value, and returns its component. */
  function mockModal<T>(fakeComponent: T, value: unknown = undefined): T {
    modalService.mockClosedModal(fakeComponent, value);
    return fakeComponent;
  }

  describe('connector', () => {
    afterEach(() => vi.useRealTimers());

    test('should display the south connector', async () => {
      const tester = await createTester();

      await expect.element(tester.title).toHaveTextContent('South 1');
      await expect.element(tester.root.getByCss('#south-status')).toHaveTextContent('Enabled');
      await expect.element(tester.stopButton).toBeVisible();
      // the folder scanner of the fixture has no setting summed up
      await expect.element(tester.settings).toHaveLength(0);
      await expect.element(tester.metrics).toBeVisible();
      await expect.element(tester.exploreButton).toBeVisible();
      expect(southConnectorService.findById).toHaveBeenCalledWith('southId1');
      expect(southConnectorService.getSouthManifest).toHaveBeenCalledWith('folder-scanner');
    });

    test('should edit the connector in the editor, displaying it again once saved', async () => {
      southEditor.open.mockReturnValue(of({ ...southConnector, name: 'South 1 renamed', enabled: false }));
      const tester = await createTester();
      await expect.element(tester.title).toHaveTextContent('South 1');

      await tester.editButton.click();

      expect(southEditor.open).toHaveBeenCalledWith({ southId: 'southId1' });
      await expect.element(tester.title).toHaveTextContent('South 1 renamed');
      await expect.element(tester.root.getByCss('#south-status')).toHaveTextContent('Disabled');
    });

    test('should keep the connector displayed when the editor is dismissed', async () => {
      southEditor.open.mockReturnValue(of());
      const tester = await createTester();
      await expect.element(tester.title).toHaveTextContent('South 1');

      await tester.editButton.click();

      expect(southEditor.open).toHaveBeenCalledWith({ southId: 'southId1' });
      await expect.element(tester.title).toHaveTextContent('South 1');
      expect(southConnectorService.findById).toHaveBeenCalledTimes(1);
    });

    test('should display the settings enabled by the other settings', async () => {
      const settingAttribute = manifest.items.rootAttribute.attributes[0];
      const southManifest: SouthConnectorManifest = {
        ...manifest,
        settings: {
          ...manifest.settings,
          attributes: [
            { ...settingAttribute, key: 'inputFolder', translationKey: 'configuration.oibus.manifest.south.folder-scanner.input-folder' },
            { ...settingAttribute, key: 'domain', translationKey: 'configuration.oibus.manifest.south.folder-scanner.smb-domain' },
            { ...settingAttribute, key: 'username', translationKey: 'configuration.oibus.manifest.south.folder-scanner.smb-username' }
          ],
          enablingConditions: [
            { referralPathFromRoot: 'compression', targetPathFromRoot: 'domain', values: [false] },
            { referralPathFromRoot: 'inputFolder', targetPathFromRoot: 'username', values: ['input'] }
          ]
        }
      };
      southConnectorService.getSouthManifest.mockReturnValue(of(southManifest));
      const tester = await createTester();

      await expect.element(tester.settings).toHaveLength(2);
      await expect.element(tester.settings.nth(0)).toHaveTextContent('Input folder input');
      await expect.element(tester.settings.nth(1)).toHaveTextContent('SMB username–');
    });

    test('should hide the explore button when the manifest does not support exploration', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of({ ...manifest, explore: false }));
      const tester = await createTester();

      await expect.element(tester.testConnectionButton).toBeVisible();
      await expect.element(tester.exploreButton).not.toBeInTheDocument();
    });

    test('should poll the south connector metrics', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const tester = await createTester();
      await expect.element(tester.title).toMatchTextContent('South 1');
      await vi.advanceTimersByTimeAsync(0);
      await expect.element(tester.metrics).toBeVisible();
      expect(southConnectorService.getMetrics).toHaveBeenCalledTimes(1);
      expect(southConnectorService.getMetrics).toHaveBeenCalledWith('southId1');

      await vi.advanceTimersByTimeAsync(5000);

      expect(southConnectorService.getMetrics).toHaveBeenCalledTimes(2);
    });

    test.each([
      { enabled: true, button: 'stopButton', method: 'stop', message: 'south.stopped', newButton: 'startButton' },
      { enabled: false, button: 'startButton', method: 'start', message: 'south.started', newButton: 'stopButton' }
    ] as const)('should $method the connector', async ({ enabled, button, method, message, newButton }) => {
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, enabled }));
      southConnectorService[method].mockReturnValue(of(undefined));
      const tester = await createTester();
      await expect.element(tester[button]).toBeVisible();
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, enabled: !enabled }));

      await tester[button].click();

      expect(southConnectorService[method]).toHaveBeenCalledWith('southId1');
      expect(notificationService.success).toHaveBeenCalledWith(message, { name: 'South 1' });
      await expect.element(tester[newButton]).toBeVisible();
    });

    test.each([
      { copied: true, notification: 'success', message: 'south.cache-path-copy.success' },
      { copied: false, notification: 'error', message: 'south.cache-path-copy.error' }
    ] as const)('should copy the cache path (copied: $copied)', async ({ copied, notification, message }) => {
      clipboard.copy.mockReturnValue(copied);
      const tester = await createTester();

      await tester.copyCachePathButton.click();

      expect(clipboard.copy).toHaveBeenCalledWith(`${testData.engine.oIBusInfo.dataDirectory}/cache/data-stream/south-southId1`);
      expect(notificationService[notification]).toHaveBeenCalledWith(message);
    });

    test('should test the connection', async () => {
      const tester = await createTester();
      const testConnectionModal = mockModal(createMock(TestConnectionResultModalComponent));

      await tester.testConnectionButton.click();

      expect(testConnectionModal.runTest).toHaveBeenCalledWith('south', 'southId1', southConnector.settings, 'folder-scanner');
    });

    test('should only browse the data source of a connector without discovery', async () => {
      const tester = await createTester();
      const wizard = mockModal(createMock(EditWorkflowModalComponent));
      await expect.element(tester.exploreButton).toMatchTextContent(/^\s*Explore\s*$/);

      await tester.exploreButton.click();

      expect(wizard.prepareForExploration).toHaveBeenCalledWith({
        southId: 'southId1',
        exploreConnectorId: 'southId1',
        southSettings: southConnector.settings,
        manifest,
        schedule: { scanModes, groups: expect.anything() },
        existingItems: southConnector.items
      });
    });

    test('should explore and sync a connector with discovery from the home of its items synchronisations', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(discoveryManifest));
      const tester = await createTester();
      const home = mockModal(createMock(ManageWorkflowsModalComponent));
      await expect.element(tester.exploreButton).toMatchTextContent(/^\s*Explore\s*$/);

      await tester.exploreButton.click();

      expect(home.prepareForDirectSave).toHaveBeenCalledWith(
        'southId1',
        southConnector.settings,
        scanModes,
        discoveryManifest,
        expect.anything(),
        southConnector.items,
        expect.any(Function),
        expect.any(Function)
      );
      expect(southConnectorService.importItems).not.toHaveBeenCalled();
    });

    test('should reload the workflows when the home closes', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(discoveryManifest));
      const tester = await createTester();
      mockModal(createMock(ManageWorkflowsModalComponent));
      configurationWorkflowService.list.mockClear();

      await tester.exploreButton.click();

      await vi.waitFor(() => expect(configurationWorkflowService.list).toHaveBeenCalledTimes(1));
      expect(southConnectorService.importItems).not.toHaveBeenCalled();
    });

    test('should let the explore and sync home create the items of its wizard, and reload the connector', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(discoveryManifest));
      const tester = await createTester();
      const commands = [{ ...testData.south.itemCommand, id: null, name: 'Reactor/Temperature' }];
      const home = mockModal(createMock(ManageWorkflowsModalComponent));
      southConnectorService.importItems.mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(
        of({ ...southConnector, items: [...southConnector.items, buildItem('new', 'Reactor/Temperature')] })
      );

      await tester.exploreButton.click();
      // the wizard saves its items before it closes
      expect(southConnectorService.importItems).not.toHaveBeenCalled();
      const saveItems = home.prepareForDirectSave.mock.lastCall![7]!;
      saveItems(commands).subscribe();

      expect(southConnectorService.importItems).toHaveBeenCalledWith('southId1', commands);
      expect(notificationService.success).toHaveBeenCalledWith('south.add-discovered-items.added', { count: '1' });
      await tester.expectItems('item b', 'item a', 'item c', 'Reactor/Temperature');
    });

    test('should give the error of the items the wizard could not create, reloading nothing', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(discoveryManifest));
      const tester = await createTester();
      const home = mockModal(createMock(ManageWorkflowsModalComponent));
      southConnectorService.importItems.mockReturnValue(throwError(() => new Error('duplicate name')));
      southConnectorService.findById.mockClear();

      await tester.exploreButton.click();
      const error = vi.fn();
      home.prepareForDirectSave.mock.lastCall![7]!([testData.south.itemCommand]).subscribe({ error });

      expect(error).toHaveBeenCalledWith(new Error('duplicate name'));
      expect(southConnectorService.findById).not.toHaveBeenCalled();
      expect(notificationService.success).not.toHaveBeenCalled();
    });

    test('should open the item modal with the item the tables checked in the explore and sync home give', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(discoveryManifest));
      const tester = await createTester();
      const prefilled = { ...testData.south.itemCommand, id: null, name: 'measures_tags' };
      const itemModal = createMock(EditSouthItemModalComponent);
      vi.spyOn(modalService, 'open')
        .mockReturnValueOnce(fakeModal(createMock(ManageWorkflowsModalComponent), Promise.resolve({ kind: 'item', command: prefilled })))
        .mockReturnValueOnce(fakeModal(itemModal, new Promise(() => undefined)));

      await tester.exploreButton.click();

      await vi.waitFor(() =>
        expect(itemModal.prepareForCreation).toHaveBeenCalledWith(
          southConnector.items,
          scanModes,
          [],
          expect.anything(),
          discoveryManifest,
          'southId1',
          expect.objectContaining({ id: 'southId1' }),
          null,
          prefilled
        )
      );
      expect(southConnectorService.importItems).not.toHaveBeenCalled();
    });

    test('should open the audit history of the south connector and of its items', async () => {
      const tester = await createTester();
      const auditModal = mockModal(createMock(AuditHistoryModalComponent));
      const open = vi.spyOn(modalService, 'open');

      await tester.auditButton.click();
      expect(open).toHaveBeenCalledWith(AuditHistoryModalComponent, { size: 'xl' });
      expect(auditModal.prepare).toHaveBeenCalledWith('south_connector', 'southId1');

      await tester.itemAction(0, 'Audit trail');
      expect(auditModal.prepare).toHaveBeenLastCalledWith('south_item', 'itemB');
    });
  });

  describe('items', () => {
    test('should display the items', async () => {
      const tester = await createTester();

      await tester.expectItems('item b', 'item a', 'item c');
      await expect.element(tester.itemsTitle).toMatchTextContent('Items(3)');
      await expect.element(tester.row(0)).toMatchTextContent('Enabled');
      await expect.element(tester.row(0)).toMatchTextContent(/None\s*\(scanMode1\)/);
      await expect.element(tester.row(1)).toMatchTextContent('Disabled');
      await expect.element(tester.row(2)).toMatchTextContent(/Group A\s*\(scanMode2\)/);
      await expect.element(tester.pagination).not.toBeVisible();
    });

    test('should display a caption when there is no item', async () => {
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, items: [] }));
      const tester = await createTester();

      await expect.element(tester.noItems).toBeVisible();
      await expect.element(tester.deleteAllButton).toBeDisabled();
    });

    test('should display the schedule details of an item in a tooltip', async () => {
      const tester = await createTester();

      await tester.row(2).getByCss('td:nth-child(4) > span').hover();

      const tooltip = page.getByCss('.schedule-tooltip');
      await expect.element(tooltip).toMatchTextContent('Group: Group A');
      await expect.element(tooltip).toMatchTextContent('Schedule: scanMode2');
      await expect.element(tooltip).toMatchTextContent('Max read interval: 3600s');
    });

    test('should filter the items', async () => {
      const tester = await createTester();

      await tester.search.fill('ITEM A');
      await tester.expectItems('item a');
      await tester.search.fill('');

      await tester.selectGroup('No group');
      await tester.expectItems('item b', 'item a');
      await tester.selectGroup('Group A');
      await tester.expectItems('item c');
      await tester.selectGroup('All items');

      await tester.scanModeFilter.selectOptions('scanMode2');
      // item c has no scan mode of its own, but its group has this one
      await tester.expectItems('item a', 'item c');
      await tester.scanModeFilter.selectOptions('All schedules');

      await tester.statusFilter.selectOptions('Disabled');
      await tester.expectItems('item a');
      await tester.statusFilter.selectOptions('Enabled');
      await tester.expectItems('item b', 'item c');

      await tester.search.fill('unknown');
      await expect.element(tester.noMatch).toBeVisible();
      await expect.element(tester.itemsTitle).not.toMatchTextContent('(');
    });

    test.each([
      { column: 'Name', ascending: ['item a', 'item b', 'item c'], descending: ['item c', 'item b', 'item a'] },
      { column: 'Status', ascending: ['item a', 'item b', 'item c'], descending: ['item b', 'item c', 'item a'] },
      { column: 'Group (Schedule)', ascending: ['item b', 'item a', 'item c'], descending: ['item c', 'item b', 'item a'] }
    ] as const)('should sort the items by $column', async ({ column, ascending, descending }) => {
      const tester = await createTester();
      await tester.expectItems('item b', 'item a', 'item c');
      // move the pointer off the rows: the schedule tooltip of a hovered row would cover the header
      await tester.itemsTitle.hover();

      await tester.sortBy(column).click();
      await tester.expectItems(...ascending);
      await expect.element(tester.sortBy(column).getByCss('.fa-sort-up')).toBeInTheDocument();

      await tester.sortBy(column).click();
      await tester.expectItems(...descending);
      await expect.element(tester.sortBy(column).getByCss('.fa-sort-down')).toBeInTheDocument();
    });

    test('should paginate the items and go back to the first page when filtering', async () => {
      const items = Array.from({ length: 25 }, (_, index) => buildItem(`item${index}`, `item ${String(index).padStart(2, '0')}`));
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, items }));
      const tester = await createTester();
      await expect.element(tester.rows).toHaveLength(20);

      await tester.pagination.getByRole('link', { name: '2' }).click();
      await expect.element(tester.rows).toHaveLength(5);
      await expect.element(tester.itemNames.nth(0)).toHaveTextContent('item 20');

      await tester.search.fill('item 1');
      await tester.expectItems(...Array.from({ length: 10 }, (_, index) => `item 1${index}`));
    });

    test('should create an item, with the transformers attached to norths along with it', async () => {
      const tester = await createTester();
      const command: SouthConnectorItemCommandDTO = {
        ...testData.south.itemCommand,
        northTransformers: [{ northId: 'northId1', scope: 'item', transformerId: 'transformerId2', options: {} }]
      };
      const editModal = mockModal(createMock(EditSouthItemModalComponent), command);
      const open = vi.spyOn(modalService, 'open');
      southConnectorService.createItem.mockReturnValue(of(buildItem('newSouthItemId', 'New South Item')));
      const updatedSouth: SouthConnectorFolderScannerDTO = {
        ...southConnector,
        items: [...southConnector.items, buildItem('new', 'item d')]
      };
      southConnectorService.findById.mockReturnValue(of(updatedSouth));

      await tester.addItemButton.click();

      expect(open).toHaveBeenCalledWith(EditSouthItemModalComponent, { size: 'xl', beforeDismiss: expect.any(Function) });
      expect(editModal.prepareForCreation).toHaveBeenCalledWith(
        southConnector.items,
        scanModes,
        [],
        expect.anything(),
        manifest,
        'southId1',
        expect.objectContaining({ id: 'southId1', configurationWorkflows: [] }),
        null,
        null
      );
      expect(southConnectorService.createItem).toHaveBeenCalledWith('southId1', command);
      expect(notificationService.success).toHaveBeenCalledWith('south.items.created');
      await tester.expectItems('item b', 'item a', 'item c', 'item d');
      expect(open).toHaveBeenCalledTimes(1);

      // the modal is asked before being dismissed
      editModal.canDismiss.mockReturnValue(of(false));
      await expect(open.mock.lastCall![1]!.beforeDismiss!()).resolves.toBe(false);
    });

    test('should create items in a row, each one starting from the one saved before', async () => {
      const tester = await createTester();
      const firstCommand: SouthConnectorItemCommandDTO = { ...testData.south.itemCommand, name: 'item d' };
      const nextCommand: SouthConnectorItemCommandDTO = { ...testData.south.itemCommand, name: 'item e' };
      const firstModal = createMock(EditSouthItemModalComponent, { addAnother: true });
      const nextModal = createMock(EditSouthItemModalComponent, { addAnother: false });
      const open = vi
        .spyOn(modalService, 'open')
        .mockReturnValueOnce(fakeModal(firstModal, Promise.resolve(firstCommand)))
        .mockReturnValueOnce(fakeModal(nextModal, Promise.resolve(nextCommand)));
      southConnectorService.createItem.mockReturnValue(of(buildItem('new', 'item d')));
      const southWithFirstItem: SouthConnectorFolderScannerDTO = {
        ...southConnector,
        items: [...southConnector.items, buildItem('d', 'item d')]
      };
      southConnectorService.findById.mockReturnValue(of(southWithFirstItem));

      await tester.addItemButton.click();

      await vi.waitFor(() => expect(southConnectorService.createItem).toHaveBeenCalledTimes(2));
      // the next item is checked against the connector reloaded with the first one
      expect(nextModal.prepareForCreation).toHaveBeenCalledWith(
        southWithFirstItem.items,
        scanModes,
        [],
        expect.anything(),
        manifest,
        'southId1',
        expect.objectContaining({ id: 'southId1' }),
        firstCommand,
        null
      );
      expect(southConnectorService.createItem).toHaveBeenNthCalledWith(1, 'southId1', firstCommand);
      expect(southConnectorService.createItem).toHaveBeenNthCalledWith(2, 'southId1', nextCommand);
      // the last one was saved with the main action: no other item
      expect(open).toHaveBeenCalledTimes(2);
    });

    test('should edit an item', async () => {
      const tester = await createTester();
      const command: SouthConnectorItemCommandDTO = {
        ...testData.south.itemCommand,
        id: 'itemA',
        name: 'item a renamed',
        northTransformers: [{ northId: 'northId1', scope: 'group', transformerId: 'transformerId2', options: {} }]
      };
      const editModal = mockModal(createMock(EditSouthItemModalComponent), command);
      const open = vi.spyOn(modalService, 'open');
      southConnectorService.updateItem.mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(
        of({ ...southConnector, items: [itemB, { ...itemA, name: 'item a renamed' }, itemC] })
      );

      await tester.itemAction(1, 'Edit');

      expect(editModal.prepareForEdition).toHaveBeenCalledWith(
        southConnector.items,
        scanModes,
        [],
        expect.anything(),
        manifest,
        itemA,
        'southId1',
        expect.objectContaining({ id: 'southId1' }),
        1
      );
      expect(southConnectorService.updateItem).toHaveBeenCalledWith('southId1', 'itemA', command);
      expect(notificationService.success).toHaveBeenCalledWith('south.items.updated');
      await tester.expectItems('item b', 'item a renamed', 'item c');

      editModal.canDismiss.mockReturnValue(true);
      expect(open.mock.lastCall![1]!.beforeDismiss!()).toBe(true);
    });

    test('should duplicate an item', async () => {
      const tester = await createTester();
      const command = { ...testData.south.itemCommand, id: '', name: 'item a copy' };
      const editModal = mockModal(createMock(EditSouthItemModalComponent), command);
      const open = vi.spyOn(modalService, 'open');
      southConnectorService.createItem.mockReturnValue(of(buildItem('copy', 'item a copy')));

      await tester.itemAction(1, 'Duplicate');

      expect(open).toHaveBeenCalledWith(EditSouthItemModalComponent, { size: 'xl', backdrop: 'static' });
      expect(editModal.prepareForCopy).toHaveBeenCalledWith(
        southConnector.items,
        scanModes,
        [],
        expect.anything(),
        manifest,
        itemA,
        'southId1',
        expect.objectContaining({ id: 'southId1' })
      );
      expect(southConnectorService.createItem).toHaveBeenCalledWith('southId1', { ...command, id: null });
      expect(notificationService.success).toHaveBeenCalledWith('south.items.created');
    });

    test('should delete an item', async () => {
      const tester = await createTester();
      southConnectorService.deleteItem.mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, items: [itemB, itemC] }));

      await tester.itemAction(1, 'Delete…');

      expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'south.items.confirm-deletion', danger: true });
      expect(southConnectorService.deleteItem).toHaveBeenCalledWith('southId1', 'itemA');
      expect(notificationService.success).toHaveBeenCalledWith('south.items.deleted');
      await tester.expectItems('item b', 'item c');
    });

    test('should delete all the items', async () => {
      const tester = await createTester();
      southConnectorService.deleteAllItems.mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, items: [] }));

      await tester.itemsMenu.click();

      await tester.deleteAllButton.click();

      expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'south.items.confirm-delete-all', danger: true });
      expect(southConnectorService.deleteAllItems).toHaveBeenCalledWith('southId1');
      expect(notificationService.success).toHaveBeenCalledWith('south.items.all-deleted');
      await expect.element(tester.noItems).toBeVisible();
    });

    test('should view an item', async () => {
      const tester = await createTester();
      const viewModal = createMock(ViewSouthItemModalComponent);
      modalService.mockDismissedModal(viewModal);
      const response: SouthItemLastValueResponse = { itemLastValue: null, groupLastValue: null };
      southConnectorService.getItemLastValue.mockReturnValue(of(response));

      await tester.itemAction(2, 'View and test');

      expect(viewModal.prepare).toHaveBeenCalledWith(itemC, southConnector, manifest, scanModes, []);
      expect(southConnectorService.getItemLastValue).toHaveBeenCalledWith('southId1', 'itemC');
      expect(viewModal.setData).toHaveBeenCalledWith(response);
    });

    test('should display the error when the cache of an item cannot be fetched', async () => {
      const tester = await createTester();
      const viewModal = createMock(ViewSouthItemModalComponent);
      modalService.mockDismissedModal(viewModal);
      southConnectorService.getItemLastValue.mockReturnValue(throwError(() => new Error('boom')));

      await tester.itemAction(0, 'View and test');

      expect(viewModal.prepare).toHaveBeenCalledWith(itemB, southConnector, manifest, scanModes, []);
      expect(viewModal.setError).toHaveBeenCalledWith('boom');
    });

    test('should edit an item from its view', async () => {
      const tester = await createTester();
      const viewModal = mockModal(createMock(ViewSouthItemModalComponent));
      const editModal = createMock(EditSouthItemModalComponent);
      // the edit modal opens once the view modal is closed
      viewModal.prepare.mockImplementation(() => modalService.mockDismissedModal(editModal));
      southConnectorService.getItemLastValue.mockReturnValue(of({ itemLastValue: null, groupLastValue: null }));

      await tester.itemAction(1, 'View and test');

      expect(editModal.prepareForEdition).toHaveBeenCalledWith(
        southConnector.items,
        scanModes,
        [],
        expect.anything(),
        manifest,
        itemA,
        'southId1',
        expect.objectContaining({ id: 'southId1' }),
        1
      );
    });

    test('should export the items', async () => {
      const tester = await createTester();
      const exportModal = mockModal(createMock(ExportItemModalComponent), { filename: 'items', delimiter: ';' });
      southConnectorService.exportItems.mockReturnValue(of(undefined));

      await tester.itemsMenu.click();

      await tester.exportButton.click();

      expect(exportModal.prepare).toHaveBeenCalledWith('South 1');
      expect(southConnectorService.exportItems).toHaveBeenCalledWith('southId1', 'items', ';');
    });

    test('should not export the items when the export modal is closed without response', async () => {
      const tester = await createTester();
      mockModal(createMock(ExportItemModalComponent));

      await tester.itemsMenu.click();

      await tester.exportButton.click();

      expect(southConnectorService.exportItems).not.toHaveBeenCalled();
    });

    test('should import items', async () => {
      const tester = await createTester();
      const command = testData.south.itemCommand;
      const importModal = mockModal(createMock(ImportSouthItemsModalComponent), { items: [command], eraseExisting: true });
      southConnectorService.importItems.mockReturnValue(of(undefined));
      southConnectorService.checkImportItems.mockReturnValue(of({ items: [{ ...itemC, settings: command.settings }], errors: [] }));

      await tester.itemsMenu.click();

      await tester.importButton.click();

      expect(importModal.prepare).toHaveBeenCalledWith(
        manifest,
        expect.arrayContaining(['name', 'enabled', 'scanMode']),
        expect.arrayContaining(['description', 'group', 'recoveryStrategy']),
        [],
        false,
        true,
        expect.any(Function)
      );
      expect(southConnectorService.importItems).toHaveBeenCalledWith('southId1', [command], true);
      expect(notificationService.success).toHaveBeenCalledWith('south.items.import.imported');

      // the check function given to the modal converts the checked items into commands
      const checkFn = importModal.prepare.mock.lastCall![6];
      const file = new File([''], 'items.csv');
      const checked = await firstValueFrom(checkFn(file, ';', false));
      expect(southConnectorService.checkImportItems).toHaveBeenCalledWith(
        'folder-scanner',
        southConnector.items,
        [groupA.standardSettings.name],
        file,
        ';',
        false
      );
      expect(checked.items[0]).toEqual(
        expect.objectContaining({ id: 'itemC', scanModeId: itemC.scanMode!.id, groupId: 'groupA', groupName: 'Group A' })
      );
    });

    test('should give the existing topics to the import modal of an MQTT connector', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of({ ...manifest, id: 'mqtt' }));
      const mqttSouth: SouthConnectorMQTTDTO = {
        ...southConnector,
        type: 'mqtt',
        settings: {
          url: 'mqtt://localhost:1883',
          qos: '1',
          authentication: { type: 'none' },
          certificateValidation: 'standard',
          trustedCertificateId: null,
          reconnectPeriod: 1000,
          connectTimeout: 1000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 1000
        },
        items: [
          { ...buildItem('item1', 'item 1'), settings: { topic: 'a/b' } },
          { ...buildItem('item2', 'item 2'), settings: { topic: ' ' } }
        ]
      };
      southConnectorService.findById.mockReturnValue(of(mqttSouth));
      const tester = await createTester();
      const importModal = mockModal(createMock(ImportSouthItemsModalComponent));

      await tester.itemsMenu.click();

      await tester.importButton.click();

      expect(importModal.prepare).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'mqtt' }),
        expect.any(Array),
        expect.any(Array),
        ['a/b'],
        true,
        true,
        expect.any(Function)
      );
      expect(southConnectorService.importItems).not.toHaveBeenCalled();
    });
  });

  describe('kept in the URL', () => {
    function queryParams() {
      const router = TestBed.inject(Router);
      return router.parseUrl(router.url).queryParams;
    }

    test('should filter the items with the filters of the URL', async () => {
      await TestBed.inject(Router).navigateByUrl(`/?itemsGroup=none&itemsScanMode=${scanModes[1].id}&itemsSort=name:desc`);
      const tester = await createTester();

      await tester.expectItems('item a');
      await expect.element(tester.selectedGroup).toHaveTextContent('No group');
      await expect.element(tester.scanModeFilter).toHaveDisplayValue(scanModes[1].name);
      await expect.element(tester.items.getByCss('.filter-count')).toHaveTextContent('1 of 3');
    });

    test('should ignore a group or a schedule of the URL that does not exist, and remove it from the URL', async () => {
      await TestBed.inject(Router).navigateByUrl('/?itemsGroup=deleted&itemsScanMode=deleted&itemsSearch=item');
      const tester = await createTester();

      await tester.expectItems('item b', 'item a', 'item c');
      await expect.element(tester.selectedGroup).toHaveTextContent('All items');
      await expect.element(tester.scanModeFilter).toHaveDisplayValue('All schedules');
      await vi.waitFor(() => expect(queryParams()).toEqual({ itemsSearch: 'item' }));
    });

    test('should keep the filters of the items in the URL, apart from the ones of the logs', async () => {
      await TestBed.inject(Router).navigateByUrl('/?logsLevels=error');
      const tester = await createTester();

      await tester.selectGroup('Group A');
      await tester.search.fill('item');
      await vi.waitFor(() => expect(queryParams()).toEqual({ itemsGroup: 'groupA', itemsSearch: 'item', logsLevels: 'error' }));
      await tester.expectItems('item c');

      await tester.items.getByRole('button', { name: 'Reset filters' }).click();

      await vi.waitFor(() => expect(queryParams()).toEqual({ logsLevels: 'error' }));
      await tester.expectItems('item b', 'item a', 'item c');
      await expect.element(tester.selectedGroup).toHaveTextContent('All items');
    });

    test('should keep the item viewed in the URL', async () => {
      const tester = await createTester();
      const viewModalResult = new Subject<void>();
      modalService.mockOpenModal(createMock(ViewSouthItemModalComponent), viewModalResult);
      southConnectorService.getItemLastValue.mockReturnValue(of({ itemLastValue: null, groupLastValue: null }));

      await tester.itemAction(1, 'View and test');
      await vi.waitFor(() => expect(queryParams()).toEqual({ item: 'itemA' }));

      viewModalResult.complete();
      await vi.waitFor(() => expect(queryParams()).toEqual({}));
    });

    test('should view the item of the URL', async () => {
      const viewModal = createMock(ViewSouthItemModalComponent);
      modalService.mockDismissedModal(viewModal);
      southConnectorService.getItemLastValue.mockReturnValue(of({ itemLastValue: null, groupLastValue: null }));
      await TestBed.inject(Router).navigateByUrl('/?item=itemC');

      await createTester();

      await vi.waitFor(() => expect(viewModal.prepare).toHaveBeenCalledWith(itemC, southConnector, manifest, scanModes, []));
      // dismissed
      await vi.waitFor(() => expect(queryParams()).toEqual({}));
    });

    test('should view the item of the URL once the schedules it refers to are loaded', async () => {
      const loadedScanModes = new Subject<typeof scanModes>();
      scanModeService.list.mockReturnValue(loadedScanModes);
      const viewModal = createMock(ViewSouthItemModalComponent);
      modalService.mockDismissedModal(viewModal);
      southConnectorService.getItemLastValue.mockReturnValue(of({ itemLastValue: null, groupLastValue: null }));
      await TestBed.inject(Router).navigateByUrl('/?item=itemC');

      await createTester();
      expect(viewModal.prepare).not.toHaveBeenCalled();
      loadedScanModes.next(scanModes);

      await vi.waitFor(() => expect(viewModal.prepare).toHaveBeenCalledWith(itemC, southConnector, manifest, scanModes, []));
    });

    test('should view the item of a link followed while the page is displayed', async () => {
      const tester = await createTester();
      const viewModal = createMock(ViewSouthItemModalComponent);
      modalService.mockDismissedModal(viewModal);
      southConnectorService.getItemLastValue.mockReturnValue(of({ itemLastValue: null, groupLastValue: null }));

      await TestBed.inject(Router).navigateByUrl('/?item=itemA');

      await vi.waitFor(() => expect(viewModal.prepare).toHaveBeenCalledWith(itemA, southConnector, manifest, scanModes, []));
      await expect.element(tester.title).toBeVisible();
    });

    test('should keep the filters of the items once an item is created or edited', async () => {
      await TestBed.inject(Router).navigateByUrl('/?itemsSearch=item&itemsStatus=enabled&itemsGroup=none&itemsSort=name:desc');
      const tester = await createTester();
      await tester.expectItems('item b');
      mockModal(createMock(EditSouthItemModalComponent), { ...testData.south.itemCommand, id: 'itemB', name: 'item b renamed' });
      southConnectorService.updateItem.mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(
        of({ ...southConnector, items: [{ ...itemB, name: 'item b renamed' }, itemA, itemC, buildItem('itemD', 'item d')] })
      );

      await tester.itemAction(0, 'Edit');

      await tester.expectItems('item d', 'item b renamed');
      await expect.element(tester.search).toHaveValue('item');
      await expect.element(tester.statusFilter).toHaveDisplayValue('Enabled');
      await expect.element(tester.selectedGroup).toHaveTextContent('No group');
      expect(queryParams()).toEqual({ itemsSearch: 'item', itemsStatus: 'enabled', itemsGroup: 'none', itemsSort: 'name:desc' });

      mockModal(createMock(EditSouthItemModalComponent), testData.south.itemCommand);
      southConnectorService.createItem.mockReturnValue(of(buildItem('itemE', 'item e')));
      southConnectorService.findById.mockReturnValue(
        of({ ...southConnector, items: [itemB, itemA, itemC, buildItem('itemD', 'item d'), buildItem('itemE', 'item e')] })
      );

      await tester.addItemButton.click();

      await tester.expectItems('item e', 'item d', 'item b');
      await expect.element(tester.search).toHaveValue('item');
      expect(queryParams()).toEqual({ itemsSearch: 'item', itemsStatus: 'enabled', itemsGroup: 'none', itemsSort: 'name:desc' });
    });

    test('should forget an item of the URL that does not exist', async () => {
      await TestBed.inject(Router).navigateByUrl('/?item=deleted&other=kept');

      await createTester();

      await vi.waitFor(() => expect(queryParams()).toEqual({ other: 'kept' }));
    });

    test('should link to the items and to each tab of the activity', async () => {
      await TestBed.inject(Router).navigateByUrl('/?itemsSearch=item');
      const tester = await createTester();
      const activityLink = tester.activity.getByRole('link', { name: 'Link to this section' });

      await expect
        .element(tester.items.getByRole('link', { name: 'Link to this section' }))
        .toHaveAttribute('href', '/?itemsSearch=item#items');
      await expect.element(activityLink).toHaveAttribute('href', '/?itemsSearch=item#metrics');
      await expect.element(tester.activityTab('History')).toHaveAttribute('href', '/?itemsSearch=item#metrics-history');
      await expect.element(tester.activityTab('Logs')).toHaveAttribute('href', '/?itemsSearch=item#logs');
    });

    test('should show the metrics, their history and the logs one at a time', async () => {
      const tester = await createTester();

      await expect.element(tester.activityTab('Metrics')).toHaveAttribute('aria-selected', 'true');
      await expect.element(tester.metrics).toBeVisible();
      await expect.element(tester.activity.getByCss('oi-logs')).not.toBeInTheDocument();

      await tester.activityTab('Logs').click();

      await expect.element(tester.activityTab('Logs')).toHaveAttribute('aria-selected', 'true');
      await expect.element(tester.activity.getByCss('oi-logs')).toBeInTheDocument();
      await expect.element(tester.metrics).not.toBeInTheDocument();
      expect(TestBed.inject(Router).url).toBe('/#logs');

      await tester.activityTab('History').click();

      await expect.element(tester.activity.getByCss('oi-connector-metrics-history')).toBeInTheDocument();
      await expect.element(tester.activity.getByCss('oi-logs')).not.toBeInTheDocument();
    });

    test('should open the tab of the fragment of the URL, and keep it for another section', async () => {
      await TestBed.inject(Router).navigateByUrl('/#logs');
      const tester = await createTester();

      await expect.element(tester.activityTab('Logs')).toHaveAttribute('aria-selected', 'true');

      await TestBed.inject(Router).navigateByUrl('/#items');

      await expect.element(tester.activityTab('Logs')).toHaveAttribute('aria-selected', 'true');
    });
  });

  describe('bulk actions', () => {
    async function selectItems(tester: SouthDetailComponentTester, ...names: Array<string>) {
      for (const name of names) {
        await tester.items.getByRole('checkbox', { name, exact: true }).click();
      }
      await expect.element(tester.bulkActions).toMatchTextContent(new RegExp(`^\\s*${names.length} selected`));
    }

    test('should select and unselect the items', async () => {
      const tester = await createTester();
      await expect.element(tester.bulkActions).not.toBeInTheDocument();

      await tester.items.getByRole('checkbox', { name: 'item a' }).click();
      await expect.element(tester.bulkActions).toMatchTextContent(/^\s*1 selected/);
      await tester.items.getByRole('checkbox', { name: 'item a' }).click();
      await expect.element(tester.bulkActions).not.toBeInTheDocument();

      await tester.selectAllCheckbox.click();
      await expect.element(tester.bulkActions).toMatchTextContent(/^\s*3 selected/);
      await expect.element(tester.items.getByRole('checkbox', { name: 'item c' })).toBeChecked();

      await tester.selectAllCheckbox.click();
      await expect.element(tester.bulkActions).not.toBeInTheDocument();
      await expect.element(tester.items.getByRole('checkbox', { name: 'item c' })).not.toBeChecked();
    });

    test.each([
      { action: 'Enable', method: 'enableItems', message: 'south.items.enabled-multiple' },
      { action: 'Disable', method: 'disableItems', message: 'south.items.disabled-multiple' }
    ] as const)('should $action the selected items', async ({ action, method, message }) => {
      const tester = await createTester();
      southConnectorService[method].mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(
        of({ ...southConnector, items: [itemB, { ...itemA, name: 'item a reloaded' }, itemC] })
      );
      await selectItems(tester, 'item a', 'item c');

      await tester.massAction(action).click();

      expect(southConnectorService[method]).toHaveBeenCalledWith('southId1', ['itemA', 'itemC']);
      expect(notificationService.success).toHaveBeenCalledWith(message, { count: '2' });
      await tester.expectItems('item b', 'item a reloaded', 'item c');
      await expect.element(tester.bulkActions).not.toBeInTheDocument();
    });

    test('should delete the selected items', async () => {
      const tester = await createTester();
      southConnectorService.deleteItems.mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, items: [itemB] }));
      await selectItems(tester, 'item a', 'item c');

      await tester.massAction('Delete').click();

      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'south.items.delete-multiple-message',
        danger: true,
        interpolateParams: { count: '2' }
      });
      expect(southConnectorService.deleteItems).toHaveBeenCalledWith('southId1', ['itemA', 'itemC']);
      expect(notificationService.success).toHaveBeenCalledWith('south.items.deleted-multiple', { count: '2' });
      await tester.expectItems('item b');
    });

    test('should move the selected items to a group', async () => {
      const tester = await createTester();
      const selectGroupModal = mockModal(createMock(SelectGroupModalComponent), 'groupA');
      southConnectorService.moveItemsToGroup.mockReturnValue(of(undefined));
      await selectItems(tester, 'item b');

      await tester.massAction('Move to group').click();

      expect(selectGroupModal.prepare).toHaveBeenCalledWith(expect.anything(), scanModes, manifest);
      expect(selectGroupModal.prepare.mock.lastCall![0].list()).toEqual([groupA]);
      expect(southConnectorService.moveItemsToGroup).toHaveBeenCalledWith('southId1', ['itemB'], 'groupA');
      expect(notificationService.success).toHaveBeenCalledWith('south.items.moved-to-group', { count: '1' });
    });
  });

  describe('groups and workflows', () => {
    /** Opens the group modal from the groups beside the items, to edit a group or create one; closed with `command`, or dismissed */
    async function openGroupModal(tester: SouthDetailComponentTester, command: SaveGroupCommand | null, groupName?: string) {
      const groupModal = createMock(EditSouthItemGroupModalComponent);
      if (command) {
        modalService.mockClosedModal(groupModal, command);
      } else {
        modalService.mockDismissedModal(groupModal);
      }
      const button = groupName ? `Edit the group ${groupName}` : 'New group';
      await tester.groupsRail.getByRole('button', { name: button }).click();
      return groupModal;
    }

    test('should list the groups beside the items, with their item count and schedule', async () => {
      const tester = await createTester();

      await expect.element(tester.groupEntry('All items')).toMatchTextContent(/All items\s*3/);
      await expect.element(tester.groupEntry('No group')).toMatchTextContent(/No group\s*2/);
      await expect.element(tester.groupEntry('Group A')).toMatchTextContent(/Group A\s*1\s*scanMode2/);
      await expect.element(tester.selectedGroup).toHaveTextContent('All items');
    });

    test('should create a group, refresh the connector and show its items', async () => {
      const tester = await createTester();
      const createdGroup = buildSouthItemGroup('groupB', 'Group B');
      southConnectorService.createGroup.mockReturnValue(of(createdGroup));
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, groups: [groupA, createdGroup] }));
      const command = buildSouthItemGroupCommand(null, 'Group B');

      const groupModal = await openGroupModal(tester, { mode: 'create', group: command });

      expect(groupModal.directSave).toBe(true);
      expect(groupModal.prepareForCreation).toHaveBeenCalledWith(scanModes, [groupA], manifest);
      expect(southConnectorService.createGroup).toHaveBeenCalledWith('southId1', command);
      expect(notificationService.success).toHaveBeenCalledWith('south.groups.created');
      await expect.element(tester.selectedGroup).toHaveTextContent('Group B');
      await expect.element(tester.noMatch).toBeInTheDocument();
    });

    test('should edit a group and refresh the items with the server state', async () => {
      const tester = await createTester();
      const renamedGroup = buildSouthItemGroup('groupA', 'Group A renamed', scanModes[1]);
      southConnectorService.updateGroup.mockReturnValue(of(undefined));
      southConnectorService.findById.mockReturnValue(
        of({ ...southConnector, groups: [renamedGroup], items: [itemB, itemA, { ...itemC, group: renamedGroup }] })
      );
      southConnectorService.getGroup.mockReturnValue(of(renamedGroup));
      const command = buildSouthItemGroupCommand('groupA', 'Group A renamed', scanModes[1].id);

      const groupModal = await openGroupModal(tester, { mode: 'edit', group: command }, 'Group A');

      expect(groupModal.prepareForEdition).toHaveBeenCalledWith(scanModes, [groupA], manifest, groupA, 1);
      expect(southConnectorService.updateGroup).toHaveBeenCalledWith('southId1', 'groupA', command);
      expect(southConnectorService.getGroup).toHaveBeenCalledWith('southId1', 'groupA');
      expect(notificationService.success).toHaveBeenCalledWith('south.groups.updated');
      await expect.element(tester.row(2)).toMatchTextContent(/Group A renamed\s*\(scanMode2\)/);
      await expect.element(tester.groupEntry('Group A renamed')).toBeInTheDocument();
    });

    test('should delete a group on the server before refetching, and refresh the items', async () => {
      const tester = await createTester();
      await tester.selectGroup('Group A');
      const groupModal = await openGroupModal(tester, null, 'Group A');
      const callOrder: Array<string> = [];
      southConnectorService.deleteGroup.mockImplementation(() => {
        callOrder.push('delete');
        return of(undefined);
      });
      southConnectorService.findById.mockImplementation(() => {
        callOrder.push('findById');
        return of({ ...southConnector, groups: [], items: [itemB, itemA, { ...itemC, group: null }] });
      });

      await firstValueFrom(groupModal.deleteGroup!());

      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'south.groups.confirm-deletion',
        danger: true,
        interpolateParams: { name: 'Group A' }
      });
      expect(callOrder).toEqual(['delete', 'findById']);
      expect(southConnectorService.deleteGroup).toHaveBeenCalledWith('southId1', 'groupA');
      expect(notificationService.success).toHaveBeenCalledWith('south.groups.deleted');
      await expect.element(tester.groupEntry('Group A')).not.toBeInTheDocument();
      // the group shown is deleted: all the items are shown
      await expect.element(tester.selectedGroup).toHaveTextContent('All items');
      await expect.element(tester.row(2)).toMatchTextContent(/None\s*\(scanMode1\)/);
    });

    test('should notify when a group cannot be deleted', async () => {
      const tester = await createTester();
      const groupModal = await openGroupModal(tester, null, 'Group A');
      southConnectorService.deleteGroup.mockReturnValue(throwError(() => new Error('in use')));

      await expect(firstValueFrom(groupModal.deleteGroup!())).rejects.toThrow('in use');

      expect(notificationService.error).toHaveBeenCalledWith('south.groups.delete-error', { error: 'in use' });
    });

    test('should count the items synchronisations of a connector with discovery', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(discoveryManifest));
      configurationWorkflowService.list.mockReturnValue(of([buildWorkflow('workflow1', 'Alpha'), buildWorkflow('workflow2', 'Beta')]));
      const tester = await createTester();

      await expect
        .element(tester.synchronisationsInfo)
        .toHaveTextContent('Items synchronisations keeping items in sync with the data source: 2Manage');
      expect(configurationWorkflowService.list).toHaveBeenCalledWith('southId1');
    });

    test('should only explore the data source of a connector without discovery', async () => {
      const tester = await createTester();

      await expect.element(tester.exploreButton).toBeVisible();
      await expect.element(tester.synchronisationsInfo).not.toBeInTheDocument();
      expect(configurationWorkflowService.list).not.toHaveBeenCalled();
    });

    test('should open the manage workflows modal in direct mode and reload the connector after a run', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(discoveryManifest));
      const tester = await createTester();
      const manageWorkflowsModal = mockModal(createMock(ManageWorkflowsModalComponent));
      const open = vi.spyOn(modalService, 'open');

      await tester.manageWorkflows();

      expect(open).toHaveBeenCalledWith(ManageWorkflowsModalComponent, { size: 'xl', backdrop: 'static' });
      expect(manageWorkflowsModal.prepareForDirectSave).toHaveBeenCalledWith(
        'southId1',
        southConnector.settings,
        scanModes,
        discoveryManifest,
        expect.anything(),
        southConnector.items,
        expect.any(Function),
        expect.any(Function)
      );

      southConnectorService.findById.mockReturnValue(
        of({ ...southConnector, items: [...southConnector.items, buildItem('new', 'item d')] })
      );
      const onWorkflowRun = manageWorkflowsModal.prepareForDirectSave.mock.lastCall![6];
      onWorkflowRun!();

      await tester.expectItems('item b', 'item a', 'item c', 'item d');
    });
  });
  describe('server identity', () => {
    const identity = testData.serverTrust.identities.sshHostKey;
    const pending = testData.serverTrust.presented.unknown;
    const { states } = testData.serverTrust;
    /** A connector checking the host key of its server */
    const trustManifest: SouthConnectorManifest = { ...manifest, serverIdentity: 'ssh-host-key' };

    beforeEach(() => {
      southConnectorService.getSouthManifest.mockReturnValue(of(trustManifest));
      southConnectorService.getServerTrust.mockReturnValue(of(states.none));
      southConnectorService.trustServerIdentity.mockReturnValue(of(undefined));
    });

    afterEach(() => vi.useRealTimers());

    test('should poll the trust of the connector in the identity of its server', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const tester = await createTester();
      await vi.advanceTimersByTimeAsync(0);
      // nothing to show: no identity trusted nor refused (e.g. OPC UA without security)
      await expect.element(tester.serverTrustPanel).not.toBeInTheDocument();
      await expect.element(tester.serverNotTrusted).not.toBeInTheDocument();
      expect(southConnectorService.getServerTrust).toHaveBeenCalledTimes(1);
      expect(southConnectorService.getServerTrust).toHaveBeenCalledWith('southId1');

      await vi.advanceTimersByTimeAsync(5000);

      expect(southConnectorService.getServerTrust).toHaveBeenCalledTimes(2);
    });

    test('should not show the identity refused by a stopped connector', async () => {
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, enabled: false }));
      southConnectorService.getServerTrust.mockReturnValue(of(states.changedRefused));
      const tester = await createTester();

      // a sub-section of the settings, the identity trusted folded behind its name
      await expect.element(tester.root.getByCss('#south-settings + oi-server-trust-panel')).toBeInTheDocument();
      await expect.element(tester.serverTrustPanel).not.toMatchTextContent(/added by Admin/);
      await tester.root.getByRole('button', { name: /Identity of the server/ }).click();
      await expect.element(tester.serverTrustPanel).toMatchTextContent(/added by Admin/);
      await expect.element(tester.serverNotTrusted).not.toBeInTheDocument();
      await expect.element(tester.reviewServerIdentityButton).not.toBeInTheDocument();
    });

    test('should review and trust the identity the connector refused', async () => {
      southConnectorService.getServerTrust.mockReturnValue(of(states.unknownRefused));
      const tester = await createTester();
      await expect.element(tester.serverNotTrusted).toHaveTextContent('Server not trusted');
      await expect
        .element(tester.serverTrustPanel)
        .toMatchTextContent('The connector refused to connect: its server presents an identity which is not trusted.');
      const trustModal = mockModal(createMock(ServerTrustModalComponent), 'trust');
      const open = vi.spyOn(modalService, 'open');
      southConnectorService.getServerTrust.mockReturnValue(of(states.trusted));
      southConnectorService.findById.mockClear();

      await tester.reviewServerIdentityButton.click();

      expect(open).toHaveBeenCalledWith(ServerTrustModalComponent, { size: 'lg' });
      expect(trustModal.prepare).toHaveBeenCalledWith('review', pending, null);
      expect(southConnectorService.trustServerIdentity).toHaveBeenCalledWith('southId1', identity.fingerprint);
      expect(notificationService.success).toHaveBeenCalledWith('server-trust.trusted', { name: 'South 1' });
      expect(southConnectorService.findById).toHaveBeenCalledWith('southId1');
      // the trust is read again
      await expect.element(tester.serverNotTrusted).not.toBeInTheDocument();
      await expect.element(tester.serverTrustPanel).toMatchTextContent(/Identity of the server\s*SFTP server/);
    });

    test('should not trust the identity the connector refused when the review is cancelled', async () => {
      southConnectorService.getServerTrust.mockReturnValue(of(states.unknownRefused));
      const tester = await createTester();
      modalService.mockDismissedModal(createMock(ServerTrustModalComponent));

      await tester.reviewServerIdentityButton.click();

      expect(southConnectorService.trustServerIdentity).not.toHaveBeenCalled();
      await expect.element(tester.serverNotTrusted).toBeInTheDocument();
    });

    test('should let the connection test trust the identity of the server', async () => {
      const tester = await createTester();
      const testConnectionModal = mockModal(createMock(TestConnectionResultModalComponent));
      southConnectorService.findById.mockClear();

      await tester.testConnectionButton.click();

      expect(testConnectionModal.allowServerTrust).toHaveBeenCalledWith({ trusted: null, trust: expect.any(Function) });
      expect(testConnectionModal.runTest).toHaveBeenCalledWith('south', 'southId1', southConnector.settings, 'folder-scanner');
      const [options] = testConnectionModal.allowServerTrust.mock.lastCall!;
      await firstValueFrom(options.trust(identity));
      expect(southConnectorService.trustServerIdentity).toHaveBeenCalledWith('southId1', identity.fingerprint);
      expect(notificationService.success).toHaveBeenCalledWith('server-trust.trusted', { name: 'South 1' });
      expect(southConnectorService.findById).toHaveBeenCalledWith('southId1');
    });

    test.each(['trust', 'skip'] as const)('should review the identity the server presents before starting (%s)', async decision => {
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, enabled: false }));
      southConnectorService.retrieveServerIdentity.mockReturnValue(of(pending));
      southConnectorService.start.mockReturnValue(of(undefined));
      const tester = await createTester();
      const trustModal = mockModal(createMock(ServerTrustModalComponent), decision);

      await tester.startButton.click();

      expect(southConnectorService.retrieveServerIdentity).toHaveBeenCalledWith('southId1', southConnector.settings, 'folder-scanner');
      expect(trustModal.prepare).toHaveBeenCalledWith('start', pending, null);
      expect(southConnectorService.start).toHaveBeenCalledWith('southId1');
      expect(notificationService.success).toHaveBeenCalledWith('south.started', { name: 'South 1' });
      if (decision === 'trust') {
        expect(southConnectorService.trustServerIdentity).toHaveBeenCalledWith('southId1', identity.fingerprint);
        // trusted before the connector starts
        expect(southConnectorService.trustServerIdentity.mock.invocationCallOrder[0]).toBeLessThan(
          southConnectorService.start.mock.invocationCallOrder[0]
        );
      } else {
        expect(southConnectorService.trustServerIdentity).not.toHaveBeenCalled();
      }
    });

    test('should not start the connector when the review of the identity the server presents is cancelled', async () => {
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, enabled: false }));
      southConnectorService.retrieveServerIdentity.mockReturnValue(of(pending));
      const tester = await createTester();
      modalService.mockDismissedModal(createMock(ServerTrustModalComponent));

      await tester.startButton.click();

      expect(southConnectorService.start).not.toHaveBeenCalled();
      expect(southConnectorService.trustServerIdentity).not.toHaveBeenCalled();
      await expect.element(tester.startButton).toBeVisible();
    });

    test.each([
      { server: 'presents a trusted identity', presented$: of<PresentedServerIdentity | null>(testData.serverTrust.presented.trusted) },
      { server: 'cannot be reached', presented$: throwError(() => new Error('unreachable')) }
    ])('should start the connector without review when the server $server', async ({ presented$ }) => {
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, enabled: false }));
      southConnectorService.retrieveServerIdentity.mockReturnValue(presented$);
      southConnectorService.start.mockReturnValue(of(undefined));
      const tester = await createTester();
      const open = vi.spyOn(modalService, 'open');

      await tester.startButton.click();

      expect(open).not.toHaveBeenCalled();
      expect(southConnectorService.start).toHaveBeenCalledWith('southId1');
    });

    test('should not check the identity of the server of a connector which does not', async () => {
      southConnectorService.getSouthManifest.mockReturnValue(of(manifest));
      southConnectorService.findById.mockReturnValue(of({ ...southConnector, enabled: false }));
      southConnectorService.start.mockReturnValue(of(undefined));
      const tester = await createTester();
      await expect.element(tester.metrics).toBeVisible();
      const testConnectionModal = mockModal(createMock(TestConnectionResultModalComponent));

      await tester.testConnectionButton.click();
      await tester.startButton.click();

      expect(southConnectorService.getServerTrust).not.toHaveBeenCalled();
      await expect.element(tester.serverTrustPanel).not.toBeInTheDocument();
      expect(testConnectionModal.allowServerTrust).not.toHaveBeenCalled();
      expect(southConnectorService.retrieveServerIdentity).not.toHaveBeenCalled();
      expect(southConnectorService.start).toHaveBeenCalledWith('southId1');
    });
  });
});

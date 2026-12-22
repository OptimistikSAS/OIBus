import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { HistoryQueryItemCommandDTO } from '@oibus/shared/api/history-query.model';
import { HistoryTransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { NorthConnectorManifest, NorthType } from '@oibus/shared/connector/north-manifest.model';
import { SouthConnectorManifest, SouthType } from '@oibus/shared/connector/south-manifest.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { HistoryQueryService } from '../../services/history-query.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { ScanModeService } from '../../services/scan-mode.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { TransformerService } from '../../services/transformer.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { ExportItemModalComponent } from '../../shared/export-item-modal/export-item-modal.component';
import { chooseSelectOrCreateEntry } from '../../shared/form/select-or-create/select-or-create.testing';
import { fakeModal, MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { FormServerTrustService } from '../../shared/server-trust/form-server-trust.service';
import { TestConnectionResultModalComponent } from '../../shared/test-connection-result-modal/test-connection-result-modal.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { WindowService } from '../../shared/window.service';
import EditWorkflowModalComponent from '../../south/south-workflows/edit-workflow-modal/edit-workflow-modal.component';
import { ExploreWizardResult } from '../../south/south-workflows/edit-workflow-modal/explore-wizard';
import { EditHistoryQueryItemModalComponent } from '../history-query-items/edit-history-query-item-modal/edit-history-query-item-modal.component';
import { ImportHistoryQueryItemsModalComponent } from '../history-query-items/import-history-query-items-modal/import-history-query-items-modal.component';
import { HistoryQueryTransformersComponent } from '../history-query-transformers/history-query-transformers.component';
import { ResetCacheHistoryQueryModalComponent } from '../reset-cache-history-query-modal/reset-cache-history-query-modal.component';
import {
  EditHistoryQueryComponent,
  HISTORY_QUERY_EDITION,
  HISTORY_QUERY_STEPS,
  HistoryQueryEdition,
  HistoryQueryStep
} from './edit-history-query.component';

class EditHistoryQueryComponentTester {
  readonly fixture = TestBed.createComponent(EditHistoryQueryComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 4 });
  readonly name = this.root.getByLabelText('Name', { exact: true });
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly items = this.root.getByCss('tr.south-item');
  readonly exploreButton = this.root.getByRole('button', { name: 'Explore' });
  readonly testNorthButton = this.root.getByCss('#test-connection-north');
  readonly testSouthButton = this.root.getByCss('#test-connection-south');
  readonly addItemButton = this.root.getByRole('button', { name: 'Add', exact: true });
  /** The menu of the actions on all the items: managing their groups, importing, exporting and deleting them */
  readonly itemsMenu = this.root.getByCss('#items-menu');
  readonly exportButton = this.root.getByCss('#export-items');
  readonly importButton = this.root.getByCss('#import-button');
  readonly deleteAllButton = this.root.getByCss('#delete-all');
  readonly searchItems = this.root.getByCss('oi-item-table').getByRole('textbox', { name: 'Search' });
  readonly statusFilter = this.root.getByRole('combobox', { name: 'Status' });
  readonly selectAllCheckbox = this.root.getByRole('checkbox', { name: 'Select all the items shown' });
  /** The bar of the actions on the selected items, shown once some are selected */
  readonly bulkActions = this.root.getByRole('toolbar', { name: 'Actions on the selected items' });
  readonly component = this.fixture.componentInstance;
  readonly description = this.root.getByLabelText('Description', { exact: true });
  readonly schedule = this.root.getByLabelText('Schedule');
  readonly nextButton = this.root.getByRole('button', { name: 'Next' });
  readonly addTransformerButton = this.root.getByRole('button', { name: 'Add a transformer for some items' });

  /** The card of a connector type in the connectors step, by the name it starts with */
  connectorType(side: 'south' | 'north', name: string) {
    return this.root.getByCss(`#${side}-connector`).getByRole('button', { name: new RegExp(`^${name}`) });
  }
  readonly reviewErrors = this.root.getByCss('#review-errors');
  readonly reviewChanges = this.root.getByCss('#review-changes');
  readonly itemChanges = this.root.getByCss('#item-changes');
  readonly generalSummary = this.root.getByCss('#general-summary');

  step(step: HistoryQueryStep) {
    return this.root.getByCss(`#history-query-step-${step}`);
  }

  async goTo(step: HistoryQueryStep) {
    await this.step(step).click();
  }

  itemName(index: number) {
    return this.items.nth(index).getByRole('cell').nth(2);
  }

  itemStatus(index: number) {
    return this.items.nth(index).getByRole('cell').nth(1);
  }

  /** Edits an item with the button of its row, or runs one of the actions of its menu */
  async itemAction(index: number, action: 'Edit' | 'Duplicate' | 'Delete…') {
    if (action === 'Edit') {
      await this.items.nth(index).getByCss('.edit-item').click();
      return;
    }
    await this.items.nth(index).getByCss('.item-menu').click();
    // the menu is rendered in the body, out of the table
    await page.getByCss('.dropdown-menu.show').getByRole('button', { name: action }).click();
  }

  bulkAction(action: 'Enable' | 'Disable' | 'Delete') {
    return this.bulkActions.getByRole('button', { name: action, exact: true });
  }

  async expectItemNames(...names: Array<string>) {
    await expect.element(this.items).toHaveLength(names.length);
    for (const [index, name] of names.entries()) {
      await expect.element(this.itemName(index)).toHaveTextContent(name);
    }
  }
}

const savedQuery = testData.historyQueries.list[0];
const historyModes = { subscription: false, lastPoint: false, lastFile: false, history: true };
const southTypes: Array<SouthType> = [{ id: 'mssql', category: 'database', modes: historyModes }];
const northTypes: Array<NorthType> = [
  { id: 'console', category: 'debug', types: ['file'] },
  { id: 'file-writer', category: 'file', types: ['file'] }
];
/** Manifests of connectors checking the identity of their server, with the setting telling which server */
const southManifestWithServerIdentity: SouthConnectorManifest = {
  ...testData.south.manifest,
  serverIdentity: 'x509',
  settings: {
    ...testData.south.manifest.settings,
    attributes: [
      {
        type: 'string',
        key: 'url',
        translationKey: 'configuration.oibus.manifest.south.opcua.url',
        defaultValue: null,
        validators: [],
        displayProperties: { row: 0, columns: 4, displayInViewMode: true }
      }
    ]
  }
};
const northManifestWithServerIdentity: NorthConnectorManifest = {
  ...testData.north.manifest,
  serverIdentity: 'ssh-host-key',
  settings: {
    ...testData.north.manifest.settings,
    attributes: [
      {
        type: 'string',
        key: 'host',
        translationKey: 'configuration.oibus.manifest.north.sftp.host',
        defaultValue: null,
        validators: [],
        displayProperties: { row: 0, columns: 4, displayInViewMode: true }
      }
    ]
  }
};
const identity = testData.serverTrust.identities.sshHostKey;
const newItem: HistoryQueryItemCommandDTO = { ...testData.historyQueries.itemCommand, id: '', name: 'new item' };

describe('EditHistoryQueryComponent', () => {
  let historyQueryService: MockObject<HistoryQueryService>;
  let northConnectorService: MockObject<NorthConnectorService>;
  let southConnectorService: MockObject<SouthConnectorService>;
  let notificationService: MockObject<NotificationService>;
  let confirmationService: MockObject<ConfirmationService>;
  let unsavedChangesConfirmation: MockObject<UnsavedChangesConfirmationService>;
  let activeModal: MockObject<NgbActiveModal>;

  function configure(edition: HistoryQueryEdition) {
    historyQueryService = createMock(HistoryQueryService);
    northConnectorService = createMock(NorthConnectorService);
    southConnectorService = createMock(SouthConnectorService);
    const scanModeService = createMock(ScanModeService, { created: signal([]) });
    const certificateService = createMock(CertificateService, { created: signal([]) });
    const transformerService = createMock(TransformerService);
    notificationService = createMock(NotificationService);
    confirmationService = createMock(ConfirmationService);
    unsavedChangesConfirmation = createMock(UnsavedChangesConfirmationService);
    activeModal = createMock(NgbActiveModal);

    northConnectorService.getNorthManifest.mockReturnValue(of(testData.north.manifest));
    // the connectors a new history query is created from
    northConnectorService.getNorthTypes.mockReturnValue(of(northTypes));
    northConnectorService.list.mockReturnValue(of([]));
    southConnectorService.getSouthTypes.mockReturnValue(of(southTypes));
    southConnectorService.list.mockReturnValue(of([]));
    southConnectorService.getSouthManifest.mockReturnValue(of(testData.south.manifest));
    scanModeService.list.mockReturnValue(of(testData.scanMode.list));
    certificateService.list.mockReturnValue(of([]));
    transformerService.list.mockReturnValue(of([]));
    historyQueryService.list.mockReturnValue(of(testData.historyQueries.listLight));
    // a new copy each time, as the component aligns the scan mode of the history query with the scan mode list
    historyQueryService.findById.mockImplementation(() => of(structuredClone(savedQuery)));
    historyQueryService.update.mockReturnValue(of(undefined));
    historyQueryService.create.mockReturnValue(of(structuredClone(savedQuery)));
    confirmationService.confirm.mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideHttpClientTesting(),
        provideModalTesting(),
        provideRouter([]),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: HISTORY_QUERY_EDITION, useValue: edition },
        { provide: HistoryQueryService, useValue: historyQueryService },
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: ScanModeService, useValue: scanModeService },
        { provide: CertificateService, useValue: certificateService },
        { provide: TransformerService, useValue: transformerService },
        { provide: NotificationService, useValue: notificationService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: UnsavedChangesConfirmationService, useValue: unsavedChangesConfirmation },
        { provide: WindowService, useValue: createMock(WindowService, { languageToUse: () => 'en' }) }
      ]
    });
    // registers the default validation error messages
    TestBed.createComponent(DefaultValidationErrorsComponent);
  }

  function mockModal<T>(componentInstance: T, result: unknown = '') {
    TestBed.inject<MockModalService<T>>(MockModalService).mockClosedModal(componentInstance, result);
  }

  /** An item modal mock, with the signals set by the page */
  function itemModalMock(overrides: Partial<EditHistoryQueryItemModalComponent> = {}): MockObject<EditHistoryQueryItemModalComponent> {
    return createMock(EditHistoryQueryItemModalComponent, {
      directSave: signal(true),
      inMemoryTransformers: signal<Array<HistoryTransformerDTOWithOptions> | null>(null),
      ...overrides
    });
  }

  /** Opens the page, on the given step */
  async function createTester(step: HistoryQueryStep = 'general'): Promise<EditHistoryQueryComponentTester> {
    const tester = new EditHistoryQueryComponentTester();
    // the form is built: the page opens on its first step
    await expect.element(tester.step(HISTORY_QUERY_STEPS[0])).toHaveAttribute('aria-current', 'step');
    await expect.element(tester.name).toBeInTheDocument();
    if (step !== HISTORY_QUERY_STEPS[0]) {
      await tester.goTo(step);
    }
    return tester;
  }

  /** The editor closes, giving the saved history query */
  async function expectClosedWith(historyQuery: unknown) {
    await vi.waitFor(() => expect(activeModal.close).toHaveBeenCalledWith(historyQuery));
  }

  describe('edit mode', () => {
    beforeEach(() => configure({ historyQueryId: savedQuery.id }));

    test('should display the history query', async () => {
      const tester = await createTester('items');

      await expect.element(tester.title).toHaveTextContent(`Edit ${savedQuery.name}`);
      await expect.element(tester.name).toHaveValue(savedQuery.name);
      await tester.expectItemNames('item1', 'item2');
      expect(historyQueryService.findById).toHaveBeenCalledWith(savedQuery.id);
      expect(northConnectorService.getNorthManifest).toHaveBeenCalledWith(savedQuery.northType);
      expect(southConnectorService.getSouthManifest).toHaveBeenCalledWith(savedQuery.southType);
    });

    test('should warn while the South connection string turns off the validation of the certificate or the encryption', async () => {
      const southManifest = testData.south.manifest;
      southConnectorService.getSouthManifest.mockReturnValue(
        of<SouthConnectorManifest>({
          ...southManifest,
          id: 'mongodb',
          settings: {
            ...southManifest.settings,
            attributes: [
              {
                ...southManifest.items.rootAttribute.attributes[0],
                key: 'connectionString',
                translationKey: 'configuration.oibus.manifest.south.mongodb.connection-string',
                validators: []
              }
            ]
          }
        })
      );
      const tester = await createTester('south');
      const connectionString = tester.root.getByRole('textbox', { name: 'Connection string' });
      const hint = tester.root.getByCss('.connection-string-weakens-tls-hint');

      await connectionString.fill('mongodb://host/?tls=true&tlsAllowInvalidCertificates=true');
      await expect
        .element(hint)
        .toHaveTextContent(
          'This connection string turns off the validation of the certificate of the server, or the encryption ' +
            '(tlsAllowInvalidCertificates=true): another machine could impersonate the server, or read the credentials and the ' +
            'data on the network. Remove these options and trust the certificate of the server on the host of OIBus, unless ' +
            'OIBus reaches the server through a trusted network.'
        );

      await connectionString.fill('mongodb://host/?tls=true');
      await expect.element(hint).not.toBeInTheDocument();
    });

    test.each([true, false])('should update the history query, with reset cache %s', async resetCache => {
      mockModal(createMock(ResetCacheHistoryQueryModalComponent), resetCache);
      const tester = await createTester();
      await tester.name.fill('updated name');

      await tester.saveButton.click();

      expect(historyQueryService.update).toHaveBeenCalledWith(
        savedQuery.id,
        expect.objectContaining({
          name: 'updated name',
          description: savedQuery.description,
          queryTimeRange: savedQuery.queryTimeRange,
          southType: savedQuery.southType,
          northType: savedQuery.northType,
          caching: expect.objectContaining({ trigger: expect.objectContaining({ scanModeId: 'scanModeId1' }) }),
          items: savedQuery.items.map(item => ({
            id: item.id,
            name: item.name,
            description: item.description,
            enabled: item.enabled,
            settings: item.settings
          })),
          northTransformers: savedQuery.northTransformers.map(transformer => ({
            id: transformer.id,
            transformerId: transformer.transformer.id,
            options: transformer.options,
            items: transformer.items.map(item => ({ id: item.id, name: item.name, enabled: item.enabled }))
          }))
        }),
        resetCache
      );
      expect(notificationService.success).toHaveBeenCalledWith('history-query.updated', { name: 'updated name' });
      await expectClosedWith(savedQuery);
    });

    test('should not save an invalid history query', async () => {
      const tester = await createTester();
      await tester.name.fill('My second History Query');
      await tester.goTo('north');

      await tester.saveButton.click();

      // the first step with an error opens
      await expect.element(tester.step('general')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.root.getByText('Must be unique')).toBeVisible();
      expect(historyQueryService.update).not.toHaveBeenCalled();
    });

    test('should save an edited history query from any step', async () => {
      mockModal(createMock(ResetCacheHistoryQueryModalComponent), false);
      const tester = await createTester('items');
      // Save is the main action, Next a subtle one
      await expect.element(tester.nextButton).toHaveClass('btn-subtle');

      await tester.saveButton.click();

      expect(historyQueryService.update).toHaveBeenCalledWith(savedQuery.id, expect.objectContaining({ name: savedQuery.name }), false);
    });

    test('should show what changed since the edited history query was saved', async () => {
      const tester = await createTester('review');
      await expect.element(tester.reviewChanges).toHaveTextContent('No change since the history query was saved');

      await tester.goTo('general');
      await tester.description.fill('changed description');
      await tester.goTo('items');
      await tester.itemAction(0, 'Delete…');
      await tester.goTo('review');

      await expect.element(tester.reviewChanges).toHaveTextContent('Changes since the history query was saved: 2');
      await expect.element(tester.itemChanges).toHaveTextContent('Items added: 0 · changed: 0 · removed: 1');
      await expect.element(tester.generalSummary).toMatchTextContent(/Description\s*Changed\s*changed description/);
    });

    test('should ask for confirmation before leaving with unsaved changes', async () => {
      unsavedChangesConfirmation.confirmUnsavedChanges.mockReturnValue(of(true));
      const tester = await createTester();
      await expect.element(tester.name).toHaveValue(savedQuery.name);
      expect(tester.component.canDismiss()).toBe(true);

      await tester.name.fill('updated name');

      await expect(tester.component.canDismiss()).resolves.toBe(true);
      expect(unsavedChangesConfirmation.confirmUnsavedChanges).toHaveBeenCalled();
    });

    test('should not be dismissed when losing the unsaved changes is not confirmed', async () => {
      unsavedChangesConfirmation.confirmUnsavedChanges.mockReturnValue(of(false));
      const tester = await createTester();
      await tester.name.fill('updated name');

      await expect(tester.component.canDismiss()).resolves.toBe(false);
    });

    test('should be dismissed by its Cancel and close buttons', async () => {
      const tester = await createTester();

      await tester.root.getByRole('button', { name: 'Cancel' }).click();
      await tester.root.getByRole('button', { name: 'Close' }).click();

      expect(activeModal.dismiss).toHaveBeenCalledTimes(2);
      expect(activeModal.close).not.toHaveBeenCalled();
    });

    test.each(['north', 'south'] as const)('should test the %s connection', async type => {
      const testModal = createMock(TestConnectionResultModalComponent);
      mockModal(testModal);
      const tester = await createTester(type);

      await (type === 'north' ? tester.testNorthButton : tester.testSouthButton).click();

      expect(testModal.runHistoryQueryTest).toHaveBeenCalledWith(
        type,
        savedQuery.id,
        {},
        type === 'north' ? 'console' : 'folder-scanner',
        null
      );
      // the connectors do not check the identity of their server
      expect(testModal.allowServerTrust).not.toHaveBeenCalled();
    });

    test('should open the explore wizard wired to the history query explore endpoints', async () => {
      const wizard = createMock(EditWorkflowModalComponent);
      mockModal(wizard);
      const tester = await createTester('items');

      await tester.exploreButton.click();

      expect(wizard.prepareForExploration).toHaveBeenCalledWith({
        southId: savedQuery.id,
        exploreConnectorId: savedQuery.id,
        exploreApi: { start: expect.any(Function), browse: expect.any(Function), close: expect.any(Function) },
        southSettings: {},
        manifest: testData.south.manifest,
        existingItems: expect.any(Array),
        discover: expect.any(Function)
      });
      const options = wizard.prepareForExploration.mock.calls[0][0];
      expect(options.sync).toBeUndefined();
      expect(options.schedule).toBeUndefined();
      options.exploreApi!.start(testData.south.list[0].settings, 'folder-scanner');
      expect(historyQueryService.startExplore).toHaveBeenCalledWith(savedQuery.id, testData.south.list[0].settings, 'folder-scanner', null);
      options.exploreApi!.browse('sessionId', null);
      expect(historyQueryService.browseExplore).toHaveBeenCalledWith(savedQuery.id, 'sessionId', null);
      options.exploreApi!.close('sessionId');
      expect(historyQueryService.closeExplore).toHaveBeenCalledWith(savedQuery.id, 'sessionId');
    });

    test('should add the items of the explore wizard in memory, discovering them through the history query', async () => {
      const wizard = createMock(EditWorkflowModalComponent);
      const discovered = { ...testData.south.itemCommand, id: null, name: 'Reactor/Temperature' };
      mockModal(wizard, { kind: 'items', commands: [discovered] } satisfies ExploreWizardResult);
      const tester = await createTester('items');

      await tester.exploreButton.click();

      historyQueryService.discoverItems.mockReturnValue(of([]));
      wizard.prepareForExploration.mock.calls[0][0].discover!({ nodeIds: ['ns=1;s=Reactor'] }, { name: '{{path}}' });
      expect(historyQueryService.discoverItems).toHaveBeenCalledWith(
        savedQuery.id,
        'folder-scanner',
        {},
        { nodeIds: ['ns=1;s=Reactor'] },
        { name: '{{path}}' },
        null
      );
      await tester.expectItemNames('item1', 'item2', 'Reactor/Temperature');
      // nothing is saved until the history query is saved
      expect(historyQueryService.importItems).not.toHaveBeenCalled();
    });

    test('should open the item modal with the item the tables checked give, and keep the completed item in memory', async () => {
      const itemModal = itemModalMock();
      const discovered = { ...testData.south.itemCommand, id: null, name: 'measures_tags' };
      const completed: HistoryQueryItemCommandDTO = { ...testData.historyQueries.itemCommand, name: 'completed' };
      vi.spyOn(TestBed.inject(MockModalService), 'open')
        .mockReturnValueOnce(fakeModal(createMock(EditWorkflowModalComponent), Promise.resolve({ kind: 'item', command: discovered })))
        .mockReturnValueOnce(fakeModal(itemModal, Promise.resolve(completed)));
      const tester = await createTester('items');

      await tester.exploreButton.click();

      await vi.waitFor(() =>
        expect(itemModal.prepareForCreation).toHaveBeenCalledWith(
          expect.any(Array),
          savedQuery.id,
          '',
          expect.anything(),
          testData.south.manifest,
          null,
          { id: '', name: 'measures_tags', description: discovered.description, enabled: discovered.enabled, settings: discovered.settings }
        )
      );
      await tester.expectItemNames('item1', 'item2', 'completed');
    });

    test('should reload the transformers when they are saved directly', async () => {
      const tester = await createTester();
      await expect.element(tester.name).toHaveValue(savedQuery.name);

      tester.fixture.debugElement
        .query(By.directive(HistoryQueryTransformersComponent))
        .triggerEventHandler('inMemoryTransformersWithOptions', null);

      expect(historyQueryService.findById).toHaveBeenCalledTimes(2);
    });

    test('should add, duplicate and edit items in memory', async () => {
      const itemModal = itemModalMock();
      mockModal(itemModal, newItem);
      const tester = await createTester('items');

      await tester.addItemButton.click();
      expect(itemModal.directSave()).toBe(false);
      expect(itemModal.inMemoryTransformers()).toEqual(savedQuery.northTransformers);
      expect(itemModal.prepareForCreation).toHaveBeenCalledWith(
        expect.any(Array),
        savedQuery.id,
        '',
        expect.objectContaining({ type: 'folder-scanner' }),
        testData.south.manifest,
        null,
        null
      );
      await tester.expectItemNames('item1', 'item2', 'new item');

      mockModal(itemModal, { ...newItem, name: 'copy' });
      await tester.itemAction(0, 'Duplicate');
      await tester.expectItemNames('item1', 'item2', 'new item', 'copy');

      mockModal(itemModal, { ...newItem, name: 'edited' });
      await tester.itemAction(1, 'Edit');
      expect(itemModal.prepareForEdition.mock.calls[0][6]).toBe(1);
      await tester.expectItemNames('item1', 'edited', 'new item', 'copy');
      // nothing is saved until the history query is saved
      expect(historyQueryService.createItem).not.toHaveBeenCalled();
    });

    test('should add items in a row in memory, each one starting from the one added before', async () => {
      const nextItem: HistoryQueryItemCommandDTO = { ...newItem, name: 'next item' };
      const firstModal = itemModalMock({ addAnother: true });
      const nextModal = itemModalMock({ addAnother: false });
      const open = vi
        .spyOn(TestBed.inject(MockModalService), 'open')
        .mockReturnValueOnce(fakeModal(firstModal, Promise.resolve(newItem)))
        .mockReturnValueOnce(fakeModal(nextModal, Promise.resolve(nextItem)));
      const tester = await createTester('items');

      await tester.addItemButton.click();

      await tester.expectItemNames('item1', 'item2', 'new item', 'next item');
      expect(nextModal.directSave()).toBe(false);
      // the next item is checked against the items with the first one
      expect(nextModal.prepareForCreation).toHaveBeenCalledWith(
        [...firstModal.prepareForCreation.mock.lastCall![0], newItem],
        savedQuery.id,
        '',
        expect.objectContaining({ type: 'folder-scanner' }),
        testData.south.manifest,
        newItem,
        null
      );
      // the last one was added with the main action: no other item
      expect(open).toHaveBeenCalledTimes(2);
      expect(historyQueryService.createItem).not.toHaveBeenCalled();
    });

    test('should edit the clicked item when several unsaved items share an empty id', async () => {
      const itemModal = itemModalMock();
      const tester = await createTester('items');
      for (const name of ['unsaved-1', 'unsaved-2']) {
        mockModal(itemModal, { ...newItem, name });
        await tester.addItemButton.click();
      }
      await tester.expectItemNames('item1', 'item2', 'unsaved-1', 'unsaved-2');

      mockModal(itemModal, { ...newItem, name: 'unsaved-2-edited' });
      await tester.itemAction(3, 'Edit');

      expect(itemModal.prepareForEdition.mock.calls[0][1]).toEqual({ ...newItem, name: 'unsaved-2' });
      expect(itemModal.prepareForEdition.mock.calls[0][6]).toBe(3);
      await tester.expectItemNames('item1', 'item2', 'unsaved-1', 'unsaved-2-edited');
    });

    test('should delete an item and all the items', async () => {
      const tester = await createTester('items');

      await tester.itemAction(0, 'Delete…');
      expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'history-query.items.confirm-deletion', danger: true });
      await tester.expectItemNames('item2');

      await tester.itemsMenu.click();

      await tester.deleteAllButton.click();
      expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'history-query.items.confirm-delete-all', danger: true });
      await expect.element(tester.items).not.toBeInTheDocument();
      await expect.element(tester.root.getByText('No item yet')).toBeInTheDocument();
      await expect.element(tester.deleteAllButton).toBeDisabled();
    });

    test('should enable, disable and delete the selected items', async () => {
      const tester = await createTester('items');

      await tester.items.nth(0).getByRole('checkbox').click();
      await tester.bulkAction('Disable').click();
      await expect.element(tester.itemStatus(0)).toHaveTextContent('Disabled');
      await expect.element(tester.itemStatus(1)).toHaveTextContent('Enabled');
      await expect.element(tester.bulkActions).not.toBeInTheDocument();

      await tester.selectAllCheckbox.click();
      await tester.bulkAction('Enable').click();
      await expect.element(tester.itemStatus(0)).toHaveTextContent('Enabled');

      await tester.items.nth(1).getByRole('checkbox').click();
      await tester.bulkAction('Delete').click();
      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'history-query.items.delete-multiple-message',
        danger: true,
        interpolateParams: { count: '1' }
      });
      await tester.expectItemNames('item1');
    });

    test('should filter and sort the items', async () => {
      const tester = await createTester('items');

      await tester.searchItems.fill('2');
      await tester.expectItemNames('item2');

      await tester.searchItems.fill('');
      await tester.statusFilter.selectOptions('Disabled');
      await expect.element(tester.root.getByText('No items match the search criteria')).toBeInTheDocument();

      await tester.statusFilter.selectOptions('All statuses');
      const nameHeader = tester.root.getByRole('button', { name: 'Name' });
      await nameHeader.click();
      await nameHeader.click();
      await tester.expectItemNames('item2', 'item1');
    });

    test('should export the saved items', async () => {
      mockModal(createMock(ExportItemModalComponent), { filename: 'items.csv', delimiter: ';' });
      historyQueryService.exportItems.mockReturnValue(of(undefined));
      const tester = await createTester('items');

      await tester.itemsMenu.click();

      await tester.exportButton.click();

      expect(historyQueryService.exportItems).toHaveBeenCalledWith(savedQuery.id, 'items.csv', ';');
    });

    test.each([
      [false, ['item1', 'item2', 'new item']],
      [true, ['new item']]
    ])('should import items, erasing the existing ones: %s', async (eraseExisting, expectedNames) => {
      const importModal = createMock(ImportHistoryQueryItemsModalComponent);
      mockModal(importModal, { items: [newItem], eraseExisting });
      const tester = await createTester('items');

      await tester.itemsMenu.click();

      await tester.importButton.click();

      expect(importModal.prepare).toHaveBeenCalledWith(
        testData.south.manifest,
        expect.any(Array),
        ['description', 'scanMode'],
        true,
        expect.any(Function)
      );
      await tester.expectItemNames(...expectedNames);
    });
  });

  describe('create mode', () => {
    test('should create a history query from connector types', async () => {
      configure({ southType: 'mssql', northType: 'console' });
      const tester = await createTester();
      await expect.element(tester.title).toHaveTextContent('Create a new history query');
      expect(northConnectorService.getNorthManifest).toHaveBeenCalledWith('console');
      expect(southConnectorService.getSouthManifest).toHaveBeenCalledWith('mssql');
      // a new history query is saved from the last step
      await expect.element(tester.saveButton).not.toBeInTheDocument();
      // no step is copied from an existing connector
      await expect.element(tester.root.getByCss('.modal-step-skipped')).not.toBeInTheDocument();

      await tester.goTo('review');
      await tester.saveButton.click();
      expect(historyQueryService.create).not.toHaveBeenCalled();
      // the first step with an error opens
      await expect.element(tester.step('general')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.root.getByText('This field is required').first()).toBeVisible();

      await tester.name.fill('new query');
      await tester.goTo('review');
      await tester.saveButton.click();
      await expect.element(tester.step('north')).toHaveAttribute('aria-current', 'step');
      await chooseSelectOrCreateEntry(tester.schedule, testData.scanMode.list[0].name);
      await tester.goTo('review');
      await tester.saveButton.click();

      expect(historyQueryService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'new query', southType: 'mssql', northType: 'console', items: [], northTransformers: [] }),
        '',
        '',
        ''
      );
      expect(notificationService.success).toHaveBeenCalledWith('history-query.created', { name: 'new query' });
      await expectClosedWith(savedQuery);
    });

    test('should go through the steps of a new history query, the next one opening once the current one is valid', async () => {
      configure({ southType: 'mssql', northType: 'console' });
      const tester = await createTester();
      await expect.element(tester.step('general')).toMatchTextContent(/1\s*General/);

      // the name is required
      await tester.nextButton.click();
      await expect.element(tester.step('general')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('general')).toHaveClass('modal-step-invalid');
      await tester.name.fill('new query');
      // Enter in a field opens the next step too
      await userEvent.keyboard('{Enter}');
      await expect.element(tester.testSouthButton).toBeVisible();

      await tester.nextButton.click();
      await expect.element(tester.addItemButton).toBeVisible();
      await tester.nextButton.click();
      await expect.element(tester.addTransformerButton).toBeVisible();
      await tester.nextButton.click();
      await expect.element(tester.testNorthButton).toBeVisible();
      // the schedule is required
      await tester.nextButton.click();
      await expect.element(tester.step('north')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('north')).toHaveClass('modal-step-invalid');

      await chooseSelectOrCreateEntry(tester.schedule, testData.scanMode.list[0].name);
      await tester.nextButton.click();
      await expect.element(tester.step('review')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.saveButton).toBeVisible();
      await expect.element(tester.nextButton).not.toBeInTheDocument();
      await expect.element(tester.reviewErrors).not.toBeInTheDocument();
      await expect.element(tester.reviewChanges).not.toBeInTheDocument();
      await expect.element(tester.generalSummary).toMatchTextContent(/Name\s*new query/);
      // each section of the review opens its step
      await tester.root.getByRole('button', { name: 'Open the North step' }).click();
      await expect.element(tester.step('north')).toHaveAttribute('aria-current', 'step');
      await tester.root.getByRole('button', { name: 'Back' }).click();
      await expect.element(tester.step('transformers')).toHaveAttribute('aria-current', 'step');
    });

    test('should fold the reading in chunks, unfolding it when one of its settings is invalid', async () => {
      configure({ southType: 'mssql', northType: 'console' });
      const tester = await createTester();
      const toggle = tester.root.getByCss('#read-in-chunks-toggle');
      const maxReadInterval = tester.root.getByLabelText('Max read interval');
      await expect.element(toggle).toMatchTextContent(/Read in chunks\s*Max 3600 s · delay 200 ms/);
      await expect.element(maxReadInterval).not.toBeVisible();

      await toggle.click();
      await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
      await maxReadInterval.clear();
      await toggle.click();
      await expect.element(maxReadInterval).not.toBeVisible();

      await tester.name.fill('new query');
      await tester.nextButton.click();

      await expect.element(maxReadInterval).toBeVisible();
      await expect.element(tester.step('general')).toHaveAttribute('aria-current', 'step');
    });

    test('should start a new history query with the connectors it is created from, along with its name and period', async () => {
      configure({});
      const tester = new EditHistoryQueryComponentTester();
      await expect.element(tester.step('connectors')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('connectors')).toMatchTextContent(/1\s*Source and destination/);
      await expect.element(tester.step('general')).not.toBeInTheDocument();
      await expect.element(tester.name).toBeVisible();

      await tester.nextButton.click();
      await expect.element(tester.root.getByText('This field is required').first()).toBeVisible();
      expect(southConnectorService.getSouthManifest).not.toHaveBeenCalled();

      await tester.connectorType('south', 'Microsoft SQL Server™').click();
      // the other steps cannot be opened before both connectors are chosen, and the name given
      await expect.element(tester.step('south')).toBeDisabled();
      await tester.connectorType('north', 'Console').click();
      await expect.element(tester.step('south')).toBeDisabled();
      // choosing the connectors does not leave the step, which also holds the name and the period
      await expect.element(tester.step('connectors')).toHaveAttribute('aria-current', 'step');
      expect(southConnectorService.getSouthManifest).not.toHaveBeenCalled();
      await tester.name.fill('new query');
      await expect.element(tester.step('south')).toBeEnabled();
      await tester.nextButton.click();

      await expect.element(tester.step('south')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.testSouthButton).toBeVisible();
      expect(southConnectorService.getSouthManifest).toHaveBeenCalledWith('mssql');
      expect(northConnectorService.getNorthManifest).toHaveBeenCalledWith('console');

      // back to the same connectors: the history query is kept
      await tester.goTo('connectors');
      await tester.goTo('items');
      await expect.element(tester.step('items')).toHaveAttribute('aria-current', 'step');
      expect(confirmationService.confirm).not.toHaveBeenCalled();
      expect(southConnectorService.getSouthManifest).toHaveBeenCalledTimes(1);

      // other connectors start it over, once confirmed, keeping its name and period
      await tester.goTo('connectors');
      await tester.connectorType('north', 'File writer').click();
      await expect.element(tester.step('connectors')).toHaveAttribute('aria-current', 'step');
      expect(confirmationService.confirm).not.toHaveBeenCalled();
      await tester.nextButton.click();
      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'history-query.steps.confirm-connectors-change',
        danger: true
      });
      await expect.element(tester.step('south')).toHaveAttribute('aria-current', 'step');
      expect(northConnectorService.getNorthManifest).toHaveBeenLastCalledWith('file-writer');
      await tester.goTo('connectors');
      await expect.element(tester.name).toHaveValue('new query');

      await tester.goTo('north');
      await chooseSelectOrCreateEntry(tester.schedule, testData.scanMode.list[0].name);
      await tester.goTo('review');
      await tester.saveButton.click();
      expect(historyQueryService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'new query', southType: 'mssql', northType: 'file-writer' }),
        '',
        '',
        ''
      );
    });

    test('should go from the first step to the review when both connectors are copied', async () => {
      configure({});
      const south = testData.south.list[0];
      const north = testData.north.list[0];
      // only the souths of a type reading history are proposed
      southConnectorService.list.mockReturnValue(of([{ ...testData.south.listLight[0], type: 'mssql' }]));
      southConnectorService.findById.mockReturnValue(of(south));
      northConnectorService.list.mockReturnValue(of([testData.north.listLight[0]]));
      northConnectorService.findById.mockReturnValue(of(north));
      const tester = new EditHistoryQueryComponentTester();
      await tester.root.getByCss('#south-connector').getByText('South 1').click();
      await tester.root.getByCss('#north-connector').getByText('North 1').click();
      await tester.name.fill('new query');

      await tester.nextButton.click();

      await expect.element(tester.step('review')).toHaveAttribute('aria-current', 'step');
      for (const step of ['south', 'items', 'transformers', 'north'] as const) {
        await expect.element(tester.step(step)).toHaveClass('modal-step-skipped');
        await expect.element(tester.step(step)).toMatchTextContent(/Copied/);
      }
      await expect.element(tester.root.getByCss('.review-copied')).toHaveLength(4);
      await expect.element(tester.root.getByCss('.review-copied').first()).toHaveTextContent('Copied from South 1');
      await expect.element(tester.root.getByCss('.review-copied').last()).toHaveTextContent('Copied from North 1');
      // Back passes over the copied steps
      await tester.root.getByRole('button', { name: 'Back' }).click();
      await expect.element(tester.step('connectors')).toHaveAttribute('aria-current', 'step');
      await tester.nextButton.click();
      // a copied step opens from the review, to change its settings
      await tester.root.getByRole('button', { name: 'Open the Items step' }).click();
      await expect.element(tester.step('items')).toHaveAttribute('aria-current', 'step');
      await tester.expectItemNames(...south.items.map(item => item.name));
      await tester.nextButton.click();
      await expect.element(tester.step('review')).toHaveAttribute('aria-current', 'step');
    });

    test('should only pass over the North when the South is new', async () => {
      configure({});
      northConnectorService.list.mockReturnValue(of([testData.north.listLight[0]]));
      northConnectorService.findById.mockReturnValue(of(testData.north.list[0]));
      const tester = new EditHistoryQueryComponentTester();
      await tester.connectorType('south', 'Microsoft SQL Server™').click();
      await tester.root.getByCss('#north-connector').getByText('North 1').click();
      await tester.name.fill('new query');

      await tester.nextButton.click();
      await expect.element(tester.step('south')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('north')).toHaveClass('modal-step-skipped');
      // the transformers of the North apply to its South, not to a new one
      await expect.element(tester.step('transformers')).not.toHaveClass('modal-step-skipped');
      await tester.goTo('transformers');
      await tester.nextButton.click();

      await expect.element(tester.step('review')).toHaveAttribute('aria-current', 'step');
    });

    test('should list the steps to fix in the review, and open them', async () => {
      configure({ southType: 'mssql', northType: 'console' });
      const tester = await createTester('review');

      await expect.element(tester.reviewErrors).toMatchTextContent(/Fix these steps before saving:\s*General\s*North/);
      await tester.reviewErrors.getByRole('button', { name: 'North' }).click();

      await expect.element(tester.step('north')).toHaveAttribute('aria-current', 'step');
    });

    test('should create a history query from existing connectors', async () => {
      configure({ southId: 'southId1', northId: 'northId1' });
      const south = testData.south.list[0];
      const north = testData.north.list[0];
      southConnectorService.findById.mockReturnValue(of(south));
      northConnectorService.findById.mockReturnValue(of(north));
      const tester = await createTester('items');
      await tester.expectItemNames(...south.items.map(item => item.name));

      await tester.goTo('general');
      await tester.name.fill('new query');
      await tester.goTo('review');
      await tester.saveButton.click();

      expect(historyQueryService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          southType: south.type,
          northType: north.type,
          items: south.items.map(item => expect.objectContaining({ id: `temp_${item.id}`, name: item.name })),
          // only the transformers of the north applied to the south
          northTransformers: [expect.objectContaining({ id: `temp_${north.transformers[0].id}` })]
        }),
        'southId1',
        'northId1',
        ''
      );
    });

    test('should limit the transformer of a group to the items of the group', async () => {
      configure({ southId: 'southId1', northId: 'northId1' });
      const south = structuredClone(testData.south.list[0]);
      const north = structuredClone(testData.north.list[0]);
      const group = { id: 'groupId1', name: 'Group 1' };
      south.items[0].group = {
        id: group.id,
        standardSettings: { name: group.name, scanMode: testData.scanMode.list[0] },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          readDelay: null,
          recoveryStrategy: null,
          emptyIntervalStrategy: null,
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null
        },
        createdBy: south.createdBy,
        updatedBy: south.updatedBy,
        createdAt: '',
        updatedAt: ''
      };
      north.transformers = [{ ...north.transformers[0], source: { type: 'south', south: testData.south.listLight[0], group, items: [] } }];
      southConnectorService.findById.mockReturnValue(of(south));
      northConnectorService.findById.mockReturnValue(of(north));
      const tester = await createTester();
      await tester.name.fill('new query');
      await tester.goTo('review');
      await tester.saveButton.click();

      const { name, enabled } = south.items[0];
      expect(historyQueryService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          northTransformers: [expect.objectContaining({ items: [{ id: `temp_${south.items[0].id}`, name, enabled }] })]
        }),
        'southId1',
        'northId1',
        ''
      );
    });

    test('should remove a deleted item from the transformers', async () => {
      configure({ southId: 'southId1', northId: 'northId1' });
      const south = testData.south.list[0];
      const north = structuredClone(testData.north.list[0]);
      const items = south.items.map(({ id, name, enabled, createdBy, updatedBy, createdAt, updatedAt }) => ({
        id,
        name,
        enabled,
        createdBy,
        updatedBy,
        createdAt,
        updatedAt
      }));
      const source = { type: 'south' as const, south: testData.south.listLight[0] };
      north.transformers = [
        { ...north.transformers[0], id: 'both', source: { ...source, items } },
        { ...north.transformers[0], id: 'deleted', source: { ...source, items: [items[0]] } }
      ];
      southConnectorService.findById.mockReturnValue(of(south));
      northConnectorService.findById.mockReturnValue(of(north));
      const tester = await createTester('items');
      await tester.itemAction(0, 'Delete…');
      await tester.expectItemNames(items[1].name);
      await tester.goTo('general');
      await tester.name.fill('new query');
      await tester.goTo('review');
      await tester.saveButton.click();

      const { name, enabled } = items[1];
      expect(historyQueryService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          northTransformers: [expect.objectContaining({ id: 'temp_both', items: [{ id: `temp_${items[1].id}`, name, enabled }] })]
        }),
        'southId1',
        'northId1',
        ''
      );
    });

    test('should duplicate a history query', async () => {
      configure({ duplicateId: savedQuery.id });
      const tester = await createTester();
      await expect.element(tester.name).toHaveValue(`${savedQuery.name} copy`);
      await tester.goTo('review');
      // a copy is new: nothing to compare with
      await expect.element(tester.reviewChanges).not.toBeInTheDocument();

      await tester.saveButton.click();

      expect(historyQueryService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: `${savedQuery.name} copy`,
          items: savedQuery.items.map(item => expect.objectContaining({ id: `temp_${item.id}` }))
        }),
        '',
        '',
        savedQuery.id
      );
    });

    test('should export the unsaved items', async () => {
      configure({ duplicateId: savedQuery.id });
      mockModal(createMock(ExportItemModalComponent), { filename: 'items.csv', delimiter: ';' });
      historyQueryService.itemsToCsv.mockReturnValue(of(undefined));
      const tester = await createTester('items');

      await tester.itemsMenu.click();

      await tester.exportButton.click();

      expect(historyQueryService.itemsToCsv).toHaveBeenCalledWith('folder-scanner', expect.any(Array), 'items.csv', ';');
    });

    test('should explore with the source south id', async () => {
      configure({ southId: 'southId1' });
      southConnectorService.findById.mockReturnValue(of(testData.south.list[0]));
      historyQueryService.startExplore.mockReturnValue(of({ sessionId: 'sessionId', entries: [] }));
      const wizard = createMock(EditWorkflowModalComponent);
      mockModal(wizard);
      const tester = await createTester('items');

      await tester.exploreButton.click();

      const options = wizard.prepareForExploration.mock.calls[0][0];
      expect(options.exploreConnectorId).toBeNull();
      options.exploreApi!.start(testData.south.list[0].settings, 'folder-scanner');
      expect(historyQueryService.startExplore).toHaveBeenCalledWith(
        'create',
        testData.south.list[0].settings,
        'folder-scanner',
        'southId1'
      );
    });
  });

  describe('server identity', () => {
    const sides = [
      { side: 'south', target: 'history-south', endpoint: 'URL', settingKey: 'url', type: 'folder-scanner', command: 'southServerTrust' },
      { side: 'north', target: 'history-north', endpoint: 'Host', settingKey: 'host', type: 'console', command: 'northServerTrust' }
    ] as const;

    beforeEach(() => {
      configure({ historyQueryId: savedQuery.id });
      southConnectorService.getSouthManifest.mockReturnValue(of(southManifestWithServerIdentity));
      northConnectorService.getNorthManifest.mockReturnValue(of(northManifestWithServerIdentity));
    });

    /** The test button and the setting telling which server, of the opened step */
    function sideOf(tester: EditHistoryQueryComponentTester, side: 'south' | 'north', endpoint: string) {
      return {
        testButton: side === 'south' ? tester.testSouthButton : tester.testNorthButton,
        endpoint: tester.root.getByRole('textbox', { name: endpoint })
      };
    }

    test.each(sides)(
      'should trust the identity of the $side server in the form from the connection test, and save it',
      async ({ side, target, endpoint, settingKey, type, command }) => {
        const testModal = createMock(TestConnectionResultModalComponent);
        mockModal(testModal);
        const tester = await createTester(side);
        const { testButton, endpoint: endpointInput } = sideOf(tester, side, endpoint);
        await endpointInput.fill('server');

        await testButton.click();

        expect(testModal.runHistoryQueryTest).toHaveBeenCalledWith(side, savedQuery.id, { [settingKey]: 'server' }, type, null);
        const options = testModal.allowServerTrust.mock.lastCall![0];
        expect(options.trusted).toBeNull();
        await firstValueFrom(options.trust(identity));
        const formServerTrust = TestBed.inject(FormServerTrustService);
        expect(formServerTrust.get(target)).toEqual(identity);
        expect(formServerTrust.get(target === 'history-south' ? 'history-north' : 'history-south')).toBeNull();

        // the next test shows it as trusted
        await testButton.click();
        expect(testModal.allowServerTrust.mock.lastCall![0].trusted).toEqual(identity);

        mockModal(createMock(ResetCacheHistoryQueryModalComponent), false);
        await tester.saveButton.click();

        expect(historyQueryService.update).toHaveBeenCalledWith(savedQuery.id, expect.objectContaining({ [command]: { identity } }), false);
        const otherCommand = command === 'southServerTrust' ? 'northServerTrust' : 'southServerTrust';
        expect(historyQueryService.update.mock.lastCall![1][otherCommand]).toBeUndefined();
      }
    );

    test.each(sides)(
      'should drop the identity of the $side server trusted in the form when the settings connect to another server',
      async ({ side, target, endpoint, command }) => {
        const testModal = createMock(TestConnectionResultModalComponent);
        mockModal(testModal);
        const tester = await createTester(side);
        const { testButton, endpoint: endpointInput } = sideOf(tester, side, endpoint);
        await endpointInput.fill('server');
        await testButton.click();
        await firstValueFrom(testModal.allowServerTrust.mock.lastCall![0].trust(identity));
        const formServerTrust = TestBed.inject(FormServerTrustService);

        await endpointInput.fill('other-server');

        expect(formServerTrust.get(target)).toBeNull();
        mockModal(createMock(ResetCacheHistoryQueryModalComponent), false);
        await tester.saveButton.click();
        expect(historyQueryService.update).toHaveBeenCalled();
        expect(historyQueryService.update.mock.lastCall![1][command]).toBeUndefined();
      }
    );

    test('should show the identity the history query trusts in the connection test', async () => {
      const trusted = testData.serverTrust.trustedIdentities.otherSshHostKey;
      historyQueryService.findById.mockImplementation(() =>
        of({ ...structuredClone(savedQuery), northServerTrust: { identity: trusted } })
      );
      const testModal = createMock(TestConnectionResultModalComponent);
      mockModal(testModal);
      const tester = await createTester('north');

      await tester.testNorthButton.click();

      expect(testModal.allowServerTrust).toHaveBeenCalledWith({ trusted, trust: expect.any(Function) });
    });

    test('should forget the identities trusted in the form when the form is left', async () => {
      const testModal = createMock(TestConnectionResultModalComponent);
      mockModal(testModal);
      const tester = await createTester('south');
      await tester.testSouthButton.click();
      await firstValueFrom(testModal.allowServerTrust.mock.lastCall![0].trust(identity));

      tester.fixture.destroy();

      expect(TestBed.inject(FormServerTrustService).get('history-south')).toBeNull();
    });
  });
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { ItemLightDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildSouthItemGroup } from '../../../../test/builders';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { AuditHistoryModalComponent } from '../../../shared/audit-history-modal/audit-history-modal.component';
import { MockModalService, provideModalTesting } from '../../../shared/mock-modal.service.testing';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { EditNorthTransformerModalComponent } from '../edit-north-transformer-modal/edit-north-transformer-modal.component';
import { EditNorthSourceModalComponent, NorthSource } from './edit-north-source-modal.component';

const [south1, south2] = testData.south.listLight;
// North 1 sends item1 of South 1, all the items of South 2 and the data source dataSourceId1 of the OIBus API
const [itemTransformer, apiTransformer, south2Transformer] = testData.north.list[0].transformers;

const itemLight = (id: string, name: string): ItemLightDTO => ({
  id,
  name,
  enabled: true,
  createdBy: { id: '', friendlyName: '' },
  updatedBy: { id: '', friendlyName: '' },
  createdAt: '',
  updatedAt: ''
});

class EditNorthSourceModalComponentTester {
  readonly fixture = TestBed.createComponent(EditNorthSourceModalComponent);
  readonly component = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly meta = this.root.getByCss('#source-meta');
  readonly title = this.root.getByCss('#source-title');
  readonly defaults = this.root.getByCss('.default-transformer');
  readonly noDefault = this.root.getByCss('#no-default');
  readonly exceptions = this.root.getByCss('tr.source-exception');
  readonly noException = this.root.getByCss('#no-exception');
  readonly status = this.root.getByCss('#source-status');
  readonly saveButton = this.root.getByCss('#save-source');

  constructor(
    source: NorthSource,
    transformers: Array<TransformerDTOWithOptions> = testData.north.list[0].transformers,
    directSave = true
  ) {
    this.component.prepare({
      northName: 'North 1',
      source,
      transformers,
      southConnectors: testData.south.listLight,
      scanModes: testData.scanMode.list,
      certificates: testData.certificates.list,
      catalog: [itemTransformer.transformer],
      northTypes: ['file'],
      directSave
    });
  }
}

describe('EditNorthSourceModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let southConnectorService: MockObject<SouthConnectorService>;
  let unsavedChangesConfirmationService: MockObject<UnsavedChangesConfirmationService>;
  let modalService: MockModalService<EditNorthTransformerModalComponent | AuditHistoryModalComponent>;

  function createFakeTransformerModal() {
    return createMock(EditNorthTransformerModalComponent, { directSave: signal(true), existingTransformers: signal([]) });
  }

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    southConnectorService = createMock(SouthConnectorService);
    southConnectorService.findById.mockImplementation(southId => of(testData.south.list.find(south => south.id === southId)!));
    unsavedChangesConfirmationService = createMock(UnsavedChangesConfirmationService);
    unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(true));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: UnsavedChangesConfirmationService, useValue: unsavedChangesConfirmationService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  test('should show a south only sending some of its items', async () => {
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south1 });

    await expect.element(tester.meta).toMatchTextContent(/Data source of North 1\s*· Folder scanner/);
    await expect.element(tester.title).toHaveTextContent('South 1');
    await expect.element(tester.noDefault).toMatchTextContent(/Not sent\s*Only the exceptions below reach this North./);
    await expect.element(tester.exceptions).toHaveLength(1);
    await expect.element(tester.exceptions.first()).toMatchTextContent(/Items\s*item1\s*my transformer 1/);
    // the items of the south are loaded to count the ones sent
    expect(southConnectorService.findById).toHaveBeenCalledWith('southId1');
    await expect.element(tester.status).toHaveTextContent('1 of 2 items sent');
  });

  test('should show the transformer for all the items of a south, and stop sending them', async () => {
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south2 });

    await expect.element(tester.defaults).toHaveLength(1);
    await expect.element(tester.defaults).toMatchTextContent(/my transformer 3\s*description/);
    await expect.element(tester.noException).toBeVisible();
    await expect.element(tester.status).toHaveTextContent('2 of 2 items sent');

    await tester.root.getByRole('button', { name: 'Stop sending all the data through this transformer' }).click();

    await expect.element(tester.noDefault).toMatchTextContent('Choose the transformer the data of this source goes through.');
    await expect.element(tester.status).toMatchTextContent(/0 of 2 items sent\s*· 1 change\(s\)/);
    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({ saved: [], removed: [south2Transformer] });
  });

  test('should flag the transformers for all the items which are never used', async () => {
    const shadowed = { ...south2Transformer, id: 'shadowed' };
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south2 }, [south2Transformer, shadowed]);

    await expect.element(tester.defaults).toHaveLength(2);
    await expect.element(tester.defaults.first()).not.toMatchTextContent(/Never used/);
    await expect.element(tester.defaults.last()).toMatchTextContent(/Never used/);
  });

  test('should choose the transformer for all the items of a south', async () => {
    const fakeModal = createFakeTransformerModal();
    const added: TransformerDTOWithOptions = {
      ...south2Transformer,
      id: 'temp_1',
      source: { type: 'south', south: south1, items: [], excludedItems: [] }
    };
    modalService.mockClosedModal(fakeModal, added);
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south1 });

    await tester.root.getByRole('button', { name: 'Choose a transformer' }).click();

    // nothing is saved until the source is
    expect(fakeModal.directSave()).toBe(false);
    expect(fakeModal.existingTransformers()).toEqual(testData.north.list[0].transformers);
    expect(fakeModal.prepareForCreation).toHaveBeenCalledWith(
      testData.south.listLight,
      testData.scanMode.list,
      testData.certificates.list,
      [itemTransformer.transformer],
      ['file'],
      { dataSourceType: 'south', south: south1 }
    );
    await expect.element(tester.defaults).toHaveLength(1);
    await expect.element(tester.status).toMatchTextContent(/2 of 2 items sent\s*· 1 change\(s\)/);
    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({ saved: [added], removed: [] });
  });

  test('should add an exception for some items, with the items already sent through the same transformer', async () => {
    const fakeModal = createFakeTransformerModal();
    const item2 = itemLight('southItemId2', 'item2');
    modalService.mockClosedModal(fakeModal, {
      ...itemTransformer,
      id: 'temp_1',
      source: { type: 'south', south: south1, items: [item2], excludedItems: [] }
    });
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south1 });
    await expect.element(tester.status).toHaveTextContent('1 of 2 items sent');

    await tester.root.getByRole('button', { name: 'Add an exception' }).click();

    // the south has no group
    expect(fakeModal.prepareForCreation.mock.lastCall![5]).toEqual({ dataSourceType: 'south', south: south1, selection: 'items' });
    await expect.element(tester.exceptions).toHaveLength(1);
    await expect.element(tester.exceptions.first()).toMatchTextContent(/item1, item2/);
    await tester.saveButton.click();
    const source = itemTransformer.source;
    if (source.type !== 'south') throw new Error('Expected a south source');
    expect(activeModal.close).toHaveBeenCalledWith({
      saved: [{ ...itemTransformer, source: { ...source, items: [...source.items, item2] } }],
      removed: []
    });
  });

  test('should add an exception for a group when the south has groups', async () => {
    southConnectorService.findById.mockReturnValue(of({ ...testData.south.list[0], groups: [buildSouthItemGroup('groupId1', 'Group 1')] }));
    const fakeModal = createFakeTransformerModal();
    modalService.mockDismissedModal(fakeModal);
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south1 });
    await expect.element(tester.status).toHaveTextContent('1 of 2 items sent');

    await tester.root.getByRole('button', { name: 'Add an exception' }).click();

    expect(fakeModal.prepareForCreation.mock.lastCall![5]).toEqual({ dataSourceType: 'south', south: south1, selection: 'group' });
    await expect.element(tester.exceptions).toHaveLength(1);
  });

  test('should list a group exception and the first items of an items exception', async () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map(name => itemLight(name, name));
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south1 }, [
      { ...itemTransformer, source: { type: 'south', south: south1, items, excludedItems: [] } },
      { ...itemTransformer, id: 'group', source: { type: 'south', south: south1, group: { id: 'groupId1', name: 'Group 1' }, items: [] } }
    ]);

    await expect.element(tester.exceptions).toHaveLength(2);
    await expect.element(tester.exceptions.nth(0)).toMatchTextContent(/Items\s*a, b, c \+2/);
    await expect.element(tester.exceptions.nth(1)).toMatchTextContent(/Group\s*Group 1/);
  });

  test('should edit and remove an exception', async () => {
    const fakeModal = createFakeTransformerModal();
    const edited = { ...apiTransformer, source: { type: 'oibus-api' as const, dataSourceId: 'other' } };
    modalService.mockClosedModal(fakeModal, edited);
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'oibus-api', south: null });

    await expect.element(tester.title).toHaveTextContent('OIBus API data source');
    await expect.element(tester.meta).toHaveTextContent('Data source of North 1');
    await expect.element(tester.root.getByText('Data sources handled differently')).toBeVisible();
    await expect.element(tester.exceptions.first()).toMatchTextContent(/Data source\s*dataSourceId1\s*my transformer 2/);
    // the OIBus API has no item
    await expect.element(tester.root.getByCss('#toggle-items')).not.toBeInTheDocument();
    await expect.element(tester.status).toHaveTextContent('');

    await tester.root.getByRole('button', { name: 'Edit the exception for dataSourceId1' }).click();

    expect(fakeModal.prepareForEdition).toHaveBeenCalledWith(
      testData.south.listLight,
      testData.scanMode.list,
      testData.certificates.list,
      [itemTransformer.transformer],
      ['file'],
      apiTransformer
    );
    await expect.element(tester.exceptions.first()).toMatchTextContent(/Data source\s*other/);

    await tester.root.getByRole('button', { name: 'Remove the exception for other' }).click();

    await expect.element(tester.noException).toBeVisible();
    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({ saved: [], removed: [apiTransformer] });
  });

  test('should add an exception for an OIBus API data source', async () => {
    const fakeModal = createFakeTransformerModal();
    modalService.mockDismissedModal(fakeModal);
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'oibus-api', south: null });

    await tester.root.getByRole('button', { name: 'Add an exception' }).click();

    expect(fakeModal.prepareForCreation.mock.lastCall![5]).toEqual({ dataSourceType: 'oibus-api', selection: 'data-source' });
  });

  test('should show the items left out of a transformer, and send them through it again', async () => {
    const item3 = itemLight('southItemId3', 'item3');
    const source = south2Transformer.source;
    if (source.type !== 'south') throw new Error('Expected a south source');
    const transformer = { ...south2Transformer, source: { ...source, excludedItems: [item3] } };
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south2 }, [transformer]);

    await expect.element(tester.exceptions.first()).toMatchTextContent(/Item\s*item3\s*Not sent\s*Left out of my transformer 3/);
    await expect.element(tester.status).toHaveTextContent('1 of 2 items sent');
    await expect.element(tester.root.getByRole('button', { name: 'Edit the exception for item3' })).not.toBeInTheDocument();

    await tester.root.getByRole('button', { name: 'Remove the exception for item3' }).click();

    await expect.element(tester.noException).toBeVisible();
    await expect.element(tester.status).toMatchTextContent(/2 of 2 items sent\s*· 1 change\(s\)/);
  });

  test('should tell the transformer an item left out goes through instead', async () => {
    const item3 = itemLight('southItemId3', 'item3');
    const source = south2Transformer.source;
    if (source.type !== 'south') throw new Error('Expected a south source');
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south2 }, [
      { ...south2Transformer, source: { ...source, excludedItems: [item3] } },
      { ...itemTransformer, source: { type: 'south', south: south2, items: [item3], excludedItems: [] } }
    ]);

    await expect.element(tester.exceptions).toHaveLength(2);
    await expect.element(tester.exceptions.nth(0)).toMatchTextContent(/Item\s*item3\s*my transformer 1\s*Left out of my transformer 3/);
  });

  test('should show every item of a south with the transformer it goes through', async () => {
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south1 });
    const toggle = tester.root.getByCss('#toggle-items');
    await expect.element(toggle).toHaveTextContent('See every item');
    await expect.element(tester.root.getByCss('oi-north-south-transformers')).not.toBeInTheDocument();

    await toggle.click();

    await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.element(tester.root.getByCss('oi-north-south-transformers')).toBeVisible();
    await toggle.click();
    await expect.element(toggle).toHaveTextContent('See every item');
  });

  test('should leave an item out of a transformer and remove one from its items', async () => {
    const item1 = itemLight('southItemId1', 'item1');
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south2 });

    tester.component.excludeItem({ transformer: south2Transformer, item: item1 });
    await expect.element(tester.exceptions.first()).toMatchTextContent(/Item\s*item1/);

    // removing the last item of a transformer removes it, as it would apply to all the items
    tester.component.removeItem({ transformer: itemTransformer, item: item1 });
    await tester.saveButton.click();
    const changes = activeModal.close.mock.lastCall![0];
    expect(changes.removed).toEqual([itemTransformer]);

    // items of other sources are not changed
    tester.component.excludeItem({ transformer: apiTransformer, item: item1 });
    tester.component.removeItem({ transformer: apiTransformer, item: item1 });
  });

  test('should keep a transformer with its other items when one is removed', async () => {
    const items = [itemLight('a', 'a'), itemLight('b', 'b')];
    const transformer: TransformerDTOWithOptions = {
      ...itemTransformer,
      source: { type: 'south', south: south1, items, excludedItems: [] }
    };
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south1 }, [transformer]);

    tester.component.removeItem({ transformer, item: items[0] });

    await expect.element(tester.exceptions.first()).toMatchTextContent(/Items\s*b\s/);
  });

  test('should show the setpoints without exception', async () => {
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'oianalytics-setpoint', south: null }, [], false);

    await expect.element(tester.title).toHaveTextContent('OIAnalytics setpoints');
    await expect.element(tester.noDefault).toBeVisible();
    await expect.element(tester.root.getByCss('#exceptions')).not.toBeInTheDocument();
    // the changes are kept until the North is saved
    await expect.element(tester.saveButton).toHaveTextContent('OK');
  });

  test('should open the audit history of a saved transformer', async () => {
    const fakeModal = createMock(AuditHistoryModalComponent);
    modalService.mockClosedModal(fakeModal);
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south2 });

    await tester.root.getByRole('button', { name: 'View transformer audit history' }).click();

    expect(fakeModal.prepare).toHaveBeenCalledWith('north_transformer', 'northTransformerId3');
  });

  test('should not open the audit history of a transformer not saved', async () => {
    const tester = new EditNorthSourceModalComponentTester(
      { dataSourceType: 'south', south: south2 },
      testData.north.list[0].transformers,
      false
    );

    await expect.element(tester.defaults).toHaveLength(1);
    await expect.element(tester.root.getByRole('button', { name: 'View transformer audit history' })).not.toBeInTheDocument();
  });

  test('should cancel, after confirmation when something changed', async () => {
    const tester = new EditNorthSourceModalComponentTester({ dataSourceType: 'south', south: south2 });
    expect(tester.component.canDismiss()).toBe(true);

    await tester.root.getByRole('button', { name: 'Cancel' }).click();
    expect(activeModal.dismiss).toHaveBeenCalled();

    await tester.root.getByRole('button', { name: 'Stop sending all the data through this transformer' }).click();
    const canDismiss = tester.component.canDismiss();
    expect(typeof canDismiss === 'boolean' ? canDismiss : await firstValueFrom(canDismiss)).toBe(true);
    expect(unsavedChangesConfirmationService.confirmUnsavedChanges).toHaveBeenCalled();
  });
});

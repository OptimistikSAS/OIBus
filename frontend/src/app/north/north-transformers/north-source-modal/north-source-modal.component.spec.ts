import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, isObservable, of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { ItemLightDTO, SouthConnectorItemDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildSouthItemGroup } from '../../../../test/builders';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { EngineService } from '../../../services/engine.service';
import { HistoryQueryService } from '../../../services/history-query.service';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { TransformerService } from '../../../services/transformer.service';
import { AuditHistoryModalComponent } from '../../../shared/audit-history-modal/audit-history-modal.component';
import { MockModalService, provideModalTesting } from '../../../shared/mock-modal.service.testing';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { NorthSourceContext, NorthSourceModalComponent } from './north-source-modal.component';

const toItemLight = (item: SouthConnectorItemDTO): ItemLightDTO => ({
  id: item.id,
  name: item.name,
  enabled: item.enabled,
  createdBy: item.createdBy,
  updatedBy: item.updatedBy,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

class NorthSourceModalComponentTester {
  readonly fixture = TestBed.createComponent(NorthSourceModalComponent);
  readonly component = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading');
  readonly coverage = this.root.getByCss('#source-coverage');
  readonly rules = this.root.getByRole('list', { name: 'Transformers of the source' }).getByRole('listitem');
  readonly ruleToggles = this.root.getByCss('.rule-toggle');
  readonly editor = this.root.getByCss('oi-north-transformer-editor');
  readonly leftOut = this.root.getByCss('.rule-left-out');
  readonly noRule = this.root.getByCss('#no-rule');
  readonly addForAllData = this.root.getByRole('button', { name: 'Choose a transformer for all the data' });
  readonly addException = this.root.getByRole('button', { name: 'Add an exception' });
  readonly stopSending = this.root.getByRole('button', { name: 'Stop sending this source' });
  readonly doneButton = this.root.getByRole('button', { name: 'Done' });
  readonly saveButton = this.root.getByCss('#save-button');

  prepare(context: Partial<NorthSourceContext> = {}) {
    this.component.prepare({
      dataSourceType: 'south',
      south: testData.south.listLight[0],
      northTransformers: north.transformers,
      southConnectors: testData.south.listLight,
      scanModes: testData.scanMode.list,
      certificates: testData.certificates.list,
      transformers: north.transformers.map(transformer => transformer.transformer),
      supportedOutputTypes: testData.north.manifest.types,
      directSave: true,
      send: false,
      ...context
    });
  }

  rule(text: string) {
    return this.rules.filter({ hasText: text });
  }
}

let north: NorthConnectorDTO;

describe('NorthSourceModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let southConnectorService: MockObject<SouthConnectorService>;
  let unsavedChangesConfirmationService: MockObject<UnsavedChangesConfirmationService>;
  let modalService: MockModalService<AuditHistoryModalComponent>;
  let itemTransformer: TransformerDTOWithOptions;
  let apiTransformer: TransformerDTOWithOptions;
  let south2Transformer: TransformerDTOWithOptions;

  beforeEach(() => {
    // North 1 sends one of the two items of South 1, all the items of South 2 and one data source of the OIBus API
    north = structuredClone(testData.north.list[0]);
    [itemTransformer, apiTransformer, south2Transformer] = north.transformers;
    activeModal = createMock(NgbActiveModal);
    southConnectorService = createMock(SouthConnectorService);
    southConnectorService.findById.mockImplementation(southId => of(testData.south.list.find(south => south.id === southId)!));
    southConnectorService.getSouthManifest.mockReturnValue(of(testData.south.manifest));
    unsavedChangesConfirmationService = createMock(UnsavedChangesConfirmationService);
    unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(false));
    // the services of the editor: the copy of another transformer and the test panel
    const northConnectorService = createMock(NorthConnectorService);
    northConnectorService.list.mockReturnValue(of(testData.north.listLight));
    const historyQueryService = createMock(HistoryQueryService);
    historyQueryService.list.mockReturnValue(of([]));
    const transformerService = createMock(TransformerService);
    transformerService.getInputTemplate.mockReturnValue(of({ type: 'file', data: '', description: '' }));
    const engineService = createMock(EngineService, { info$: of(testData.engine.oIBusInfo) });
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: HistoryQueryService, useValue: historyQueryService },
        { provide: TransformerService, useValue: transformerService },
        { provide: EngineService, useValue: engineService },
        { provide: UnsavedChangesConfirmationService, useValue: unsavedChangesConfirmationService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  test('should list the transformers of a south, how many of its items are sent and what to add', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();

    await expect.element(tester.title).toHaveTextContent('South 1');
    await expect.element(tester.root.getByCss('#source-type')).toHaveTextContent('Folder scanner');
    await expect.element(tester.coverage).toMatchTextContent(/1 of 2 items sent\s*See every item/);
    await expect.element(tester.rules).toHaveLength(1);
    await expect.element(tester.rules).toMatchTextContent(/Items\s*item1\s*my transformer 1/);
    // only some items are sent: a transformer can be chosen for all of them
    await expect.element(tester.addForAllData).toBeVisible();
    await expect.element(tester.addException).toBeVisible();
    await expect.element(tester.stopSending).toBeVisible();
    await expect.element(tester.saveButton).toHaveTextContent('Save');
  });

  test('should list the transformer for all the data first, the items left out under it, and never used ones', async () => {
    if (south2Transformer.source.type !== 'south') throw new Error('Expected a south source');
    const item3 = toItemLight(testData.south.list[1].items[0]);
    south2Transformer.source.excludedItems = [item3];
    const items: TransformerDTOWithOptions = {
      ...itemTransformer,
      id: 'items',
      source: { ...south2Transformer.source, items: [item3], excludedItems: [] }
    };
    // a second transformer for the same items is never used: the first one applies first
    const unused: TransformerDTOWithOptions = { ...items, id: 'unused' };
    north.transformers = [items, south2Transformer, unused];
    const tester = new NorthSourceModalComponentTester();
    tester.prepare({ south: testData.south.listLight[1], directSave: false });

    await expect.element(tester.rules).toHaveLength(3);
    await expect.element(tester.rules.first()).toMatchTextContent(/All the items\s*my transformer 3/);
    await expect.element(tester.leftOut).toMatchTextContent(/Left out\s*item3\s*my transformer 1/);
    await expect.element(tester.rule('Never used')).toHaveLength(1);
    await expect.element(tester.rules.nth(2)).toMatchTextContent(/Items\s*item3/);
    await expect.element(tester.addForAllData).not.toBeInTheDocument();
    await expect.element(tester.saveButton).toHaveTextContent('OK');

    // without the transformers of item3, it is no longer sent
    tester.component.remove(items);
    tester.component.remove(unused);
    await expect.element(tester.leftOut).toMatchTextContent(/item3\s*Not sent/);
    await tester.root.getByRole('button', { name: 'Send item3 through my transformer 3 again' }).click();
    await expect.element(tester.leftOut).not.toBeInTheDocument();

    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({
      saved: [{ ...south2Transformer, source: { ...south2Transformer.source, excludedItems: [] } }],
      removed: [items, unused]
    });
  });

  test('should list the transformers of the OIBus API', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare({ dataSourceType: 'oibus-api', south: null });

    await expect.element(tester.title).toHaveTextContent('OIBus API data source');
    await expect.element(tester.coverage).not.toBeInTheDocument();
    await expect.element(tester.rules).toMatchTextContent(/Data source\s*dataSourceId1\s*my transformer 2/);
    expect(southConnectorService.findById).not.toHaveBeenCalled();

    await tester.addException.click();
    expect(tester.component.editorSetup()?.preset).toEqual({ dataSourceType: 'oibus-api', selection: 'data-source' });
  });

  test('should list the setpoints, without exception', async () => {
    north.transformers = [{ ...apiTransformer, id: 'setpoints', source: { type: 'oianalytics-setpoint' } }];
    const tester = new NorthSourceModalComponentTester();
    tester.prepare({ dataSourceType: 'oianalytics-setpoint', south: null });

    await expect.element(tester.rules).toMatchTextContent(/All the setpoints\s*my transformer 2/);
    await expect.element(tester.addException).not.toBeInTheDocument();
  });

  test('should open one transformer at a time, applied as it was when unchanged', async () => {
    if (south2Transformer.source.type !== 'south') throw new Error('Expected a south source');
    const group: TransformerDTOWithOptions = {
      ...apiTransformer,
      id: 'group',
      source: { ...south2Transformer.source, group: { id: 'g', name: 'G' } }
    };
    north.transformers = [south2Transformer, group];
    const tester = new NorthSourceModalComponentTester();
    tester.prepare({ south: testData.south.listLight[1] });
    const [first, second] = [tester.ruleToggles.first(), tester.ruleToggles.nth(1)];

    await first.click();
    await expect.element(first).toHaveAttribute('aria-expanded', 'true');
    await expect.element(tester.editor).toHaveLength(1);
    expect(tester.component.editorSetup()?.edited).toBe(south2Transformer);

    // opening another one applies the first one
    await second.click();
    await expect.element(first).toHaveAttribute('aria-expanded', 'false');
    await expect.element(second).toHaveAttribute('aria-expanded', 'true');
    await second.click();
    await expect.element(tester.editor).not.toBeInTheDocument();

    await first.click();
    await tester.doneButton.click();
    await expect.element(tester.editor).not.toBeInTheDocument();

    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({ saved: [], removed: [] });
  });

  test('should collapse a transformer from its data step, without going to the transformer step', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    const toggle = tester.ruleToggles.first();
    await toggle.click();
    await tester.root.getByCss('#change-data').click();

    await toggle.click();

    await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect.element(tester.editor).not.toBeInTheDocument();
    expect(tester.component.changes()).toEqual({ saved: [], removed: [] });
  });

  test('should close the editor of a transformer without applying it', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    await tester.ruleToggles.first().click();

    await tester.root.getByRole('button', { name: 'Cancel' }).first().click();

    await expect.element(tester.editor).not.toBeInTheDocument();
  });

  test('should apply a changed transformer, and save it with the source', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    await tester.ruleToggles.first().click();
    const edited = { ...itemTransformer, options: { changed: true } };

    tester.component.apply(edited);

    await expect.element(tester.editor).not.toBeInTheDocument();
    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({ saved: [edited], removed: [] });
  });

  test('should add a transformer for all the data, or an exception, its data chosen first', async () => {
    southConnectorService.findById.mockReturnValue(of({ ...testData.south.list[0], groups: [buildSouthItemGroup('groupId1', 'Group 1')] }));
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();

    await tester.addForAllData.click();
    await expect.element(tester.root.getByCss('#new-rule')).toMatchTextContent('New transformer');
    expect(tester.component.editorSetup()).toEqual(
      expect.objectContaining({
        edited: null,
        existingTransformers: north.transformers,
        preset: { dataSourceType: 'south', south: testData.south.listLight[0] }
      })
    );
    // the actions to add show once the new transformer is applied
    await expect.element(tester.addException).not.toBeInTheDocument();
    tester.component.closeEditor();

    // South 1 now has a group: it is proposed first
    await tester.addException.click();
    expect(tester.component.editorSetup()?.preset).toEqual({
      dataSourceType: 'south',
      south: testData.south.listLight[0],
      selection: 'group'
    });
  });

  test('should show the transformer of a new one before adding it', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    await tester.stopSending.click();
    await tester.addForAllData.click();

    // saving from its data step shows the transformer it would be added with
    await tester.saveButton.click();
    expect(activeModal.close).not.toHaveBeenCalled();
    await expect.element(tester.editor.getByRole('button', { name: '2 Transformer' })).toHaveAttribute('aria-current', 'step');
    expect(tester.component.changes()).toEqual({ saved: [], removed: [itemTransformer] });
  });

  test('should add the items of a new transformer to the one handling items the same way', async () => {
    if (itemTransformer.source.type !== 'south') throw new Error('Expected a south source');
    const item2 = toItemLight(testData.south.list[0].items[1]);
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    await tester.addException.click();

    tester.component.apply({ ...itemTransformer, id: 'temp_1', source: { ...itemTransformer.source, items: [item2] } });

    await expect.element(tester.rules).toHaveLength(1);
    await expect.element(tester.rules).toMatchTextContent(/item1, item2/);
    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({
      saved: [{ ...itemTransformer, source: { ...itemTransformer.source, items: [...itemTransformer.source.items, item2] } }],
      removed: []
    });
  });

  test('should open a new transformer for all the data of a source not sent yet', async () => {
    north.transformers = [];
    const tester = new NorthSourceModalComponentTester();
    tester.prepare({ south: testData.south.listLight[2], send: true });

    await expect.element(tester.root.getByCss('#new-rule')).toBeVisible();
    await expect.element(tester.editor).toBeVisible();
    await expect.element(tester.stopSending).not.toBeInTheDocument();
  });

  test('should remove a transformer, and stop sending the source', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    await tester.ruleToggles.first().click();

    await tester.root.getByRole('button', { name: 'Remove my transformer 1' }).click();
    await expect.element(tester.rules).toHaveLength(0);
    await expect.element(tester.editor).not.toBeInTheDocument();
    // nothing is sent: saving stops sending the source, unless it is sent again
    await expect
      .element(tester.noRule)
      .toMatchTextContent(/Not sent to this North\s*Once saved, none of the data of this source reaches this North any more./);
    await expect.element(tester.coverage).not.toBeInTheDocument();
    await expect.element(tester.stopSending).not.toBeInTheDocument();
    await expect.element(tester.addForAllData).toBeVisible();
    await expect.element(tester.addException).toBeVisible();

    await tester.saveButton.click();
    expect(activeModal.close).toHaveBeenCalledWith({ saved: [], removed: [itemTransformer] });
  });

  test('should stop sending the source', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();

    await tester.stopSending.click();

    await expect.element(tester.rules).toHaveLength(0);
    expect(tester.component.changes()).toEqual({ saved: [], removed: [itemTransformer] });
  });

  test('should restore the transformers of a source no longer sent', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    await tester.stopSending.click();

    await tester.root.getByRole('button', { name: 'Restore the transformers' }).click();

    await expect.element(tester.rules).toHaveLength(1);
    await expect.element(tester.noRule).not.toBeInTheDocument();
    expect(tester.component.changes()).toEqual({ saved: [], removed: [] });
  });

  test('should tell a source not sent yet, without restoring anything', async () => {
    north.transformers = [];
    const tester = new NorthSourceModalComponentTester();
    tester.prepare({ south: testData.south.listLight[2] });

    await expect.element(tester.noRule).toMatchTextContent(/None of the data of this source reaches this North yet./);
    await expect.element(tester.root.getByRole('button', { name: 'Restore the transformers' })).not.toBeInTheDocument();
  });

  test('should show every item with its transformer, its changes applied to the source', async () => {
    if (itemTransformer.source.type !== 'south') throw new Error('Expected a south source');
    const item2 = toItemLight(testData.south.list[0].items[1]);
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    const toggle = tester.root.getByRole('button', { name: 'See every item' });

    await toggle.click();
    await expect.element(tester.root.getByCss('oi-north-south-transformers')).toBeVisible();

    // an item added to the transformer, then removed
    tester.component.apply({ ...itemTransformer, source: { ...itemTransformer.source, items: [...itemTransformer.source.items, item2] } });
    tester.component.removeItem({ transformer: tester.component.rules()[0], item: item2 });
    expect(tester.component.rules()[0].source).toEqual(itemTransformer.source);
    // the last item removed removes the transformer
    tester.component.removeItem({ transformer: tester.component.rules()[0], item: itemTransformer.source.items[0] });
    expect(tester.component.rules()).toEqual([]);

    // an item left out of the transformer of its south
    tester.component.rules.set([south2Transformer]);
    tester.component.excludeItem({ transformer: south2Transformer, item: item2 });
    expect(tester.component.rules()[0].source).toEqual(expect.objectContaining({ excludedItems: [item2] }));

    // a transformer opened from its item closes the items
    tester.component.editItemTransformer(tester.component.rules()[0]);
    await expect.element(tester.root.getByCss('oi-north-south-transformers')).not.toBeInTheDocument();
    await expect.element(tester.editor).toBeVisible();
  });

  test('should show the audit trail of a saved transformer only', async () => {
    const fakeModal = createMock(AuditHistoryModalComponent);
    modalService.mockOpenModal(fakeModal, of());
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();

    await tester.root.getByRole('button', { name: 'Audit trail of my transformer 1' }).click();
    expect(fakeModal.prepare).toHaveBeenCalledWith('north_transformer', 'northTransformerId1');

    tester.component.rules.set([{ ...itemTransformer, id: 'temp_1' }]);
    await expect.element(tester.root.getByRole('button', { name: 'Audit trail of my transformer 1' })).not.toBeInTheDocument();
  });

  test('should not show the audit trail when the changes are saved with the North', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare({ directSave: false });

    await expect.element(tester.rules).toHaveLength(1);
    await expect.element(tester.root.getByRole('button', { name: 'Audit trail of my transformer 1' })).not.toBeInTheDocument();
  });

  test('should cancel, once confirmed when something changed', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    expect(tester.component.canDismiss()).toBe(true);

    await tester.root.getByRole('button', { name: 'Close' }).click();
    expect(activeModal.dismiss).toHaveBeenCalled();

    await tester.stopSending.click();
    const result = tester.component.canDismiss();
    expect(isObservable(result) && (await firstValueFrom(result))).toBe(false);
    expect(unsavedChangesConfirmationService.confirmUnsavedChanges).toHaveBeenCalled();
  });

  test('should not save while the transformer edited is not valid', async () => {
    const tester = new NorthSourceModalComponentTester();
    tester.prepare();
    // a new exception starts with its data, which is not chosen yet
    await tester.addException.click();

    await tester.saveButton.click();

    expect(activeModal.close).not.toHaveBeenCalled();
    await expect.element(tester.editor).toBeVisible();
  });
});

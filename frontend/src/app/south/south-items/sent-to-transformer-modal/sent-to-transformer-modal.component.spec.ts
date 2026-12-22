import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { SouthConnectorItemCommandDTO } from '@oibus/shared/api/south-connector.model';
import { SourceOriginSouthDTO, TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildTransformerWithSecret } from '../../../../test/builders';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { EngineService } from '../../../services/engine.service';
import { RoutedSouthItem } from '../south-item-routes';
import { SentToRoute } from '../south-item-sent-to/south-item-sent-to.component';
import { SentToTransformerContext, SentToTransformerModalComponent } from './sent-to-transformer-modal.component';

const southId = testData.south.list[0].id;
const [north1, north2] = testData.north.list;
const fileTransformer = testData.transformers.customList[1];
const southSource = north1.transformers[0].source as SourceOriginSouthDTO;
const item1: RoutedSouthItem = {
  id: 'southItemId1',
  name: 'item1',
  settings: testData.south.itemCommand.settings,
  groupId: null,
  groupName: null
};
const item2: RoutedSouthItem = { ...item1, id: 'southItemId2', name: 'item2', groupId: 'group1', groupName: 'GroupA' };
const otherItems: Array<SouthConnectorItemCommandDTO> = [
  { ...testData.south.itemCommand, id: 'southItemId3', name: 'item3', groupId: 'group1', groupName: 'GroupA' },
  { ...testData.south.itemCommand, id: 'southItemId4', name: 'item4', groupId: null, groupName: null }
];

/** The standard transformer sending files as they are: suggested to send the files of the south */
const fileToFile: TransformerDTO = {
  id: 'file-to-file',
  type: 'standard',
  functionName: 'file-to-file',
  inputType: 'file',
  outputType: 'file',
  manifest: fileTransformer.manifest
};

/** A transformer of a North applying to all the items of the tested south */
const southTransformer: TransformerDTOWithOptions = {
  id: 'south',
  transformer: fileTransformer,
  options: {},
  source: { ...southSource, items: [] }
};

/** The route of the item to North 2, which it does not reach */
const notSent = (overrides: Partial<SentToRoute> = {}): SentToRoute => ({
  north: { ...north2, transformers: [] },
  acceptedTypes: ['file'],
  routing: null,
  attachment: null,
  scopes: ['item', 'south'],
  transformers: [fileTransformer, fileToFile],
  ...overrides
});

class SentToTransformerModalComponentTester {
  readonly fixture = TestBed.createComponent(SentToTransformerModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 4 });
  readonly transformer = this.root.getByLabelText('Transformer', { exact: true });
  readonly addButton = this.root.getByRole('button', { name: 'Add', exact: true });
  readonly updateButton = this.root.getByRole('button', { name: 'Update', exact: true });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
  readonly itemScope = this.root.getByRole('radio', { name: 'This item' });
  readonly groupScope = this.root.getByRole('radio', { name: 'Its group (GroupA)' });
  readonly southScope = this.root.getByRole('radio', { name: 'All the items of the south' });
  readonly impact = this.root.getByCss('#attachment-impact');
  readonly takesOver = this.root.getByCss('#attachment-takes-over');

  constructor(context: Partial<SentToTransformerContext> = {}) {
    const item = context.item ?? item1;
    this.fixture.componentInstance.prepare({
      route: notSent(),
      item,
      southId,
      items: [
        { ...testData.south.itemCommand, id: item.id, name: item.name, groupId: item.groupId, groupName: item.groupName },
        ...otherItems
      ],
      dataType: 'file',
      ...context
    });
  }

  async selectTransformer(name: RegExp) {
    await this.transformer.selectOptions(this.root.getByRole('option', { name }));
  }
}

describe('SentToTransformerModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    // used by the form of the options
    const engineService = createMock(EngineService, { info$: of(testData.engine.oIBusInfo) });
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: EngineService, useValue: engineService }
      ]
    });
  });

  test('should send the item to a north through the transformer suggested', async () => {
    const tester = new SentToTransformerModalComponentTester();

    await expect.element(tester.title).toHaveTextContent('Send the item to North 2');
    // the item has no group: its transformer applies to it, or to all the items of the south
    await expect.element(tester.itemScope).toBeChecked();
    await expect.element(tester.southScope).toBeInTheDocument();
    await expect.element(tester.groupScope).not.toBeInTheDocument();
    await expect.element(tester.transformer).toHaveDisplayValue('File (suggested)');
    await expect.element(tester.root.getByCss('#transformer-description')).toMatchTextContent(/^\s*Sends the files as they are/);
    await expect.element(tester.takesOver).not.toBeInTheDocument();

    await tester.addButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ northId: 'northId2', scope: 'item', transformerId: 'file-to-file', options: {} });
  });

  test('should send the item through another transformer than the one suggested', async () => {
    const tester = new SentToTransformerModalComponentTester();

    await tester.selectTransformer(/^my transformer 2/);
    await tester.addButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: {} });
  });

  test('should require a transformer when none is suggested', async () => {
    const tester = new SentToTransformerModalComponentTester({ route: notSent({ transformers: [fileTransformer] }) });

    await tester.addButton.click();

    await expect.element(tester.root.getByCss('#transformer-required')).toBeVisible();
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should tell how many other items a transformer of the whole south also sends', async () => {
    const tester = new SentToTransformerModalComponentTester();

    await tester.southScope.click();

    await expect.element(tester.impact).toMatchTextContent(/Also sends 2 other item\(s\) not sent to this north yet/);
  });

  test('should send the items of the group of the item', async () => {
    const tester = new SentToTransformerModalComponentTester({ item: item2, route: notSent({ scopes: ['item', 'group', 'south'] }) });

    await tester.groupScope.click();
    await expect.element(tester.impact).toMatchTextContent(/Also sends 1 other item\(s\) not sent to this north yet/);
    await tester.addButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ northId: 'northId2', scope: 'group', transformerId: 'file-to-file', options: {} });
  });

  test('should take over the transformer the item is sent through', async () => {
    const tester = new SentToTransformerModalComponentTester({
      item: item2,
      route: notSent({ routing: { transformer: southTransformer, level: 'south' }, scopes: ['item', 'group'] })
    });

    await expect.element(tester.title).toHaveTextContent('Send the item to North 2 through another transformer');
    await expect.element(tester.southScope).not.toBeInTheDocument();
    await expect.element(tester.takesOver).toMatchTextContent(/It takes over the current transformer of this item\./);
  });

  test('should change the transformer attached to the item on the north', async () => {
    const tester = new SentToTransformerModalComponentTester({
      route: notSent({
        routing: {
          transformer: {
            ...southTransformer,
            source: { ...southSource, items: [{ ...southSource.items[0], id: item1.id!, name: item1.name }] }
          },
          level: 'item'
        },
        scopes: ['item']
      })
    });

    await expect.element(tester.title).toHaveTextContent('Edit the transformer to North 2');
    await expect.element(tester.transformer).toHaveDisplayValue('my transformer 2');
    await expect.element(tester.takesOver).not.toBeInTheDocument();
    await tester.updateButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: {} });
  });

  test('should keep the secrets of the transformer attached to the item, unless another one is chosen', async () => {
    const withSecret = buildTransformerWithSecret(fileTransformer);
    const routing: SentToRoute['routing'] = {
      transformer: {
        ...southTransformer,
        id: 'northTransformerId1',
        transformer: withSecret,
        options: { token: '' },
        source: { ...southSource, items: [{ ...southSource.items[0], id: item1.id!, name: item1.name }] }
      },
      level: 'item'
    };
    const tester = new SentToTransformerModalComponentTester({
      route: notSent({ routing, scopes: ['item'], transformers: [withSecret, fileToFile] })
    });
    await expect.element(tester.transformer).toHaveDisplayValue('my transformer 2');
    await tester.updateButton.click();
    await tester.selectTransformer(/^File/);
    await tester.updateButton.click();

    const attachment = { northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: { token: '' } };
    expect(activeModal.close.mock.calls).toEqual([
      [{ ...attachment, retrieveSecretsFromTransformer: 'northTransformerId1' }],
      [{ ...attachment, transformerId: 'file-to-file', options: {} }]
    ]);
  });

  test('should edit the transformer attached', async () => {
    const tester = new SentToTransformerModalComponentTester({
      route: notSent({ attachment: { northId: 'northId2', scope: 'south', transformerId: 'transformerId2', options: {} } })
    });

    await expect.element(tester.title).toHaveTextContent('Edit the transformer to North 2');
    await expect.element(tester.southScope).toBeChecked();
    await expect.element(tester.transformer).toHaveDisplayValue('my transformer 2');
    await tester.itemScope.click();
    await tester.updateButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: {} });
  });

  test('should tell when no transformer can send the item to a north', async () => {
    const tester = new SentToTransformerModalComponentTester({ route: notSent({ transformers: [] }) });

    await expect.element(tester.root.getByCss('#no-transformer')).toBeVisible();
    await expect.element(tester.addButton).not.toBeInTheDocument();
    await tester.cancelButton.click();

    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});

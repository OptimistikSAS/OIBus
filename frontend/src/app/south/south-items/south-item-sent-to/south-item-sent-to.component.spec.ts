import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { SouthConnectorItemCommandDTO, SouthItemNorthTransformerCommandDTO } from '@oibus/shared/api/south-connector.model';
import { SourceOriginSouthDTO, TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildTransformerWithSecret } from '../../../../test/builders';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { TransformerService } from '../../../services/transformer.service';
import { MockModalService, provideModalTesting } from '../../../shared/mock-modal.service.testing';
import { SentToTransformerModalComponent } from '../sent-to-transformer-modal/sent-to-transformer-modal.component';
import { RoutedSouthItem } from '../south-item-routes';
import { SouthItemSentToComponent } from './south-item-sent-to.component';

const southId = testData.south.list[0].id;
const [north1, north2] = testData.north.list;
const fileTransformer = testData.transformers.customList[1];
// North 1 sends item1 through "my transformer 1", attached to it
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

/** A transformer of a North applying to all the items of the tested south, or of a group of it */
const southTransformer = (id: string, groupId?: string): TransformerDTOWithOptions => ({
  id,
  transformer: fileTransformer,
  options: {},
  source: { ...southSource, items: [], group: groupId ? { id: groupId, name: 'GroupA' } : undefined }
});

class SouthItemSentToComponentTester {
  readonly fixture = TestBed.createComponent(SouthItemSentToComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly rows = this.root.getByRole('listitem');
  constructor(options: { item?: RoutedSouthItem; attachments?: Array<SouthItemNorthTransformerCommandDTO> } = {}) {
    this.fixture.componentRef.setInput('southId', southId);
    this.fixture.componentRef.setInput('item', options.item ?? item1);
    this.fixture.componentRef.setInput('manifest', testData.south.manifest);
    this.fixture.componentRef.setInput('items', [options.item ?? item1, ...otherItems]);
    this.fixture.componentRef.setInput('attachments', options.attachments ?? []);
  }

  row(northName: string) {
    return this.rows.filter({ hasText: northName });
  }

  send(northName: string) {
    return this.root.getByRole('button', { name: `Send the item to ${northName}`, exact: true });
  }

  change(northName: string) {
    return this.root.getByRole('button', { name: `Send the item to ${northName} through another transformer` });
  }

  edit(northName: string) {
    return this.root.getByRole('button', { name: `Edit the transformer to ${northName}` });
  }

  remove(northName: string) {
    return this.root.getByRole('button', { name: `Remove the transformer to ${northName}` });
  }

  get attachments() {
    return this.fixture.componentInstance.attachments();
  }
}

describe('SouthItemSentToComponent', () => {
  let norths: Array<NorthConnectorDTO>;
  let transformerService: MockObject<TransformerService>;
  let modalService: MockModalService<SentToTransformerModalComponent>;

  beforeEach(() => {
    norths = [north1, north2];
    transformerService = createMock(TransformerService);
    transformerService.list.mockReturnValue(of([...testData.transformers.customList, fileToFile]));
    const northConnectorService = createMock(NorthConnectorService);
    northConnectorService.list.mockImplementation(() =>
      of(testData.north.listLight.filter(light => norths.some(north => north.id === light.id)))
    );
    northConnectorService.findById.mockImplementation((northId: string) => of(norths.find(north => north.id === northId)!));
    northConnectorService.getNorthManifest.mockImplementation((type: OIBusNorthType) => of({ ...testData.north.manifest, id: type }));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: TransformerService, useValue: transformerService }
      ]
    });
  });

  beforeEach(() => {
    modalService = TestBed.inject(MockModalService);
  });

  test('should list the norths, with the transformer the item is sent through', async () => {
    const tester = new SouthItemSentToComponentTester();

    await expect.element(tester.rows).toHaveLength(2);
    // the type of the North after its name
    await expect.element(tester.row('North 1').getByCss('.oi-sent-to-type')).toHaveTextContent('File writer');
    await expect.element(tester.row('North 1')).toMatchTextContent(/Through my transformer 1, attached to this item\s*Sent/);
    await expect
      .element(tester.row('North 2'))
      .toMatchTextContent(/DisabledNo transformer of this north applies to this item\.\s*Not sent/);
    await expect.element(tester.send('North 2')).toBeVisible();
    // a transformer attached to the item on the North can be changed from here too
    await expect.element(tester.change('North 1')).toBeVisible();
  });

  test('should send the item to a north through the transformer chosen in a modal', async () => {
    const tester = new SouthItemSentToComponentTester({ item: item2 });
    const attachment: SouthItemNorthTransformerCommandDTO = {
      northId: 'northId2',
      scope: 'group',
      transformerId: 'file-to-file',
      options: {}
    };
    const transformerModal = createMock(SentToTransformerModalComponent);
    modalService.mockClosedModal(transformerModal, attachment);

    await tester.send('North 2').click();

    expect(transformerModal.prepare).toHaveBeenCalledWith({
      route: expect.objectContaining({
        north: expect.objectContaining({ id: 'northId2' }),
        routing: null,
        attachment: null,
        scopes: ['item', 'group', 'south']
      }),
      item: item2,
      southId,
      items: [item2, ...otherItems],
      dataType: 'file'
    });
    // the transformers taking the files of the south and giving a type the North accepts
    const route = transformerModal.prepare.mock.calls[0][0].route;
    expect(route.transformers.map(transformer => transformer.id)).toEqual(['transformerId2', 'file-to-file']);
    expect(tester.attachments).toEqual([attachment]);
    await expect.element(tester.row('North 2')).toMatchTextContent(/attached to its group \(GroupA\)\s*Added with this item/);
  });

  test('should not send the item when the modal is cancelled', async () => {
    const tester = new SouthItemSentToComponentTester();
    modalService.mockDismissedModal(createMock(SentToTransformerModalComponent));

    await tester.send('North 2').click();

    expect(tester.attachments).toEqual([]);
  });

  test('should only offer the scopes taking over the transformer of the item', async () => {
    norths = [{ ...north1, transformers: [southTransformer('south')] }];
    const tester = new SouthItemSentToComponentTester({ item: item2 });
    await expect.element(tester.row('North 1')).toMatchTextContent(/attached to all the items of the south/);
    const transformerModal = createMock(SentToTransformerModalComponent);
    modalService.mockDismissedModal(transformerModal);

    await tester.change('North 1').click();

    expect(transformerModal.prepare.mock.calls[0][0].route.scopes).toEqual(['item', 'group']);
  });

  test('should change the transformer attached to the item on the north', async () => {
    norths = [
      {
        ...north1,
        transformers: [
          { ...southTransformer('item'), source: { ...southSource, items: [{ ...southSource.items[0], id: item2.id!, name: item2.name }] } }
        ]
      }
    ];
    const tester = new SouthItemSentToComponentTester({ item: item2 });
    const transformerModal = createMock(SentToTransformerModalComponent);
    modalService.mockDismissedModal(transformerModal);

    await tester.change('North 1').click();

    expect(transformerModal.prepare.mock.calls[0][0].route.scopes).toEqual(['item']);
  });

  test('should only offer the item scope over a transformer of its group', async () => {
    norths = [{ ...north1, transformers: [southTransformer('group', 'group1')] }];
    const tester = new SouthItemSentToComponentTester({ item: item2 });
    const transformerModal = createMock(SentToTransformerModalComponent);
    modalService.mockDismissedModal(transformerModal);

    await tester.change('North 1').click();

    expect(transformerModal.prepare.mock.calls[0][0].route.scopes).toEqual(['item']);
  });

  test('should edit and remove a transformer to attach', async () => {
    const tester = new SouthItemSentToComponentTester({
      attachments: [{ northId: 'northId2', scope: 'south', transformerId: 'transformerId2', options: {} }]
    });
    await expect.element(tester.row('North 2')).toMatchTextContent(/attached to all the items of the south\s*Added with this item/);
    const transformerModal = createMock(SentToTransformerModalComponent);
    modalService.mockClosedModal(transformerModal, { northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: {} });

    await tester.edit('North 2').click();

    expect(transformerModal.prepare.mock.calls[0][0].route.attachment).toEqual({
      northId: 'northId2',
      scope: 'south',
      transformerId: 'transformerId2',
      options: {}
    });
    expect(tester.attachments).toEqual([{ northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: {} }]);

    await tester.remove('North 2').click();

    expect(tester.attachments).toEqual([]);
    await expect.element(tester.row('North 2')).toMatchTextContent(/Not sent/);
  });

  test('should offer to test the item through the transformer it is sent with to each north', async () => {
    const tester = new SouthItemSentToComponentTester({
      attachments: [{ northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: { name: 'attached' } }]
    });
    await expect.element(tester.rows).toHaveLength(2);

    expect(tester.fixture.componentInstance.testTransformers()).toEqual([
      {
        key: 'northId1',
        label: 'North 1 · my transformer 1',
        transformer: { transformer: north1.transformers[0].transformer, options: north1.transformers[0].options }
      },
      {
        key: 'northId2',
        label: 'North 2 · my transformer 2',
        transformer: { transformer: testData.transformers.customList[1], options: { name: 'attached' } }
      }
    ]);
  });

  test('should test the item with the secrets of the transformer it is sent with', async () => {
    const withSecret = { ...north1.transformers[0], transformer: buildTransformerWithSecret(north1.transformers[0].transformer) };
    norths = [{ ...north1, transformers: [withSecret] }, north2];
    const tester = new SouthItemSentToComponentTester({
      attachments: [
        {
          northId: 'northId2',
          scope: 'item',
          transformerId: 'transformerId2',
          options: {},
          retrieveSecretsFromTransformer: 'northTransformerId5'
        }
      ]
    });
    await expect.element(tester.rows).toHaveLength(2);

    expect(tester.fixture.componentInstance.testTransformers().map(choice => choice.transformer.retrieveSecretsFromTransformer)).toEqual([
      withSecret.id,
      'northTransformerId5'
    ]);
  });

  test('should highlight the north the item is tested through', async () => {
    const tester = new SouthItemSentToComponentTester();
    await expect.element(tester.rows).toHaveLength(2);
    await expect.element(tester.root.getByCss('.oi-sent-to-tested')).not.toBeInTheDocument();

    tester.fixture.componentRef.setInput('testedNorthId', 'northId2');

    await expect.element(tester.row('North 2')).toHaveClass('oi-sent-to-tested');
    await expect.element(tester.row('North 2').getByCss('#tested-north')).toHaveTextContent('In the test');
    await expect.element(tester.row('North 1')).not.toHaveClass('oi-sent-to-tested');
  });

  test('should tell when there is no north', async () => {
    norths = [];
    const tester = new SouthItemSentToComponentTester();

    await expect
      .element(tester.root.getByCss('#no-north'))
      .toHaveTextContent('There is no north connector to send the data of this item to.');
  });
});

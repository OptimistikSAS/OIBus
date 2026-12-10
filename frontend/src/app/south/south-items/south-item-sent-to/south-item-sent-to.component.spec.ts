import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { SouthConnectorItemCommandDTO, SouthItemNorthTransformerCommandDTO } from '@oibus/shared/api/south-connector.model';
import { SourceOriginSouthDTO, TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { TransformerService } from '../../../services/transformer.service';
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
  readonly picker = this.root.getByCss('#attachment-form');
  readonly transformer = this.root.getByLabelText('Transformer', { exact: true });
  readonly addButton = this.root.getByRole('button', { name: 'Add', exact: true });
  readonly updateButton = this.root.getByRole('button', { name: 'Update', exact: true });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
  readonly itemScope = this.root.getByRole('radio', { name: 'This item' });
  readonly groupScope = this.root.getByRole('radio', { name: 'Its group (GroupA)' });
  readonly southScope = this.root.getByRole('radio', { name: 'All the items of the south' });
  readonly impact = this.root.getByCss('#attachment-impact');
  readonly takesOver = this.root.getByCss('#attachment-takes-over');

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

  async selectTransformer(name: RegExp) {
    await this.transformer.selectOptions(this.root.getByRole('option', { name }));
  }

  get attachments() {
    return this.fixture.componentInstance.attachments();
  }
}

describe('SouthItemSentToComponent', () => {
  let norths: Array<NorthConnectorDTO>;
  let transformerService: MockObject<TransformerService>;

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
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: TransformerService, useValue: transformerService }
      ]
    });
  });

  test('should list the norths, with the transformer the item is sent through', async () => {
    const tester = new SouthItemSentToComponentTester();

    await expect.element(tester.rows).toHaveLength(2);
    await expect.element(tester.row('North 1')).toMatchTextContent(/Through my transformer 1, attached to this item\s*Sent/);
    await expect
      .element(tester.row('North 2'))
      .toMatchTextContent(/DisabledNo transformer of this north applies to this item\.\s*Not sent/);
    await expect.element(tester.send('North 2')).toBeVisible();
    // a transformer attached to the item is changed from the North
    await expect.element(tester.change('North 1')).not.toBeInTheDocument();
  });

  test('should send the item to a north through the transformer suggested', async () => {
    const tester = new SouthItemSentToComponentTester();

    await tester.send('North 2').click();

    // the item has no group: its transformer applies to it, or to all the items of the south
    await expect.element(tester.itemScope).toBeChecked();
    await expect.element(tester.southScope).toBeInTheDocument();
    await expect.element(tester.groupScope).not.toBeInTheDocument();
    // the transformers taking the files of the south and giving a type the North accepts, the suggested one chosen
    await expect.element(tester.root.getByRole('option', { name: /^my transformer 2/ })).toBeInTheDocument();
    await expect.element(tester.root.getByRole('option', { name: /^my transformer 1/ })).not.toBeInTheDocument();
    await expect.element(tester.transformer).toHaveDisplayValue('File (as is, renamed or converted) (suggested)');
    await expect.element(tester.root.getByCss('#transformer-description')).toMatchTextContent(/^\s*Sends the files as they are/);
    await expect.element(tester.send('North 2')).not.toBeInTheDocument();

    await tester.addButton.click();

    expect(tester.attachments).toEqual([{ northId: 'northId2', scope: 'item', transformerId: 'file-to-file', options: {} }]);
    await expect.element(tester.picker).not.toBeInTheDocument();
    await expect
      .element(tester.row('North 2'))
      .toMatchTextContent(/Through File \(as is, renamed or converted\), attached to this item\s*Added with this item/);
  });

  test('should send the item through another transformer than the one suggested', async () => {
    const tester = new SouthItemSentToComponentTester();
    await tester.send('North 2').click();

    await tester.selectTransformer(/^my transformer 2/);
    await tester.addButton.click();

    expect(tester.attachments).toEqual([{ northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: {} }]);
  });

  test('should require a transformer when none is suggested', async () => {
    transformerService.list.mockReturnValue(of(testData.transformers.customList));
    const tester = new SouthItemSentToComponentTester();
    await tester.send('North 2').click();

    await tester.addButton.click();

    await expect.element(tester.root.getByCss('#transformer-required')).toBeVisible();
    expect(tester.attachments).toEqual([]);
  });

  test('should tell how many other items a transformer of the whole south also sends', async () => {
    const tester = new SouthItemSentToComponentTester();
    await tester.send('North 2').click();

    await tester.southScope.click();

    await expect.element(tester.impact).toMatchTextContent(/Also sends 2 other item\(s\) not sent to this north yet/);
  });

  test('should send the items of the group of the item', async () => {
    const tester = new SouthItemSentToComponentTester({ item: item2 });
    await tester.send('North 2').click();

    await tester.groupScope.click();
    await expect.element(tester.impact).toMatchTextContent(/Also sends 1 other item\(s\) not sent to this north yet/);
    await tester.addButton.click();

    expect(tester.attachments).toEqual([{ northId: 'northId2', scope: 'group', transformerId: 'file-to-file', options: {} }]);
    await expect.element(tester.row('North 2')).toMatchTextContent(/attached to its group \(GroupA\)/);
  });

  test('should only offer the scopes taking over the transformer of the item', async () => {
    norths = [{ ...north1, transformers: [southTransformer('south')] }];
    const tester = new SouthItemSentToComponentTester({ item: item2 });
    await expect.element(tester.row('North 1')).toMatchTextContent(/attached to all the items of the south/);

    await tester.change('North 1').click();

    await expect.element(tester.itemScope).toBeInTheDocument();
    await expect.element(tester.groupScope).toBeInTheDocument();
    await expect.element(tester.southScope).not.toBeInTheDocument();
    await expect.element(tester.takesOver).toMatchTextContent(/It takes over the current transformer of this item\./);
  });

  test('should only offer the item scope over a transformer of its group', async () => {
    norths = [{ ...north1, transformers: [southTransformer('group', 'group1')] }];
    const tester = new SouthItemSentToComponentTester({ item: item2 });

    await tester.change('North 1').click();

    await expect.element(tester.itemScope).toBeInTheDocument();
    await expect.element(tester.groupScope).not.toBeInTheDocument();
  });

  test('should edit and remove a transformer to attach', async () => {
    const tester = new SouthItemSentToComponentTester({
      attachments: [{ northId: 'northId2', scope: 'south', transformerId: 'transformerId2', options: {} }]
    });
    await expect.element(tester.row('North 2')).toMatchTextContent(/attached to all the items of the south\s*Added with this item/);

    await tester.edit('North 2').click();
    await expect.element(tester.southScope).toBeChecked();
    await expect.element(tester.transformer).toHaveDisplayValue('my transformer 2');
    await tester.itemScope.click();
    await tester.updateButton.click();
    expect(tester.attachments).toEqual([{ northId: 'northId2', scope: 'item', transformerId: 'transformerId2', options: {} }]);

    await tester.edit('North 2').click();
    await tester.cancelButton.click();
    await expect.element(tester.picker).not.toBeInTheDocument();
    await tester.remove('North 2').click();

    expect(tester.attachments).toEqual([]);
    await expect.element(tester.row('North 2')).toMatchTextContent(/Not sent/);
  });

  test('should tell when no transformer can send the item to a north', async () => {
    norths = [{ ...north2, transformers: [] }];
    transformerService.list.mockReturnValue(of([]));
    const tester = new SouthItemSentToComponentTester();

    await tester.send('North 2').click();

    await expect.element(tester.root.getByCss('#no-transformer')).toBeVisible();
    await expect.element(tester.addButton).not.toBeInTheDocument();
  });

  test('should tell when there is no north', async () => {
    norths = [];
    const tester = new SouthItemSentToComponentTester();

    await expect
      .element(tester.root.getByCss('#no-north'))
      .toHaveTextContent('There is no north connector to send the data of this item to.');
  });
});

import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { ItemLightDTO, SouthConnectorItemDTO } from '@oibus/shared/api/south-connector.model';
import {
  CustomTransformerDTO,
  SourceOriginSouthDTO,
  StandardTransformerDTO,
  TransformerDTOWithOptions
} from '@oibus/shared/api/transformer.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildSouthItemGroup, buildTransformerWithSecret } from '../../../../test/builders';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { EngineService } from '../../../services/engine.service';
import { HistoryQueryService } from '../../../services/history-query.service';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { TransformerService } from '../../../services/transformer.service';
import { DefaultValidationErrorsComponent } from '../../../shared/default-validation-errors/default-validation-errors.component';
import { NorthTransformerEditorComponent, TransformerSourcePreset } from './north-transformer-editor.component';

/** The south of a saved source: without the item counts of the list, which the API refuses */
const { itemCount: _itemCount, enabledItemCount: _enabledItemCount, ...savedSouth } = testData.south.listLight[0];
const recordListToMqtt: StandardTransformerDTO = {
  id: 'record-list-to-mqtt',
  type: 'standard',
  functionName: 'record-list-to-mqtt',
  inputType: 'record-list',
  outputType: 'mqtt',
  manifest: {
    type: 'object',
    key: 'options',
    translationKey: '',
    attributes: [
      {
        type: 'string',
        key: 'topic',
        translationKey: 'configuration.oibus.manifest.transformers.record-list-to-modbus.mapping.point-id',
        defaultValue: null,
        validators: [{ type: 'REQUIRED', arguments: [] }],
        displayProperties: { row: 0, columns: 4, displayInViewMode: true }
      }
    ],
    enablingConditions: [],
    validators: [],
    displayProperties: { visible: true, wrapInBox: false }
  }
};

const anyToMqtt: StandardTransformerDTO = {
  ...recordListToMqtt,
  id: 'any-to-mqtt',
  functionName: 'file-to-mqtt',
  inputType: 'file',
  manifest: { ...recordListToMqtt.manifest, attributes: [] }
};

const items: Array<SouthConnectorItemDTO> = testData.south.list[0].items;

function toItemLight(item: SouthConnectorItemDTO): ItemLightDTO {
  return {
    id: item.id,
    name: item.name,
    enabled: item.enabled,
    createdBy: item.createdBy,
    updatedBy: item.updatedBy,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

class NorthTransformerEditorComponentTester {
  readonly fixture = TestBed.createComponent(NorthTransformerEditorComponent);
  readonly component = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly source = this.root.getByLabelText('Source', { exact: true });
  readonly steps = this.root.getByRole('navigation', { name: 'Steps of the transformer' });
  readonly dataStep = this.root.getByRole('button', { name: '1 Data' });
  readonly transformerStep = this.root.getByRole('button', { name: '2 Transformer' });
  readonly nextButton = this.root.getByRole('button', { name: 'Next' });
  readonly backButton = this.root.getByRole('button', { name: 'Back' });
  readonly changeData = this.root.getByRole('button', { name: 'Change', exact: true });
  readonly scopeSummary = this.root.getByCss('#scope-summary-text');
  // the data step
  readonly allItems = this.root.getByRole('radio', { name: /^All the items/ });
  readonly groupItems = this.root.getByRole('radio', { name: /^The items of a group/ });
  readonly chosenItems = this.root.getByRole('radio', { name: /^Chosen items/ });
  readonly allDataSources = this.root.getByRole('radio', { name: /^All the data sources/ });
  readonly oneDataSource = this.root.getByRole('radio', { name: /^One data source/ });
  readonly apiDataSource = this.root.getByRole('textbox', { name: 'API data source' });
  readonly group = this.root.getByCss('#group');
  readonly leaveOut = this.root.getByRole('button', { name: 'Leave some items out' });
  readonly keepAll = this.root.getByRole('button', { name: "Don't leave any item out" });
  readonly itemSearch = this.root.getByLabelText('Search items...');
  readonly selectionCount = this.root.getByCss('.selection-count');
  readonly impact = this.root.getByCss('#transformer-impact');
  // the transformer step
  readonly output = this.root.getByRole('radiogroup', { name: 'Transformer' });
  readonly outputs = this.output.getByRole('radio');
  readonly selectedOutput = this.output.getByRole('radio', { checked: true });
  readonly description = this.root.getByCss('#transformer-description');
  readonly topic = this.root.getByRole('textbox', { name: /Point ID/ });
  readonly copyExisting = this.root.getByRole('button', { name: 'Copy from another North or history query' });
  readonly chooseFromList = this.root.getByRole('button', { name: 'Choose from the list' });
  readonly modeFromNorth = this.root.getByRole('button', { name: 'From a North connector' });
  readonly testPanel = this.root.getByCss('oi-north-transformer-test');
  readonly saveButton = this.root.getByRole('button', { name: 'Done' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
  /** The transformers applied, and the cancellations */
  readonly applied = vi.fn();
  readonly cancelled = vi.fn();

  constructor() {
    this.component.applied.subscribe(transformer => this.applied(transformer));
    this.component.cancelled.subscribe(() => this.cancelled());
  }

  prepareForCreation(supportedOutputTypes: Array<string> = ['mqtt'], preset: TransformerSourcePreset | null = null) {
    this.component.prepareForCreation(
      testData.south.listLight,
      testData.scanMode.list,
      testData.certificates.list,
      [recordListToMqtt, anyToMqtt],
      supportedOutputTypes,
      preset
    );
  }

  /** Creates a transformer for a south, all its items unless the preset tells otherwise */
  prepareForSouth(preset: Partial<TransformerSourcePreset> = {}) {
    this.prepareForCreation(['mqtt'], { dataSourceType: 'south', south: testData.south.listLight[0], ...preset });
  }

  prepareForEdition(transformer: TransformerDTOWithOptions) {
    this.component.prepareForEdition(
      testData.south.listLight,
      testData.scanMode.list,
      testData.certificates.list,
      [recordListToMqtt, anyToMqtt],
      ['mqtt'],
      transformer
    );
  }

  /** Chooses the source, then goes to the transformer step */
  async chooseSource(source: string) {
    await this.source.selectOptions(source);
    await this.nextButton.click();
  }

  outputCard(name: string) {
    return this.output.getByRole('radio', { name, exact: true });
  }

  item(name: string) {
    return this.root.getByRole('checkbox', { name, exact: true });
  }
}

describe('NorthTransformerEditorComponent', () => {
  let southConnectorService: MockObject<SouthConnectorService>;
  let northConnectorService: MockObject<NorthConnectorService>;

  beforeEach(() => {
    southConnectorService = createMock(SouthConnectorService);
    southConnectorService.findById.mockImplementation(southId =>
      of({ ...testData.south.list.find(south => south.id === southId)!, groups: [buildSouthItemGroup('groupId1', 'Group 1')] })
    );

    // Services used by the "copy from existing" picker (rendered once the user leaves the 'new' creation mode).
    northConnectorService = createMock(NorthConnectorService);
    const historyQueryService = createMock(HistoryQueryService);
    northConnectorService.list.mockReturnValue(of(testData.north.listLight));
    northConnectorService.findById.mockReturnValue(of(testData.north.list[0]));
    historyQueryService.list.mockReturnValue(of([]));

    // Services used by the embedded transformer-test panel (rendered once a transformer is selected).
    const transformerService = createMock(TransformerService);
    transformerService.getInputTemplate.mockReturnValue(of({ type: 'record-list', data: '[]', description: '' }));
    southConnectorService.getSouthManifest.mockReturnValue(of(testData.south.manifest));

    const engineService = createMock(EngineService, { info$: of(testData.engine.oIBusInfo) });
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        { provide: EngineService, useValue: engineService },
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: TransformerService, useValue: transformerService },
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: HistoryQueryService, useValue: historyQueryService }
      ]
    });

    TestBed.createComponent(DefaultValidationErrorsComponent);
  });

  test('should cancel', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();

    await tester.cancelButton.click();

    expect(tester.cancelled).toHaveBeenCalled();
  });

  test('should choose the data first, then the transformer and its options, the test beside them', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
    // the transformer is chosen once the data is
    await expect.element(tester.transformerStep).toBeDisabled();
    await expect.element(tester.saveButton).not.toBeInTheDocument();

    await tester.nextButton.click();
    await expect.element(tester.root.getByText('Choose a source', { exact: true })).toBeVisible();
    await expect.element(tester.output).not.toBeInTheDocument();

    await tester.chooseSource('OIAnalytics setpoints');
    await expect.element(tester.transformerStep).toHaveAttribute('aria-current', 'step');
    await expect.element(tester.topic).toBeVisible();
    // the options are tried out right away
    await expect
      .element(tester.root.getByRole('complementary', { name: 'Testing transformer' }).getByCss('oi-north-transformer-test'))
      .toBeVisible();
    await tester.topic.fill('my/topic');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({ source: { type: 'oianalytics-setpoint' }, options: { topic: 'my/topic' } })
    );
  });

  test('should go back to the data and keep the transformer chosen', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await tester.chooseSource('OIAnalytics setpoints');
    await tester.topic.fill('my/topic');

    await tester.backButton.click();
    await expect.element(tester.source.getByRole('option', { selected: true })).toHaveTextContent('OIAnalytics setpoints');
    await tester.nextButton.click();

    await expect.element(tester.topic).toHaveValue('my/topic');
  });

  test('should save on Enter', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await tester.chooseSource('OIAnalytics setpoints');
    await tester.topic.fill('my/topic');

    await userEvent.keyboard('{Enter}');

    expect(tester.applied).toHaveBeenCalledWith(expect.objectContaining({ options: { topic: 'my/topic' } }));
  });

  test('should list the transformers available for the source, the suggested one first, telling what the chosen one does', async () => {
    const custom = (name: string, description: string): CustomTransformerDTO => ({
      ...testData.transformers.customList[0],
      id: name,
      name,
      description,
      inputType: 'file',
      outputType: 'mqtt'
    });
    const tester = new NorthTransformerEditorComponentTester();
    tester.component.prepareForCreation(
      testData.south.listLight,
      testData.scanMode.list,
      testData.certificates.list,
      [custom('My transformer', 'Does something'), recordListToMqtt, anyToMqtt, custom('Undocumented', '')],
      ['mqtt']
    );

    await tester.chooseSource('OIBus API data source');

    await expect.element(tester.outputs).toHaveLength(3);
    await expect.element(tester.outputs.nth(0)).toMatchTextContent(/MQTT payloads\s*Suggested/);
    await expect.element(tester.outputCard('MQTT payloads')).toBeChecked();
    await expect
      .element(tester.description)
      .toHaveTextContent('Publishes each row of a CSV or JSON file as an MQTT message, with its topic and payload.');
    await expect.element(tester.outputCard('My transformer')).toMatchTextContent(/Custom/);

    await tester.outputCard('My transformer').click();
    await expect.element(tester.outputCard('My transformer')).toBeChecked();
    await expect.element(tester.outputCard('MQTT payloads')).not.toBeChecked();
    await expect.element(tester.description).toHaveTextContent('Does something');

    await tester.outputCard('Undocumented').click();
    await expect.element(tester.description).toHaveTextContent('No description');
  });

  test('should create a transformer for one data source of the OIBus API', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await tester.source.selectOptions('OIBus API data source');
    await expect.element(tester.allDataSources).toBeChecked();
    await expect.element(tester.apiDataSource).not.toBeInTheDocument();

    await tester.oneDataSource.click();
    // its id is required
    await expect.element(tester.transformerStep).toBeDisabled();
    await tester.nextButton.click();
    await expect.element(tester.oneDataSource).toBeChecked();
    await tester.apiDataSource.fill('my-source');
    await tester.nextButton.click();

    await expect.element(tester.scopeSummary).toHaveTextContent('Handles the data source my-source.');
    // only the transformers accepting any content are proposed
    await expect.element(tester.outputs).toHaveLength(1);
    await expect.element(tester.testPanel).toBeInTheDocument();
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith({
      id: expect.stringMatching(/^temp_/),
      source: { type: 'oibus-api', dataSourceId: 'my-source' },
      transformer: anyToMqtt,
      options: {}
    });
  });

  test('should create a transformer applying to every OIBus API data source', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();

    await tester.chooseSource('OIBus API data source');
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles all the data sources.');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(expect.objectContaining({ source: { type: 'oibus-api', dataSourceId: undefined } }));
  });

  test('should apply the transformer from the data step, without going to the transformer step', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForEdition({ id: 'northTransformerId1', transformer: anyToMqtt, options: {}, source: { type: 'oibus-api' } });
    await tester.root.getByCss('#change-data').click();
    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');

    expect(tester.component.apply()).toBe(true);

    expect(tester.applied).toHaveBeenCalledWith(expect.objectContaining({ id: 'northTransformerId1' }));
    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
  });

  test('should edit a transformer applying to every OIBus API data source', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForEdition({ id: 'northTransformerId1', transformer: anyToMqtt, options: {}, source: { type: 'oibus-api' } });

    // the transformer is edited first
    await expect.element(tester.transformerStep).toHaveAttribute('aria-current', 'step');
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles all the data sources.');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(expect.objectContaining({ source: { type: 'oibus-api', dataSourceId: undefined } }));
  });

  test('should create a transformer with an OIAnalytics setpoint source and options', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();

    await tester.chooseSource('OIAnalytics setpoints');
    // the setpoints are records
    await expect.element(tester.outputs).toHaveLength(1);
    await tester.topic.fill('my/topic');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({ source: { type: 'oianalytics-setpoint' }, transformer: recordListToMqtt, options: { topic: 'my/topic' } })
    );
  });

  test('should not show the data step for the setpoints, which have no data to choose', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation(['mqtt'], { dataSourceType: 'oianalytics-setpoint' });

    await expect.element(tester.steps).not.toBeInTheDocument();
    await expect.element(tester.backButton).not.toBeInTheDocument();
    await expect.element(tester.topic).toBeVisible();
  });

  test('should validate the transformer options', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await tester.chooseSource('OIAnalytics setpoints');

    await tester.saveButton.click();
    expect(tester.applied).not.toHaveBeenCalled();

    await tester.topic.fill('my/topic');
    await tester.saveButton.click();
    expect(tester.applied).toHaveBeenCalledWith(expect.objectContaining({ transformer: recordListToMqtt, options: { topic: 'my/topic' } }));
  });

  test('should create a transformer for all the items of a south connector', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();

    await tester.source.selectOptions('South 1 (Folder scanner)');
    await expect.element(tester.root.getByCss('#data-question')).toHaveTextContent('Which data of South 1 does this transformer handle?');
    await expect.element(tester.allItems).toBeChecked();
    await tester.nextButton.click();
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles all the items.');
    await tester.saveButton.click();

    expect(southConnectorService.findById).toHaveBeenCalledWith('southId1');
    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: 'south', south: savedSouth, group: undefined, items: [], excludedItems: [] }
      })
    );
  });

  test('should create a transformer for a group of a south connector', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();

    await tester.source.selectOptions('South 1 (Folder scanner)');
    await tester.groupItems.click();
    await tester.group.selectOptions('Group 1 · 0 item(s)');
    await tester.nextButton.click();
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles the items of Group 1.');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          type: 'south',
          south: savedSouth,
          group: { id: 'groupId1', name: 'Group 1' },
          items: [],
          excludedItems: []
        }
      })
    );
  });

  test('should create a transformer for chosen items of a south connector', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();

    await tester.source.selectOptions('South 1 (Folder scanner)');
    await tester.chosenItems.click();
    await tester.item('item2').click();
    await expect.element(tester.selectionCount).toHaveTextContent('1 of 2 items selected');
    await tester.nextButton.click();
    // a single item is told by its name
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles item2.');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: 'south', south: savedSouth, group: undefined, items: [toItemLight(items[1])], excludedItems: [] }
      })
    );
  });

  test('should search and filter the items as the south items list', async () => {
    const group = buildSouthItemGroup('groupId1', 'Group 1');
    const south = testData.south.list[0];
    if (south.type !== 'folder-scanner') throw new Error('Expected a folder scanner in the test data');
    const [item1, item2] = south.items;
    southConnectorService.findById.mockReturnValue(
      of({
        ...south,
        groups: [group],
        items: [
          { ...item1, group },
          { ...item2, enabled: false }
        ]
      })
    );
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await tester.source.selectOptions('South 1 (Folder scanner)');
    await tester.chosenItems.click();

    await tester.itemSearch.fill('item1');
    await expect.element(tester.item('item1')).toBeInTheDocument();
    await expect.element(tester.item('item2')).not.toBeInTheDocument();
    await tester.itemSearch.fill('');

    await tester.root.getByLabelText('Status').selectOptions('Disabled');
    await expect.element(tester.item('item1')).not.toBeInTheDocument();
    await expect.element(tester.item('item2')).toBeInTheDocument();
    await tester.root.getByLabelText('Status').selectOptions('All statuses');

    await tester.root.getByLabelText('Group').selectOptions('Group 1');
    await expect.element(tester.item('item1')).toBeInTheDocument();
    await expect.element(tester.item('item2')).not.toBeInTheDocument();
    await tester.root.getByLabelText('Group').selectOptions('None');
    await expect.element(tester.item('item1')).not.toBeInTheDocument();

    await tester.root.getByLabelText('Group').selectOptions('All groups');
    await tester.root.getByLabelText('Schedule').selectOptions(testData.scanMode.list[1].name);
    await expect.element(tester.item('item1')).not.toBeInTheDocument();
  });

  test('should edit a transformer with an OIBus API source', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForEdition({
      id: 'northTransformerId1',
      transformer: recordListToMqtt,
      options: { topic: 'my/topic' },
      source: { type: 'oibus-api', dataSourceId: 'dataSourceId' }
    });

    await expect.element(tester.scopeSummary).toHaveTextContent('Handles the data source dataSourceId.');
    // the edited transformer is listed, with its options, though it would not be proposed for files
    await expect.element(tester.topic).toHaveValue('my/topic');
    await tester.topic.fill('other/topic');

    await tester.changeData.click();
    await expect.element(tester.source).not.toBeInTheDocument();
    await expect.element(tester.oneDataSource).toBeChecked();
    // an exception stays an exception
    await expect.element(tester.allDataSources).not.toBeInTheDocument();
    await tester.apiDataSource.fill('other-source');
    await tester.nextButton.click();

    // the footer tells how much changed since the transformer was saved
    await expect.element(tester.root.getByCss('#change-count')).toHaveTextContent('2 change(s) since the transformer was saved');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith({
      id: 'northTransformerId1',
      source: { type: 'oibus-api', dataSourceId: 'other-source' },
      transformer: recordListToMqtt,
      options: { topic: 'other/topic' }
    });
  });

  test('should edit the items of a transformer without changing the edited transformer', async () => {
    const transformer: TransformerDTOWithOptions = {
      id: 'northTransformerId1',
      transformer: anyToMqtt,
      options: {},
      source: { type: 'south', south: testData.south.listLight[0], items: items.map(toItemLight) }
    };
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForEdition(transformer);

    await expect.element(tester.scopeSummary).toHaveTextContent('Handles 2 items.');
    await tester.dataStep.click();
    await expect.element(tester.chosenItems).toBeChecked();
    await expect.element(tester.allItems).not.toBeInTheDocument();
    await expect.element(tester.selectionCount).toHaveTextContent('2 of 2 items selected');
    await tester.item('item1').click();
    await tester.nextButton.click();
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'northTransformerId1',
        source: { type: 'south', south: savedSouth, group: undefined, items: [toItemLight(items[1])], excludedItems: [] }
      })
    );
    // the selection works on a copy of the edited transformer items
    expect(transformer.source.type === 'south' && transformer.source.items).toHaveLength(2);
  });

  test('should edit a transformer with a group and a disabled south', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForEdition({
      id: 'northTransformerId1',
      transformer: anyToMqtt,
      options: {},
      source: { type: 'south', south: testData.south.listLight[1], group: { id: 'groupId1', name: 'Group 1' }, items: [] }
    });

    await expect.element(tester.scopeSummary).toHaveTextContent('Handles the items of Group 1.');
    await tester.changeData.click();
    await expect.element(tester.groupItems).toBeChecked();
    await expect.element(tester.group.getByRole('option', { selected: true })).toMatchTextContent(/Group 1/);

    await tester.nextButton.click();
    await tester.saveButton.click();
    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({ source: expect.objectContaining({ group: { id: 'groupId1', name: 'Group 1' }, items: [] }) })
    );
  });

  test('should propose the obvious transformer of the source when it changes in the new creation mode', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await tester.chooseSource('OIAnalytics setpoints');
    // the only transformer producing MQTT payloads from records, as the setpoints are
    await expect.element(tester.selectedOutput).toHaveAccessibleName('MQTT payloads');

    await tester.backButton.click();
    await tester.chooseSource('OIBus API data source');
    await expect.element(tester.selectedOutput).toHaveAccessibleName('MQTT payloads');
    expect(tester.component.form.controls.transformer.value).toBe(anyToMqtt);
  });

  test('should open on the data of the south it is created for, all of it chosen', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForSouth();

    // the source is shown, not chosen
    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
    await expect.element(tester.source).not.toBeInTheDocument();
    await expect.element(tester.allItems).toBeChecked();

    await tester.nextButton.click();
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles all the items.');
    await expect.element(tester.selectedOutput).toHaveAccessibleName('MQTT payloads');
  });

  test('should open on the group or the items it is created for', async () => {
    const tester = new NorthTransformerEditorComponentTester();

    tester.prepareForSouth({ items: [toItemLight(items[1])] });
    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
    await expect.element(tester.chosenItems).toBeChecked();
    await tester.nextButton.click();
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles item2.');
    await tester.saveButton.click();
    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({ source: expect.objectContaining({ items: [toItemLight(items[1])], excludedItems: [] }) })
    );

    tester.prepareForSouth({ group: { id: 'groupId1', name: 'Group 1' } });
    await expect.element(tester.groupItems).toBeChecked();
    await tester.nextButton.click();
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles the items of Group 1.');
  });

  test('should choose the group of an exception first, and require it', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForSouth({ selection: 'group' });

    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
    await expect.element(tester.groupItems).toBeChecked();
    // an exception handles some of the items only
    await expect.element(tester.allItems).not.toBeInTheDocument();
    await expect.element(tester.impact).not.toBeInTheDocument();

    await tester.nextButton.click();

    await expect.element(tester.root.getByText('Select a group', { exact: true })).toBeVisible();
    await tester.group.selectOptions('Group 1 · 0 item(s)');
    await expect.element(tester.root.getByText('Select a group', { exact: true })).not.toBeInTheDocument();
    await tester.nextButton.click();
    await expect.element(tester.transformerStep).toHaveAttribute('aria-current', 'step');
  });

  test('should test the first item the transformer applies to, none when it applies to none', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    const testItem = tester.testPanel.getByLabelText('Item', { exact: true });

    tester.prepareForSouth({ items: [toItemLight(items[1])] });
    await tester.nextButton.click();
    await expect.element(testItem).toHaveValue('item2');

    // no item of the south is in the group
    tester.prepareForSouth({ group: { id: 'groupId1', name: 'Group 1' } });
    await tester.nextButton.click();
    await expect.element(testItem).toHaveValue('');
  });

  test('should open on all the data of the OIBus API, or on its data source for an exception', async () => {
    const tester = new NorthTransformerEditorComponentTester();

    tester.prepareForCreation(['mqtt'], { dataSourceType: 'oibus-api' });
    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
    await tester.nextButton.click();
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles all the data sources.');

    tester.prepareForCreation(['mqtt'], { dataSourceType: 'oibus-api', selection: 'data-source' });
    await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
    await expect.element(tester.oneDataSource).toBeChecked();
    await expect.element(tester.apiDataSource).toBeVisible();
  });

  test('should leave some items out of a transformer applying to all the items of a south connector', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    await tester.source.selectOptions('South 1 (Folder scanner)');

    await tester.leaveOut.click();
    await tester.item('item2').click();
    await expect.element(tester.selectionCount).toHaveTextContent('1 of 2 items left out');
    await tester.nextButton.click();
    await expect.element(tester.scopeSummary).toHaveTextContent('Handles all the items · 1 left out.');
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: 'south', south: savedSouth, group: undefined, items: [], excludedItems: [toItemLight(items[1])] }
      })
    );
  });

  test('should edit the items left out of a transformer applying to a group', async () => {
    const group = buildSouthItemGroup('groupId1', 'Group 1');
    const south = testData.south.list[0];
    if (south.type !== 'folder-scanner') throw new Error('Expected a folder scanner in the test data');
    southConnectorService.findById.mockReturnValue(of({ ...south, groups: [group], items: south.items.map(item => ({ ...item, group })) }));
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForEdition({
      id: 'northTransformerId1',
      transformer: anyToMqtt,
      options: {},
      source: {
        type: 'south',
        south: testData.south.listLight[0],
        group: { id: 'groupId1', name: 'Group 1' },
        items: [],
        excludedItems: items.map(toItemLight)
      }
    });

    await expect.element(tester.scopeSummary).toHaveTextContent('Handles the items of Group 1 · 2 left out.');
    await tester.changeData.click();
    await expect.element(tester.selectionCount).toHaveTextContent('2 of 2 items left out');
    await tester.item('item1').click();
    await tester.nextButton.click();
    await tester.saveButton.click();
    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({
        source: expect.objectContaining({ group: { id: 'groupId1', name: 'Group 1' }, excludedItems: [toItemLight(items[1])] })
      })
    );

    await tester.backButton.click();
    await tester.keepAll.click();
    await expect.element(tester.itemSearch).not.toBeInTheDocument();
    await expect.element(tester.leaveOut).toBeVisible();
    await tester.chosenItems.click();
    await expect.element(tester.selectionCount).toHaveTextContent('0 of 2 items selected');
    await expect.element(tester.leaveOut).not.toBeInTheDocument();
  });

  test('should leave out of a group only items of the group, kept when choosing another group', async () => {
    const group1 = buildSouthItemGroup('groupId1', 'Group 1');
    const group2 = buildSouthItemGroup('groupId2', 'Group 2');
    const south = testData.south.list[0];
    if (south.type !== 'folder-scanner') throw new Error('Expected a folder scanner in the test data');
    southConnectorService.findById.mockReturnValue(
      of({
        ...south,
        groups: [group1, group2],
        items: [
          { ...south.items[0], group: group1 },
          { ...south.items[1], group: group2 }
        ]
      })
    );
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForSouth({ selection: 'group' });

    // the items to leave out are those of the chosen group
    await expect.element(tester.group).toBeVisible();
    await expect.element(tester.leaveOut).not.toBeInTheDocument();
    await tester.group.selectOptions('Group 1 · 1 item(s)');
    await tester.leaveOut.click();
    await tester.item('item1').click();
    await expect.element(tester.selectionCount).toHaveTextContent('1 of 1 items left out');

    await tester.group.selectOptions('Group 2 · 1 item(s)');
    await expect.element(tester.selectionCount).toHaveTextContent('0 of 1 items left out');
    await tester.nextButton.click();
    await tester.saveButton.click();
    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({ source: expect.objectContaining({ group: { id: 'groupId2', name: 'Group 2' }, excludedItems: [] }) })
    );
  });

  test('should copy the transformer and its options from an existing attachment', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation(['file']);
    await tester.chooseSource('OIBus API data source');

    await tester.copyExisting.click();
    await expect.element(tester.modeFromNorth).toHaveAttribute('aria-pressed', 'true');
    await tester.root.getByLabelText('Select a source').selectOptions('North 1');
    await tester.root.getByLabelText('Transformer to copy').selectOptions('my transformer 2');
    await expect.element(tester.output).not.toBeInTheDocument();
    await expect.element(tester.testPanel).toBeInTheDocument();
    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { type: 'oibus-api', dataSourceId: undefined },
        transformer: testData.north.list[0].transformers[1].transformer,
        options: {}
      })
    );
  });

  test('should keep the secrets of the transformer copied, until choosing from the list again', async () => {
    const north = testData.north.list[0];
    const copied = {
      ...north.transformers[1],
      transformer: buildTransformerWithSecret(north.transformers[1].transformer),
      options: { token: '' }
    };
    northConnectorService.findById.mockReturnValue(of({ ...north, transformers: [copied] }));
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation(['file']);
    await tester.chooseSource('OIBus API data source');
    await tester.copyExisting.click();
    await tester.root.getByLabelText('Select a source').selectOptions('North 1');
    await tester.root.getByLabelText('Transformer to copy').selectOptions('my transformer 2');
    await expect.element(tester.testPanel).toBeInTheDocument();
    // told as when editing the transformer: a secret left empty is kept
    await expect.element(tester.root.getByCss('#token')).toHaveAttribute('placeholder');
    expect(tester.component.secretsSource()).toBe(copied.id);

    await tester.saveButton.click();
    expect(tester.applied).toHaveBeenCalledWith(expect.objectContaining({ retrieveSecretsFromTransformer: copied.id }));

    await tester.chooseFromList.click();
    expect(tester.component.copiedFrom()).toBeNull();
    expect(tester.component.secretsSource()).toBeUndefined();
  });

  test('should reset the copied transformer when choosing from the list again', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation(['file']);
    await tester.chooseSource('OIBus API data source');
    await tester.copyExisting.click();
    await tester.root.getByLabelText('Select a source').selectOptions('North 1');
    await tester.root.getByLabelText('Transformer to copy').selectOptions('my transformer 2');
    await expect.element(tester.testPanel).toBeInTheDocument();

    await tester.chooseFromList.click();

    await expect.element(tester.output).toBeVisible();
    await expect.element(tester.selectedOutput).not.toBeInTheDocument();
    await expect.element(tester.testPanel).not.toBeInTheDocument();
  });

  test('should not copy an existing transformer when editing one', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForEdition({ id: 'northTransformerId1', transformer: anyToMqtt, options: {}, source: { type: 'oibus-api' } });

    await expect.element(tester.output).toBeVisible();
    await expect.element(tester.copyExisting).not.toBeInTheDocument();
  });

  test('should tell when the transformer was changed', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    tester.prepareForCreation();
    expect(tester.component.isDirty()).toBe(false);

    await tester.source.selectOptions('OIAnalytics setpoints');

    expect(tester.component.isDirty()).toBe(true);
  });

  test('should apply an edited transformer left unchanged as it was', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    const transformer: TransformerDTOWithOptions = {
      id: 'northTransformerId1',
      transformer: anyToMqtt,
      options: {},
      source: { type: 'oibus-api' }
    };
    tester.prepareForEdition(transformer);

    await tester.saveButton.click();

    expect(tester.applied).toHaveBeenCalledWith(transformer);
  });

  test('should open as set up: a new transformer, or the edited one', async () => {
    const tester = new NorthTransformerEditorComponentTester();
    const setup = {
      southConnectors: testData.south.listLight,
      scanModes: testData.scanMode.list,
      certificates: testData.certificates.list,
      transformers: [recordListToMqtt, anyToMqtt],
      supportedOutputTypes: ['mqtt'],
      existingTransformers: [],
      edited: null,
      preset: { dataSourceType: 'oianalytics-setpoint' as const }
    };
    tester.fixture.componentRef.setInput('setup', setup);
    tester.fixture.detectChanges();
    await expect.element(tester.topic).toBeVisible();

    const edited = new NorthTransformerEditorComponentTester();
    edited.fixture.componentRef.setInput('setup', {
      ...setup,
      edited: { id: 'northTransformerId1', transformer: anyToMqtt, options: {}, source: { type: 'oibus-api' } }
    });
    edited.fixture.detectChanges();
    expect(edited.component.mode()).toBe('edit');
  });

  describe('what the transformer would send', () => {
    const south = testData.south.listLight[0];
    const southLink = (id: string, source: Partial<SourceOriginSouthDTO>): TransformerDTOWithOptions => ({
      id,
      transformer: anyToMqtt,
      options: {},
      source: { type: 'south', south, items: [], ...source }
    });
    /** Creates a transformer for all the items of the south, and opens its data */
    const prepare = async (tester: NorthTransformerEditorComponentTester, existing: Array<TransformerDTOWithOptions>) => {
      tester.component.existingTransformers.set(existing);
      tester.prepareForSouth();
      await expect.element(tester.dataStep).toHaveAttribute('aria-current', 'step');
    };

    test('should tell the items it would send, not sent today', async () => {
      const tester = new NorthTransformerEditorComponentTester();
      await prepare(tester, []);

      await expect.element(tester.impact).toHaveTextContent('2 item(s) will go through this transformer · 2 not sent today');
    });

    test('should tell the items keeping a transformer applying first', async () => {
      const tester = new NorthTransformerEditorComponentTester();
      await prepare(tester, [southLink('itemLevel', { items: [toItemLight(items[0])] })]);

      await expect
        .element(tester.impact)
        .toHaveTextContent('1 item(s) will go through this transformer · 1 not sent today · 1 keep a transformer applying to them first');
    });

    test('should tell the items it would take over from another transformer', async () => {
      const tester = new NorthTransformerEditorComponentTester();
      await prepare(tester, [southLink('southLevel', {})]);

      await tester.chosenItems.click();
      // no item chosen yet: nothing to tell
      await expect.element(tester.impact).not.toBeInTheDocument();
      await tester.item('item1').click();

      await expect
        .element(tester.impact)
        .toHaveTextContent('1 item(s) will go through this transformer · 1 switch from another transformer');
    });

    test('should warn when it would send nothing', async () => {
      const tester = new NorthTransformerEditorComponentTester();
      await prepare(tester, [southLink('southLevel', {}), southLink('southLevelAgain', {})]);

      await expect.element(tester.impact).toMatchTextContent('No item would go through this transformer');
    });

    test('should not go on with chosen items without any', async () => {
      const tester = new NorthTransformerEditorComponentTester();
      await prepare(tester, []);
      await tester.chosenItems.click();

      await tester.nextButton.click();

      await expect.element(tester.root.getByText('Select at least one item')).toBeVisible();
      await expect.element(tester.output).not.toBeInTheDocument();
      await tester.allItems.click();
      await expect.element(tester.root.getByText('Select at least one item')).not.toBeInTheDocument();
    });
  });
});

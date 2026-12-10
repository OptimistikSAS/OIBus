import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { SouthConnectorItemTestResult } from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions, TransformerDTO } from '@oibus/shared/api/transformer.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { EngineService } from '../../../services/engine.service';
import { HistoryQueryService } from '../../../services/history-query.service';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { provideCurrentUser } from '../../../shared/current-user-testing';
import SouthItemTestComponent, { ItemTestTransformer, ItemTestTransformerChoice } from './south-item-test.component';

const connectorCommand = testData.south.command;
const item = testData.south.itemCommand;
const manifest = testData.south.manifest;
const manifestWithoutHistory: SouthConnectorManifest = { ...manifest, modes: { ...manifest.modes, history: false } };

// a transformer with one option, "name"
const transformer: TransformerDTO = {
  ...testData.north.list[0].transformers[0].transformer,
  manifest: { ...testData.north.list[0].transformers[0].transformer.manifest, attributes: [manifest.items.rootAttribute.attributes[0]] }
};
// the transformer of a North the tested item is sent to
const northTransformer: ItemTestTransformer = { transformer, options: { name: 'configured' } };
const historyTransformer: HistoryTransformerDTOWithOptions = {
  ...testData.historyQueries.list[0].northTransformers[0],
  items: [],
  transformer,
  options: { name: 'history' }
};

const testResult: SouthConnectorItemTestResult = {
  raw: { type: 'record-list', content: [] },
  transformed: null,
  connectionDuration: 12,
  queryDuration: 34
};

interface TesterOptions {
  type?: 'south' | 'history-south';
  entityId?: string;
  manifest?: SouthConnectorManifest;
  inMemoryTransformers?: Array<HistoryTransformerDTOWithOptions> | null;
  transformer?: ItemTestTransformer | null;
  transformers?: Array<ItemTestTransformerChoice>;
}

class SouthItemTestComponentTester {
  readonly fixture = TestBed.createComponent(SouthItemTestComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  // runs the test, and cancels it while it runs
  readonly testButton = this.root.getByCss('#test-item');
  readonly dateRange = this.root.getByCss('oi-date-range-selector');
  readonly transformerSelect = this.root.getByLabelText('Transformer', { exact: true });
  readonly pipelineTransformer = this.root.getByCss('.pipeline-transformer');
  readonly optionsSummary = this.root.getByCss('.pipeline-options');
  readonly info = this.root.getByCss('.alert-primary');
  readonly error = this.root.getByCss('.alert-danger');
  readonly durations = this.root.getByText(/Connection: \d+ ms/);
  readonly result = this.root.getByCss('oi-transformer-test-result');
  readonly outdatedNotice = this.root.getByCss('#outdated-result');
  readonly runAgainButton = this.root.getByRole('button', { name: 'Run again' });
  readonly resultBlock = this.root.getByCss('.test-result');
  readonly truncatedNotice = this.root.getByCss('#truncated-result');

  constructor(options: TesterOptions = {}) {
    this.fixture.componentRef.setInput('type', options.type ?? 'south');
    this.fixture.componentRef.setInput('entityId', options.entityId ?? 'southId1');
    this.fixture.componentRef.setInput('fromSouth', 'southId2');
    this.fixture.componentRef.setInput('item', item);
    this.fixture.componentRef.setInput('connectorCommand', connectorCommand);
    this.fixture.componentRef.setInput('manifest', options.manifest ?? manifestWithoutHistory);
    this.fixture.componentRef.setInput('inMemoryTransformers', options.inMemoryTransformers ?? null);
    this.fixture.componentRef.setInput('transformer', options.transformer ?? null);
    this.fixture.componentRef.setInput('transformers', options.transformers ?? []);
  }
}

describe('SouthItemTestComponent', () => {
  let southConnectorService: MockObject<SouthConnectorService>;
  let historyQueryService: MockObject<HistoryQueryService>;

  beforeEach(() => {
    southConnectorService = createMock(SouthConnectorService);
    historyQueryService = createMock(HistoryQueryService);
    const engineService = createMock(EngineService);
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));

    southConnectorService.testItem.mockReturnValue(of(testResult));
    historyQueryService.testItem.mockReturnValue(of(testResult));
    historyQueryService.findById.mockReturnValue(of({ ...testData.historyQueries.list[0], northTransformers: [historyTransformer] }));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: HistoryQueryService, useValue: historyQueryService },
        { provide: EngineService, useValue: engineService }
      ]
    });
  });

  test('should test a south item raw, without a transformer to choose', async () => {
    const tester = new SouthItemTestComponentTester();

    await expect.element(tester.info).toHaveTextContent('Test results will appear here');
    await expect.element(tester.transformerSelect).not.toBeInTheDocument();
    await expect.element(tester.pipelineTransformer).not.toBeInTheDocument();
    await expect.element(tester.dateRange).not.toBeInTheDocument();
    await expect.element(tester.testButton).toHaveTextContent('Run test');

    await tester.testButton.click();

    expect(southConnectorService.testItem).toHaveBeenCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: undefined, transformer: undefined }
    );
  });

  test('should test a south item through the transformer given, with its options', async () => {
    const tester = new SouthItemTestComponentTester({ transformer: northTransformer });

    await expect.element(tester.transformerSelect).not.toBeInTheDocument();
    // the caller shows the transformer and edits its options
    await expect.element(tester.pipelineTransformer).not.toBeInTheDocument();

    await tester.testButton.click();

    expect(southConnectorService.testItem).toHaveBeenCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: undefined, transformer: { transformerId: 'transformerId1', options: { name: 'configured' } } }
    );
  });

  test('should test a south item raw or through the transformer of a north it is sent to, with its options as given', async () => {
    const tester = new SouthItemTestComponentTester({
      transformers: [
        { key: 'northId1', label: 'North 1 · my transformer 1', transformer: northTransformer },
        { key: 'northId2', label: 'North 2 · my transformer 1', transformer: { transformer, options: { name: 'other' } } }
      ]
    });

    const chosen: Array<string | null> = [];
    tester.fixture.componentInstance.transformerChosen.subscribe(key => chosen.push(key));
    await expect.element(tester.transformerSelect).toHaveDisplayValue('Raw (no transformer)');
    await tester.transformerSelect.selectOptions('North 2 · my transformer 1');
    // tested with the options of the transformer as the caller sets them
    await expect.element(tester.pipelineTransformer).not.toBeInTheDocument();
    expect(chosen).toEqual(['northId2']);
    await tester.testButton.click();

    expect(southConnectorService.testItem).toHaveBeenCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: undefined, transformer: { transformerId: 'transformerId1', options: { name: 'other' } } }
    );

    // the options of the transformer changed by the caller: the result is outdated, and the test runs with them
    tester.fixture.componentRef.setInput('transformers', [
      { key: 'northId1', label: 'North 1 · my transformer 1', transformer: northTransformer },
      { key: 'northId2', label: 'North 2 · my transformer 1', transformer: { transformer, options: { name: 'changed' } } }
    ]);
    await expect.element(tester.outdatedNotice).toBeVisible();
    await tester.runAgainButton.click();
    expect(southConnectorService.testItem).toHaveBeenLastCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: undefined, transformer: { transformerId: 'transformerId1', options: { name: 'changed' } } }
    );

    // the North no longer sends the item: back to the raw data
    tester.fixture.componentRef.setInput('transformers', [
      { key: 'northId1', label: 'North 1 · my transformer 1', transformer: northTransformer }
    ]);
    await expect.element(tester.transformerSelect).toHaveDisplayValue('Raw (no transformer)');
    expect(chosen).toEqual(['northId2', null]);

    // no North left to test through: none is tested, and the choice is not taken back when one is given again
    await tester.transformerSelect.selectOptions('North 1 · my transformer 1');
    await vi.waitFor(() => expect(chosen).toEqual(['northId2', null, 'northId1']));
    tester.fixture.componentRef.setInput('transformers', []);
    await vi.waitFor(() => expect(chosen).toEqual(['northId2', null, 'northId1', null]));
    tester.fixture.componentRef.setInput('transformers', [
      { key: 'northId1', label: 'North 1 · my transformer 1', transformer: northTransformer }
    ]);
    await expect.element(tester.transformerSelect).toHaveDisplayValue('Raw (no transformer)');
    expect(chosen).toEqual(['northId2', null, 'northId1', null]);
  });

  test('should leave the title to the caller', async () => {
    const tester = new SouthItemTestComponentTester({ transformer: northTransformer });
    await expect.element(tester.root.getByText('Testing item')).toBeVisible();

    tester.fixture.componentRef.setInput('showTitle', false);

    await expect.element(tester.root.getByText('Testing item')).not.toBeInTheDocument();
  });

  test('should follow the transformer given when it changes', async () => {
    const tester = new SouthItemTestComponentTester({ transformer: northTransformer });
    await expect.element(tester.testButton).toBeVisible();

    tester.fixture.componentRef.setInput('transformer', { transformer, options: { name: 'changed' } });
    await tester.testButton.click();
    expect(southConnectorService.testItem).toHaveBeenLastCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: undefined, transformer: { transformerId: 'transformerId1', options: { name: 'changed' } } }
    );

    tester.fixture.componentRef.setInput('transformer', null);
    await tester.testButton.click();
    expect(southConnectorService.testItem).toHaveBeenLastCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: undefined, transformer: undefined }
    );
  });

  test('should run the test and display the result', async () => {
    const tester = new SouthItemTestComponentTester({ manifest });
    await expect.element(tester.dateRange).toBeVisible();

    await tester.testButton.click();

    expect(southConnectorService.testItem).toHaveBeenCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: { startTime: expect.any(String), endTime: expect.any(String) }, transformer: undefined }
    );
    await expect.element(tester.durations).toHaveTextContent('Connection: 12 ms · Query: 34 ms');
    await expect.element(tester.result).toBeVisible();
    await expect.element(tester.info).not.toBeInTheDocument();
    // the button joins the result, on the row of the choice of the panes (here without a transformer, so without that choice)
    await expect.element(tester.result.getByCss('#test-item')).toHaveTextContent('Run test');
    await expect.element(tester.result.getByCss('#pipeline-panes')).not.toBeInTheDocument();
  });

  test('should tell that a large file is tested from its start only', async () => {
    const tester = new SouthItemTestComponentTester();
    await tester.testButton.click();
    await expect.element(tester.result).toBeInTheDocument();
    await expect.element(tester.truncatedNotice).not.toBeInTheDocument();

    const raw = { type: 'file' as const, filename: 'large.csv', content: 'a;b' };
    southConnectorService.testItem.mockReturnValue(
      of({ ...testResult, raw, truncated: { size: 1024 * 1024, totalSize: 3 * 1024 * 1024 } })
    );
    await tester.testButton.click();
    await expect.element(tester.truncatedNotice).toHaveTextContent('Only the start of the file is read and tested: 1.0 / 3.0 MB');

    southConnectorService.testItem.mockReturnValue(of({ ...testResult, raw, truncated: { size: 1024 * 1024, totalSize: null } }));
    await tester.testButton.click();
    await expect.element(tester.truncatedNotice).toHaveTextContent('Only the start of the file is read and tested: 1024.0 kB');
  });

  test('should place the button next to the choice of the panes when testing through a transformer', async () => {
    const tester = new SouthItemTestComponentTester({ transformer: northTransformer });

    await tester.testButton.click();

    await expect.element(tester.result.getByCss('#pipeline-panes')).toBeVisible();
    await expect.element(tester.result.getByCss('#test-item')).toHaveTextContent('Run test');
  });

  test('should mark the result as outdated once the item changes, until the test runs again', async () => {
    const tester = new SouthItemTestComponentTester();
    await tester.testButton.click();
    await expect.element(tester.result).toBeInTheDocument();
    // an equal item, e.g. rebuilt by the form on another change, is not a change
    tester.fixture.componentRef.setInput('item', structuredClone(item));
    await expect.element(tester.outdatedNotice).not.toBeInTheDocument();

    const changedItem = { ...item, settings: { ...item.settings, objectValue: 2 } } as typeof item;
    tester.fixture.componentRef.setInput('item', changedItem);

    await expect.element(tester.outdatedNotice.getByText('The item or the test settings changed since this test ran')).toBeInTheDocument();
    await expect.element(tester.resultBlock).toHaveClass('test-result-outdated');

    await tester.runAgainButton.click();

    expect(southConnectorService.testItem).toHaveBeenLastCalledWith(
      'southId1',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      changedItem.settings,
      expect.anything()
    );
    await expect.element(tester.outdatedNotice).not.toBeInTheDocument();
    await expect.element(tester.resultBlock).not.toHaveClass('test-result-outdated');
  });

  test('should mark the result as outdated once the transformer changes', async () => {
    const tester = new SouthItemTestComponentTester();
    await tester.testButton.click();
    await expect.element(tester.result).toBeInTheDocument();

    tester.fixture.componentRef.setInput('transformer', northTransformer);

    await expect.element(tester.outdatedNotice).toBeInTheDocument();
  });

  test('should keep the settings displayed with a result', async () => {
    const tester = new SouthItemTestComponentTester({ manifest });
    await tester.testButton.click();

    await expect.element(tester.result).toBeVisible();
    await expect.element(tester.dateRange).toBeVisible();
    await expect.element(tester.root.getByRole('button', { name: 'Hide settings' })).not.toBeInTheDocument();
  });

  test('should display the error of a failed test', async () => {
    southConnectorService.testItem.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 400, statusText: 'Bad Request', error: { message: 'boom' } }))
    );
    const tester = new SouthItemTestComponentTester();

    await tester.testButton.click();

    await expect.element(tester.error).toMatchTextContent(/^400 - .* - boom$/);
    await expect.element(tester.result).not.toBeInTheDocument();
    await expect.element(tester.testButton).toBeEnabled();
  });

  test('should cancel a running test', async () => {
    const result$ = new Subject<SouthConnectorItemTestResult>();
    southConnectorService.testItem.mockReturnValue(result$);
    const tester = new SouthItemTestComponentTester();

    await tester.testButton.click();
    await expect.element(tester.testButton).toHaveTextContent('Cancel');
    await expect.element(tester.info).not.toBeInTheDocument();

    await tester.testButton.click();

    await expect.element(tester.info).toHaveTextContent('Test cancelled');
    await expect.element(tester.testButton).toHaveTextContent('Run test');
    expect(result$.observed).toBe(false);
    expect(southConnectorService.testItem).toHaveBeenCalledTimes(1);
  });

  test('should keep the run button when a test run again over a result is cancelled', async () => {
    const tester = new SouthItemTestComponentTester();
    await tester.testButton.click();
    await expect.element(tester.result).toBeInTheDocument();
    const result$ = new Subject<SouthConnectorItemTestResult>();
    southConnectorService.testItem.mockReturnValue(result$);

    await tester.testButton.click();
    await expect.element(tester.testButton).toHaveTextContent('Cancel');
    await tester.testButton.click();

    await expect.element(tester.info).toHaveTextContent('Test cancelled');
    await expect.element(tester.result).not.toBeInTheDocument();
    await expect.element(tester.testButton).toHaveTextContent('Run test');
  });

  test('should offer the history query transformers in a history context', async () => {
    const tester = new SouthItemTestComponentTester({ type: 'history-south', entityId: 'historyId1' });

    await tester.transformerSelect.selectOptions('my transformer 1');
    await tester.testButton.click();

    expect(historyQueryService.findById).toHaveBeenCalledWith('historyId1');
    expect(historyQueryService.testItem).toHaveBeenCalledWith(
      'historyId1',
      'southId2',
      connectorCommand.type,
      item.name,
      connectorCommand.settings,
      item.settings,
      { history: undefined, transformer: { transformerId: 'transformerId1', options: { name: 'history' } } }
    );
    await expect.element(tester.pipelineTransformer).toMatchTextContent(/^\s*my transformer 1/);
  });

  test('should only offer the history query transformers attached to the tested item', async () => {
    const tester = new SouthItemTestComponentTester({
      type: 'history-south',
      entityId: 'create',
      inMemoryTransformers: [
        {
          ...historyTransformer,
          id: 'other',
          items: [{ ...testData.historyQueries.list[0].northTransformers[0].items[0], name: 'other item' }]
        },
        {
          ...historyTransformer,
          id: 'listed',
          items: [{ ...testData.historyQueries.list[0].northTransformers[0].items[0], name: item.name }]
        }
      ]
    });

    // the "Raw (no transformer)" option and the transformer listing the tested item
    await expect.element(tester.transformerSelect.getByRole('option')).toHaveLength(2);
  });

  test('should use the in-memory transformer list in a history context instead of fetching', async () => {
    const tester = new SouthItemTestComponentTester({
      type: 'history-south',
      entityId: 'create',
      inMemoryTransformers: [{ ...historyTransformer, options: { name: 'in memory' } }]
    });

    await tester.transformerSelect.selectOptions('my transformer 1');

    await expect.element(tester.optionsSummary).toHaveTextContent('name: in memory');
    expect(historyQueryService.findById).not.toHaveBeenCalled();
  });

  test('should offer no transformer for a history query being created without in-memory transformers', async () => {
    const tester = new SouthItemTestComponentTester({ type: 'history-south', entityId: 'create' });

    await expect.element(tester.transformerSelect.getByRole('option')).toHaveLength(1);
    expect(historyQueryService.findById).not.toHaveBeenCalled();
  });
});

import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { EMPTY } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { DataFlowLinkDTO, HomeMetrics } from '@oibus/shared/api/engine.model';
import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { SouthConnectorListDTO } from '@oibus/shared/api/south-connector.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { NorthEditorService } from '../../north/north-editor.service';
import { SouthEditorService } from '../../south/south-editor.service';
import { DataFlowComponent } from './data-flow.component';

class DataFlowComponentTester {
  readonly fixture = TestBed.createComponent(DataFlowComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly nodes = this.root.getByCss('.data-flow-node');
  readonly links = this.root.getByCss('.data-flow-link');
  readonly labels = this.root.getByCss('.data-flow-label');
  readonly noSouth = this.root.getByCss('#no-south');
  readonly noNorth = this.root.getByCss('#no-north');
  readonly noSouthShown = this.root.getByCss('#no-south-shown');
  readonly otherSourcesTitle = this.root.getByCss('#other-sources-title');
  readonly noNorthShown = this.root.getByCss('#no-north-shown');

  constructor(
    souths: Array<SouthConnectorListDTO>,
    norths: Array<NorthConnectorLightDTO>,
    links: Array<DataFlowLinkDTO>,
    metrics: HomeMetrics | null
  ) {
    this.fixture.componentRef.setInput('souths', souths);
    this.fixture.componentRef.setInput('norths', norths);
    this.fixture.componentRef.setInput('links', links);
    this.fixture.componentRef.setInput('metrics', metrics);
  }

  node(key: string) {
    return this.root.getByCss(`[data-node="${key}"]`);
  }

  link(key: string) {
    return this.root.getByCss(`[data-link="${key}"]`);
  }

  toggle(key: string) {
    return this.node(key).getByCss('.data-flow-toggle');
  }

  label(key: string) {
    return this.root.getByCss(`[data-label="${key}"]`);
  }
}

describe('DataFlowComponent', () => {
  const [south1, , south3] = testData.south.listLight;
  const [north1] = testData.north.listLight;
  const north3: NorthConnectorLightDTO = { ...north1, id: 'northId3', name: 'North 3', type: 'mqtt' };
  const metrics: HomeMetrics = {
    norths: { [north1.id]: testData.north.metrics, [north3.id]: { ...testData.north.metrics, currentErrorSize: 0 } },
    engine: testData.engine.metrics,
    souths: {
      [south1.id]: testData.south.metrics,
      [south3.id]: { ...testData.south.metrics, numberOfFilesRetrieved: 0, numberOfValuesRetrieved: 1234 }
    }
  };

  let southEditor: MockObject<SouthEditorService>;
  let northEditor: MockObject<NorthEditorService>;

  beforeEach(() => {
    southEditor = createMock(SouthEditorService);
    northEditor = createMock(NorthEditorService);
    southEditor.open.mockReturnValue(EMPTY);
    northEditor.open.mockReturnValue(EMPTY);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideI18nTesting(),
        { provide: SouthEditorService, useValue: southEditor },
        { provide: NorthEditorService, useValue: northEditor }
      ]
    });
  });

  test('should link the sources to the norths taking their data, with the number of items taken', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);

    await expect.element(tester.links).toHaveLength(3);
    // from the right side of the south to the left side of the north
    const flow = tester.root.getByCss('.data-flow').element().getBoundingClientRect();
    const south = tester.node('south:southId1').element().getBoundingClientRect();
    const north = tester.node('north:northId1').element().getBoundingClientRect();
    const [x1, , , , , , x2] = tester
      .link('south:southId1>northId1')
      .element()
      .getAttribute('d')!
      .match(/[\d.]+/g)!
      .map(Number);
    expect(x1).toBeCloseTo(south.right - flow.left);
    expect(x2).toBeCloseTo(north.left - flow.left);
    await expect.element(tester.label('south:southId1>northId1')).toHaveTextContent('2 items');
    await expect.element(tester.label('south:southId3>northId1')).toHaveTextContent('5 items');
    // the other sources take no item: their label names the transformers
    await expect.element(tester.label('oibus-api>northId1')).toHaveTextContent('File (as is, renamed or converted)');

    // a source and a north, with the page they open
    await expect.element(tester.node('south:southId1').getByRole('link')).toHaveAttribute('href', '/south/southId1');
    await expect.element(tester.node('north:northId1').getByRole('link')).toHaveAttribute('href', '/north/northId1');
    await expect.element(tester.node('oibus-api')).toMatchTextContent('OIBus APIData sent to the OIBus API');
  });

  test('should show the sources which are not connectors apart from the souths', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);

    await expect.element(tester.otherSourcesTitle).toHaveTextContent('Other sources');
    await expect
      .element(tester.root.getByCss('.data-flow-column').nth(0))
      .toMatchTextContent(/^South.*South 1.*South 3.*Other sources.*OIBus API/);
  });

  test('should not show the group of the other sources when no north takes their data', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], [testData.engine.dataFlow[0]], metrics);

    await expect.element(tester.links).toHaveLength(1);
    await expect.element(tester.otherSourcesTitle).not.toBeInTheDocument();
  });

  test('should display the metrics of the connectors, and the errors of a north', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);

    await expect.element(tester.node('south:southId1')).toMatchTextContent('11 files retrieved');
    await expect.element(tester.node('south:southId3')).toMatchTextContent('1,234 values retrieved');
    await expect.element(tester.node('north:northId1')).toMatchTextContent('sent 11 B · cache 10 B');
    await expect.element(tester.node('north:northId1')).toMatchTextContent('20 B in error');
    await expect.element(tester.node('north:northId1')).toHaveClass('warning');
    await expect.element(tester.node('north:northId3')).not.toHaveClass('warning');
  });

  test('should tell the connectors no data goes through', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], [testData.engine.dataFlow[0]], null);

    await expect.element(tester.links).toHaveLength(1);
    await expect.element(tester.node('south:southId1')).not.toMatchTextContent('No north takes its data');
    await expect.element(tester.node('south:southId3')).toMatchTextContent('No north takes its data');
    await expect.element(tester.node('north:northId3')).toMatchTextContent('Takes no data');
    // without a link, the OIBus API is not a source
    await expect.element(tester.node('oibus-api')).not.toBeInTheDocument();
  });

  test('should show the disabled connectors after the enabled ones, their links inactive', async () => {
    const [, south2] = testData.south.listLight;
    const [, north2] = testData.north.listLight;
    const links: Array<DataFlowLinkDTO> = [
      ...testData.engine.dataFlow,
      { northId: north2.id, sourceType: 'south', southId: south1.id, transformers: [], itemCount: 2 },
      { northId: north1.id, sourceType: 'south', southId: south2.id, transformers: [], itemCount: 0 }
    ];
    // South 2 and North 2 are disabled
    const tester = new DataFlowComponentTester([south2, south1, south3], [north2, north1], links, metrics);

    await expect.element(tester.nodes).toHaveLength(6);
    await expect.element(tester.nodes.nth(2)).toHaveAttribute('data-node', 'south:southId2');
    await expect.element(tester.nodes.nth(5)).toHaveAttribute('data-node', 'north:northId2');
    await expect.element(tester.node('south:southId2')).toHaveClass('disabled');
    await expect.element(tester.node('south:southId2')).toMatchTextContent('Disabled');
    await expect.element(tester.node('north:northId2')).toMatchTextContent('Disabled');
    // no metrics, nor warning, for a disabled connector
    await expect.element(tester.node('north:northId2')).not.toMatchTextContent('in error');
    await expect.element(tester.node('north:northId2')).not.toHaveClass('warning');
    await expect.element(tester.links).toHaveLength(5);
    await expect.element(tester.link('south:southId1>northId2')).toHaveClass('inactive');
    await expect.element(tester.link('south:southId2>northId1')).toHaveClass('inactive');
    // no data goes through an inactive link: no label
    await expect.element(tester.label('south:southId2>northId1')).not.toBeInTheDocument();
    await expect.element(tester.link('south:southId1>northId1')).not.toHaveClass('inactive');
  });

  test('should sort the connectors of each side by name, the enabled ones first', async () => {
    const [, south2] = testData.south.listLight;
    const [, north2] = testData.north.listLight;
    const southB: SouthConnectorListDTO = { ...south1, id: 'southB', name: 'b south' };
    const southA: SouthConnectorListDTO = { ...south1, id: 'southA', name: 'A south' };
    const northZ: NorthConnectorLightDTO = { ...north1, id: 'northZ', name: 'Z north' };
    // South 2 and North 2 are disabled
    const tester = new DataFlowComponentTester([south3, south2, southB, south1, southA], [northZ, north2, north1], [], null);

    await expect.element(tester.nodes).toHaveLength(8);
    const order = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(i => tester.nodes.nth(i).element().getAttribute('data-node')));
    expect(order).toEqual([
      'south:southA',
      'south:southB',
      'south:southId1',
      'south:southId3',
      'south:southId2',
      'north:northId1',
      'north:northZ',
      'north:northId2'
    ]);
  });

  test('should tell an enabled connector whose links are all inactive that no data goes through', async () => {
    const [, north2] = testData.north.listLight;
    const links: Array<DataFlowLinkDTO> = [{ northId: north2.id, sourceType: 'south', southId: south1.id, transformers: [], itemCount: 2 }];
    const tester = new DataFlowComponentTester([south1], [north2], links, null);

    await expect.element(tester.links).toHaveLength(1);
    await expect.element(tester.node('south:southId1')).toMatchTextContent('No north takes its data');
    // a disabled north takes no data anyway
    await expect.element(tester.node('north:northId2')).not.toMatchTextContent('Takes no data');
  });

  test('should not link the connectors not displayed', async () => {
    const tester = new DataFlowComponentTester([south1], [north3], testData.engine.dataFlow, metrics);

    await expect.element(tester.nodes).toHaveLength(2);
    await expect.element(tester.links).not.toBeInTheDocument();
  });

  test('should highlight the links of the node hovered', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);
    await expect.element(tester.links).toHaveLength(3);

    await userEvent.hover(tester.node('south:southId1'));

    await expect.element(tester.link('south:southId1>northId1')).not.toHaveClass('dimmed');
    await expect.element(tester.link('south:southId3>northId1')).toHaveClass('dimmed');
    await expect.element(tester.label('south:southId3>northId1')).toHaveClass('dimmed');
    await expect.element(tester.node('north:northId1')).not.toHaveClass('dimmed');
    await expect.element(tester.node('north:northId3')).toHaveClass('dimmed');
    await expect.element(tester.node('south:southId3')).toHaveClass('dimmed');

    await userEvent.unhover(tester.node('south:southId1'));

    await expect.element(tester.link('south:southId3>northId1')).not.toHaveClass('dimmed');
  });

  test('should highlight the sources of the north hovered', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);
    await expect.element(tester.links).toHaveLength(3);

    await userEvent.hover(tester.node('north:northId1'));

    await expect.element(tester.node('south:southId1')).not.toHaveClass('dimmed');
    await expect.element(tester.node('oibus-api')).not.toHaveClass('dimmed');
    await expect.element(tester.link('oibus-api>northId1')).not.toHaveClass('dimmed');
    await expect.element(tester.node('north:northId3')).toHaveClass('dimmed');
  });

  test('should only show the connectors matching the filters, with their links', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);
    await expect.element(tester.links).toHaveLength(3);

    tester.fixture.componentRef.setInput('southFilter', { name: ' SOUTH 3 ', types: [], status: null });
    tester.fixture.componentRef.setInput('northFilter', { name: '', types: ['file-writer'], status: 'enabled' });

    await expect.element(tester.nodes).toHaveLength(3);
    await expect.element(tester.node('south:southId3')).toBeInTheDocument();
    await expect.element(tester.node('north:northId1')).toBeInTheDocument();
    await expect.element(tester.links).toHaveLength(2);
    await expect.element(tester.link('south:southId3>northId1')).toBeInTheDocument();
    // the OIBus API is not a south: the filter of the souths does not apply to it
    await expect.element(tester.link('oibus-api>northId1')).toBeInTheDocument();
  });

  test('should keep telling whether data goes through a connector whose links are hidden by the filters', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);
    tester.fixture.componentRef.setInput('northFilter', { name: 'North 3', types: [], status: null });

    await expect.element(tester.links).not.toBeInTheDocument();
    await expect.element(tester.node('south:southId1')).not.toMatchTextContent('No north takes its data');
    await expect.element(tester.node('north:northId3')).toMatchTextContent('Takes no data');
  });

  test('should tell when the filters hide every connector of a side', async () => {
    const tester = new DataFlowComponentTester([south1, south3], [north1, north3], testData.engine.dataFlow, metrics);
    tester.fixture.componentRef.setInput('southFilter', { name: '', types: ['mssql'], status: null });
    tester.fixture.componentRef.setInput('northFilter', { name: '', types: [], status: 'disabled' });

    await expect.element(tester.noSouthShown).toHaveTextContent('No South connector matches the filters');
    await expect.element(tester.noNorthShown).toHaveTextContent('No North connector matches the filters');
    await expect.element(tester.noSouth).not.toBeInTheDocument();
    await expect.element(tester.noNorth).not.toBeInTheDocument();
  });

  test('should ask to start or stop a connector from its button', async () => {
    const [, north2] = testData.north.listLight;
    const tester = new DataFlowComponentTester([south1], [north1, north2], testData.engine.dataFlow, metrics);
    const toggleSouth = vi.fn();
    const toggleNorth = vi.fn();
    tester.fixture.componentInstance.toggleSouth.subscribe(toggleSouth);
    tester.fixture.componentInstance.toggleNorth.subscribe(toggleNorth);

    await expect.element(tester.toggle('south:southId1')).toHaveAccessibleName('Stop south connector');
    await expect.element(tester.toggle('north:northId2')).toHaveAccessibleName('Start north connector');
    await tester.toggle('south:southId1').click();
    await tester.toggle('north:northId2').click();

    expect(toggleSouth).toHaveBeenCalledWith(south1);
    expect(toggleNorth).toHaveBeenCalledWith(north2);
  });

  test('should wait for the connector being started or stopped', async () => {
    const tester = new DataFlowComponentTester([south1], [north1], testData.engine.dataFlow, metrics);
    tester.fixture.componentRef.setInput('pendingToggles', new Set(['south:southId1']));

    await expect.element(tester.toggle('south:southId1')).toBeDisabled();
    await expect.element(tester.toggle('south:southId1').getByRole('status')).toBeInTheDocument();
    await expect.element(tester.toggle('north:northId1')).toBeEnabled();
  });

  test('should invite to create the connectors of an empty side', async () => {
    const tester = new DataFlowComponentTester([], [], [], null);

    await expect.element(tester.noSouth).toHaveTextContent('No South connectorCreate one');
    await tester.noSouth.getByRole('button', { name: 'Create one' }).click();
    expect(southEditor.open).toHaveBeenCalledWith();
    await expect.element(tester.noNorth).toHaveTextContent('No North connectorCreate one');
    await tester.noNorth.getByRole('button', { name: 'Create one' }).click();
    expect(northEditor.open).toHaveBeenCalledWith();
  });
});

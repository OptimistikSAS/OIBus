import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { CustomTransformerDTO, SourceOriginSouthDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import testData from '../../../../test/test-data';
import { createMock } from '../../../../test/vitest-create-mock';
import { EngineService } from '../../../services/engine.service';
import { HistoryQueryService } from '../../../services/history-query.service';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { provideCurrentUser } from '../../../shared/current-user-testing';
import { provideModalTesting } from '../../../shared/mock-modal.service.testing';
import { RoutedSouthItem } from '../south-item-routes';
import { SouthItemNorthsComponent } from './south-item-norths.component';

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

/** A transformer with an option */
const optionsTransformer: CustomTransformerDTO = {
  ...fileTransformer,
  id: 'optionsTransformerId',
  name: 'topic transformer',
  manifest: {
    ...fileTransformer.manifest,
    attributes: [
      {
        type: 'string',
        key: 'topic',
        translationKey: 'configuration.oibus.manifest.transformers.record-list-to-modbus.mapping.point-id',
        defaultValue: null,
        validators: [{ type: 'REQUIRED', arguments: [] }],
        displayProperties: { row: 0, columns: 4, displayInViewMode: true }
      }
    ]
  }
};

/** A transformer of a North applying to all the items of the tested south */
const southTransformer = (transformer: CustomTransformerDTO, options: Record<string, unknown>): TransformerDTOWithOptions => ({
  id: 'south',
  transformer,
  options,
  source: { ...southSource, items: [] }
});

class SouthItemNorthsComponentTester {
  readonly fixture = TestBed.createComponent(SouthItemNorthsComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly norths = this.root.getByRole('listitem');
  readonly raw = this.root.getByCss('#north-raw');
  readonly rawTest = this.root.getByCss('#raw-test');
  readonly detail = this.root.getByCss('#north-detail');
  readonly test = this.root.getByCss('#north-test');

  constructor(item: RoutedSouthItem = item1) {
    this.fixture.componentRef.setInput('southId', southId);
    this.fixture.componentRef.setInput('item', item);
    this.fixture.componentRef.setInput('connectorCommand', testData.south.command);
    this.fixture.componentRef.setInput('manifest', testData.south.manifest);
  }

  north(name: string) {
    return this.norths.filter({ hasText: name });
  }

  /** The transformer the item is tested through, and its options */
  get tested() {
    const tested = this.fixture.componentInstance.testTransformer();
    return tested ? { name: (tested.transformer as CustomTransformerDTO).name, options: tested.options } : null;
  }
}

describe('SouthItemNorthsComponent', () => {
  let norths: Array<NorthConnectorDTO>;

  beforeEach(() => {
    norths = [north1, north2];
    const northConnectorService = createMock(NorthConnectorService);
    northConnectorService.list.mockImplementation(() =>
      of(testData.north.listLight.filter(light => norths.some(north => north.id === light.id)))
    );
    northConnectorService.findById.mockImplementation((northId: string) => of(norths.find(north => north.id === northId)!));
    northConnectorService.getNorthManifest.mockImplementation((type: OIBusNorthType) => of({ ...testData.north.manifest, id: type }));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideModalTesting(),
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: SouthConnectorService, useValue: createMock(SouthConnectorService) },
        { provide: HistoryQueryService, useValue: createMock(HistoryQueryService) },
        { provide: EngineService, useValue: createMock(EngineService, { getInfo: () => of(testData.engine.oIBusInfo) }) }
      ]
    });
  });

  test('should test the item raw first, then through the transformer of the north picked', async () => {
    const tester = new SouthItemNorthsComponentTester();

    await expect.element(tester.norths).toHaveLength(3);
    await expect.element(tester.raw).toHaveTextContent('RawThe data as the item gets it, without transformer');
    await expect.element(tester.raw).toHaveAttribute('aria-current', 'true');
    await expect.element(tester.rawTest.getByCss('#test-item')).toBeVisible();
    // the caller titles the test
    await expect.element(tester.root.getByText('Testing item')).not.toBeInTheDocument();
    expect(tester.tested).toBeNull();

    await tester.north('North 1').click();
    await expect.element(tester.north('North 1')).toHaveAttribute('aria-current', 'true');
    await expect.element(tester.rawTest).not.toBeInTheDocument();
    await expect.element(tester.root.getByCss('#route-routing')).toMatchTextContent(/my transformer 1Custom.*Attached to this item/);
    await expect.element(tester.test.getByCss('#test-item')).toBeVisible();
    expect(tester.tested).toEqual({ name: 'my transformer 1', options: north1.transformers[0].options });

    await tester.raw.click();
    await expect.element(tester.rawTest).toBeVisible();
  });

  test('should list the norths with the transformer the item is sent through', async () => {
    const tester = new SouthItemNorthsComponentTester();

    await expect.element(tester.north('North 1')).toMatchTextContent(/my transformer 1this item/);
    await expect.element(tester.north('North 2')).toMatchTextContent(/North 2DisabledNot sent/);
  });

  test('should show a north the item is not sent to, without testing it', async () => {
    const tester = new SouthItemNorthsComponentTester();

    await tester.north('North 2').click();

    await expect.element(tester.root.getByCss('#route-not-sent')).toMatchTextContent(/The data of this item is not sent to this north/);
    await expect.element(tester.test).not.toBeInTheDocument();
  });

  test('should show the options of the transformer the item is sent through', async () => {
    norths = [{ ...north1, transformers: [southTransformer(optionsTransformer, { topic: 'saved' })] }];
    const tester = new SouthItemNorthsComponentTester();

    await tester.north('North 1').click();

    await expect.element(tester.detail).toMatchTextContent(/Attached to all the items of the south/);
    await expect.element(tester.root.getByCss('#routed-options')).toMatchTextContent(/Point ID \(Reference\)\s*saved/);
    expect(tester.tested).toEqual({ name: 'topic transformer', options: { topic: 'saved' } });
  });

  test('should test the item raw when there is no north', async () => {
    norths = [];
    const tester = new SouthItemNorthsComponentTester();

    await expect.element(tester.norths).toHaveLength(1);
    await expect.element(tester.rawTest.getByCss('#test-item')).toBeVisible();
  });
});

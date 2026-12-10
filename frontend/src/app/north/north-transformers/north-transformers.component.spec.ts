import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { ItemLightDTO, SouthConnectorItemDTO } from '@oibus/shared/api/south-connector.model';
import { StandardTransformerDTO, TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { buildEngineSettings } from '../../../test/builders';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { EngineService } from '../../services/engine.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { EditNorthSourceModalComponent, NorthSourceChanges } from './edit-north-source-modal/edit-north-source-modal.component';
import { EditNorthTransformerModalComponent } from './edit-north-transformer-modal/edit-north-transformer-modal.component';
import { NorthTransformersComponent } from './north-transformers.component';

const [, south2, south3] = testData.south.listLight;
const customTransformer = testData.north.list[0].transformers[0].transformer;

/** The standard transformer sending the values of a south as files: suggested for the souths sending values */
const recordListToFile: StandardTransformerDTO = {
  id: 'record-list-to-file',
  type: 'standard',
  functionName: 'record-list-to-file',
  inputType: 'record-list',
  outputType: 'file',
  manifest: customTransformer.manifest
};

const toItemLight = (item: SouthConnectorItemDTO): ItemLightDTO => ({
  id: item.id,
  name: item.name,
  enabled: item.enabled,
  createdBy: item.createdBy,
  updatedBy: item.updatedBy,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

class NorthTransformersComponentTester {
  readonly fixture = TestBed.createComponent(NorthTransformersComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly sources = this.root.getByCss('tr.data-source');
  readonly search = this.root.getByLabelText('Search sources');
  readonly filter = this.root.getByLabelText('Show');
  readonly noSource = this.root.getByCss('#no-source');
  readonly notSentToggle = this.root.getByCss('#not-sent-toggle');
  readonly notSent = this.root.getByRole('list', { name: 'Not sent to this North' }).getByRole('listitem');
  readonly emitted: Array<Array<TransformerDTOWithOptions> | null> = [];

  constructor(
    northConnector: NorthConnectorDTO | null,
    saveChangesDirectly: boolean,
    transformers: Array<TransformerDTO> = [customTransformer, recordListToFile]
  ) {
    this.fixture.componentRef.setInput('northManifest', testData.north.manifest);
    this.fixture.componentRef.setInput('transformers', transformers);
    this.fixture.componentRef.setInput('certificates', testData.certificates.list);
    this.fixture.componentRef.setInput('scanModes', testData.scanMode.list);
    this.fixture.componentRef.setInput('northConnector', northConnector);
    this.fixture.componentRef.setInput('saveChangesDirectly', saveChangesDirectly);
    this.fixture.componentInstance.inMemoryTransformersWithOptions.subscribe(value => this.emitted.push(value));
  }

  source(name: string) {
    return this.sources.filter({ hasText: name });
  }

  notSentSource(name: string) {
    return this.notSent.filter({ hasText: name });
  }

  /** The ids of the transformers of the North, as last emitted */
  get emittedIds() {
    return this.emitted.at(-1)?.map(transformer => transformer.id);
  }
}

describe('NorthTransformersComponent', () => {
  let northConnectorService: MockObject<NorthConnectorService>;
  let southConnectorService: MockObject<SouthConnectorService>;
  let notificationService: MockObject<NotificationService>;
  let engineService: MockObject<EngineService>;
  let modalService: MockModalService<EditNorthTransformerModalComponent | EditNorthSourceModalComponent>;
  let northConnector: NorthConnectorDTO;
  let newTransformer: TransformerDTOWithOptions;

  function createFakeTransformerModal() {
    return createMock(EditNorthTransformerModalComponent, { directSave: signal(true), existingTransformers: signal([]) });
  }

  /** The source modal, closed with the given changes */
  function mockSourceModal(changes: NorthSourceChanges) {
    const fakeModal = createMock(EditNorthSourceModalComponent);
    modalService.mockClosedModal(fakeModal, changes);
    return fakeModal;
  }

  beforeEach(() => {
    northConnectorService = createMock(NorthConnectorService);
    southConnectorService = createMock(SouthConnectorService);
    notificationService = createMock(NotificationService);
    southConnectorService.list.mockReturnValue(of(testData.south.listLight));
    southConnectorService.findById.mockImplementation(southId => of(testData.south.list.find(south => south.id === southId)!));
    northConnectorService.addOrEditTransformer.mockImplementation((_northId, transformer) => of(transformer));
    northConnectorService.removeTransformer.mockReturnValue(of(undefined));
    engineService = createMock(EngineService);
    const settings = buildEngineSettings();
    engineService.getEngineSettings.mockReturnValue(
      of({
        ...settings,
        webServer: {
          ...settings.webServer,
          contentEndpoint: { enabled: true, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
        }
      })
    );
    engineService.getRegistrationSettings.mockReturnValue(of(testData.oIAnalytics.registration.completed));

    // North 1 sends one of the two items of South 1, all the items of South 2 and one data source of the OIBus API
    northConnector = structuredClone(testData.north.list[0]);
    newTransformer = {
      id: 'temp_1',
      transformer: testData.north.list[0].transformers[2].transformer,
      options: {},
      source: { type: 'oianalytics-setpoint' }
    };

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: NotificationService, useValue: notificationService },
        { provide: EngineService, useValue: engineService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  test('should list the sources sending data, with how much of it, the transformer and the exceptions', async () => {
    const tester = new NorthTransformersComponentTester(northConnector, true);

    await expect.element(tester.root.getByText('Data sources', { exact: true })).toBeVisible();
    await expect.element(tester.sources).toHaveLength(3);
    // only one of the two items of South 1 has a transformer: its items are loaded to tell it
    await expect.element(tester.source('South 1')).toMatchTextContent(/South 1\s*Folder scanner\s*1 of 2 items\s*—\s*1 exception\(s\)/);
    expect(southConnectorService.findById).toHaveBeenCalledTimes(1);
    expect(southConnectorService.findById).toHaveBeenCalledWith('southId1');
    await expect.element(tester.source('South 2')).toMatchTextContent(/South 2\s*Disabled.*All items\s*my transformer 3\s*—/);
    await expect.element(tester.source('OIBus API')).toMatchTextContent(/Some data sources\s*—\s*1 exception\(s\)/);
  });

  test('should fold the sources not sent, each sent through the transformer suggested', async () => {
    const tester = new NorthTransformersComponentTester(northConnector, true);

    await expect.element(tester.notSentToggle).toMatchTextContent(/Not sent to this North\s*2 source\(s\)/);
    await expect.element(tester.notSentToggle).toHaveAttribute('aria-expanded', 'false');
    await expect.element(tester.root.getByCss('#not-sent')).not.toBeVisible();

    await tester.notSentToggle.click();

    await expect.element(tester.notSent).toHaveLength(2);
    await expect.element(tester.notSentSource('South 3')).toMatchTextContent(/South 3\s*OPC UA®?\s*Suggested: File/);
    // the setpoints are values too
    await expect.element(tester.notSentSource('OIAnalytics setpoints')).toMatchTextContent(/Suggested: File/);
    await expect.element(tester.root.getByRole('button', { name: 'Send OIAnalytics setpoints to this North' })).toBeVisible();
  });

  test('should fold the sources not sent even when none is sent', async () => {
    const tester = new NorthTransformersComponentTester(null, false);
    // without standard transformer, none is suggested
    tester.fixture.componentRef.setInput('transformers', [customTransformer]);

    await expect.element(tester.noSource).toHaveTextContent('No source sends data to this North yet.');
    await expect.element(tester.notSentToggle).toHaveAttribute('aria-expanded', 'false');

    await tester.notSentToggle.click();

    await expect.element(tester.notSent).toHaveLength(5);
    await expect.element(tester.notSentSource('South 3')).not.toMatchTextContent(/Suggested/);
  });

  test('should not list the OIBus API when the content endpoints are disabled', async () => {
    engineService.getEngineSettings.mockReturnValue(of(buildEngineSettings()));
    const tester = new NorthTransformersComponentTester(northConnector, true);

    await expect.element(tester.sources).toHaveLength(2);
    await expect.element(tester.source('OIBus API')).not.toBeInTheDocument();
    // South 3 and the OIAnalytics setpoints
    await expect.element(tester.notSentToggle).toMatchTextContent('2 source(s)');
  });

  test('should not list the OIAnalytics setpoints when OIBus is not registered', async () => {
    engineService.getRegistrationSettings.mockReturnValue(of({ ...testData.oIAnalytics.registration.completed, status: 'NOT_REGISTERED' }));
    const tester = new NorthTransformersComponentTester(northConnector, true);

    // South 3 only
    await expect.element(tester.notSentToggle).toMatchTextContent('1 source(s)');
  });

  test('should not list the OIAnalytics setpoints when OIAnalytics is not allowed to send setpoints', async () => {
    const registration = testData.oIAnalytics.registration.completed;
    engineService.getRegistrationSettings.mockReturnValue(
      of({ ...registration, commandPermissions: { ...registration.commandPermissions, setpoint: false } })
    );
    const tester = new NorthTransformersComponentTester(northConnector, true);

    await expect.element(tester.notSentToggle).toMatchTextContent('1 source(s)');
  });

  test('should filter and search the sources', async () => {
    const tester = new NorthTransformersComponentTester(northConnector, true);
    await expect.element(tester.sources).toHaveLength(3);

    await tester.filter.selectOptions('Sent');
    await expect.element(tester.sources).toHaveLength(1);
    await expect.element(tester.sources).toMatchTextContent('South 2');
    await tester.filter.selectOptions('Partly sent');
    await expect.element(tester.sources).toHaveLength(2);
    await tester.filter.selectOptions('All sources');

    await tester.search.fill('south 3');
    await expect.element(tester.noSource).toHaveTextContent('No source matches');
    await expect.element(tester.notSentToggle).toMatchTextContent('1 source(s)');
  });

  test('should show a south as sent when all its items have a transformer', async () => {
    const source = northConnector.transformers[0].source;
    if (source.type !== 'south') throw new Error('Expected a south source');
    source.items.push(toItemLight(testData.south.list[0].items[1]));
    const tester = new NorthTransformersComponentTester(northConnector, true);

    await expect.element(tester.source('South 1')).toMatchTextContent(/All items\s*—\s*1 exception\(s\)/);
  });

  test('should show a south with transformers sending none of its items', async () => {
    const source = northConnector.transformers[0].source;
    if (source.type !== 'south') throw new Error('Expected a south source');
    source.items = [{ ...source.items[0], id: 'deletedItem' }];
    const tester = new NorthTransformersComponentTester(northConnector, true);

    await expect.element(tester.source('South 1').getByCss('.routing-dropped')).toHaveTextContent('No item sent');
  });

  test('should reset the list when the connector changes', async () => {
    const tester = new NorthTransformersComponentTester(northConnector, true);
    await expect.element(tester.source('South 2')).toMatchTextContent('my transformer 3');

    tester.fixture.componentRef.setInput('northConnector', { ...northConnector, transformers: [] });

    await expect.element(tester.sources).toHaveLength(0);
  });

  describe('in memory', () => {
    test('should open a source with the transformers of the North, and keep its changes', async () => {
      const [itemTransformer, apiTransformer, south2Transformer] = northConnector.transformers;
      const edited = { ...south2Transformer, options: { changed: true } };
      const added = { ...south2Transformer, id: 'temp_2', source: { ...south2Transformer.source } };
      const fakeModal = mockSourceModal({ saved: [added, edited], removed: [itemTransformer] });
      const tester = new NorthTransformersComponentTester(null, false);
      tester.fixture.componentInstance.transformersWithOptions.set(northConnector.transformers);

      await tester.source('South 2').click();

      expect(fakeModal.prepare).toHaveBeenCalledWith({
        northName: 'this North',
        source: { dataSourceType: 'south', south: south2 },
        transformers: northConnector.transformers,
        southConnectors: testData.south.listLight,
        scanModes: testData.scanMode.list,
        certificates: testData.certificates.list,
        catalog: [customTransformer, recordListToFile],
        northTypes: testData.north.manifest.types,
        directSave: false
      });
      // an edited transformer keeps its place in the list, a new one comes last
      expect(tester.emitted.at(-1)).toEqual([apiTransformer, edited, added]);
      expect(northConnectorService.addOrEditTransformer).not.toHaveBeenCalled();
      expect(northConnectorService.removeTransformer).not.toHaveBeenCalled();
    });

    test('should open a source from its edit button', async () => {
      const fakeModal = mockSourceModal({ saved: [], removed: [] });
      const tester = new NorthTransformersComponentTester(northConnector, false);

      await tester.root.getByRole('button', { name: 'Edit OIBus API data source' }).click();

      expect(fakeModal.prepare).toHaveBeenCalledWith(
        expect.objectContaining({ northName: 'North 1', source: { dataSourceType: 'oibus-api', south: null } })
      );
      // nothing changed
      expect(tester.emitted).toEqual([]);
    });

    test('should reload the North when a change fails after others were saved', async () => {
      const [itemTransformer, , south2Transformer] = northConnector.transformers;
      northConnectorService.addOrEditTransformer.mockReturnValue(throwError(() => new Error('invalid')));
      mockSourceModal({ saved: [south2Transformer], removed: [itemTransformer] });
      const tester = new NorthTransformersComponentTester(northConnector, true);

      await tester.source('South 1').click();

      expect(northConnectorService.removeTransformer).toHaveBeenCalledWith('northId1', 'northTransformerId1');
      expect(notificationService.success).not.toHaveBeenCalled();
      expect(tester.emitted).toHaveLength(1);
    });

    test('should send a source not sent yet', async () => {
      const fakeModal = createFakeTransformerModal();
      modalService.mockClosedModal(fakeModal, newTransformer);
      const tester = new NorthTransformersComponentTester(northConnector, false);
      await tester.notSentToggle.click();

      await tester.root.getByRole('button', { name: 'Send OIAnalytics setpoints to this North' }).click();

      expect(fakeModal.directSave()).toBe(false);
      expect(fakeModal.existingTransformers()).toEqual(northConnector.transformers);
      expect(fakeModal.prepareForCreation).toHaveBeenCalledWith(
        testData.south.listLight,
        testData.scanMode.list,
        testData.certificates.list,
        [customTransformer, recordListToFile],
        testData.north.manifest.types,
        { dataSourceType: 'oianalytics-setpoint', south: undefined }
      );
      expect(tester.emittedIds).toEqual(['northTransformerId1', 'northTransformerId2', 'northTransformerId3', 'temp_1']);
      await expect.element(tester.source('OIAnalytics setpoints')).toBeVisible();
    });

    test('should send a south with its south', async () => {
      const fakeModal = createFakeTransformerModal();
      modalService.mockDismissedModal(fakeModal);
      const tester = new NorthTransformersComponentTester(northConnector, false);
      await tester.notSentToggle.click();

      await tester.root.getByRole('button', { name: 'Send South 3 to this North' }).click();

      expect(fakeModal.prepareForCreation.mock.lastCall![5]).toEqual({ dataSourceType: 'south', south: south3 });
      expect(tester.emitted).toEqual([]);
    });
  });

  describe('saved directly', () => {
    test('should save the changes of a source', async () => {
      const [itemTransformer, , south2Transformer] = northConnector.transformers;
      const added = { ...south2Transformer, id: 'temp_2' };
      mockSourceModal({ saved: [added, south2Transformer], removed: [itemTransformer] });
      const tester = new NorthTransformersComponentTester(northConnector, true);

      await tester.source('South 1').click();

      expect(northConnectorService.removeTransformer).toHaveBeenCalledWith('northId1', 'northTransformerId1');
      // a new transformer gets its id when saved
      expect(northConnectorService.addOrEditTransformer).toHaveBeenCalledWith('northId1', { ...added, id: '' });
      expect(northConnectorService.addOrEditTransformer).toHaveBeenCalledWith('northId1', south2Transformer);
      expect(notificationService.success).toHaveBeenCalledWith('north.transformers.source-saved');
      expect(tester.emitted).toHaveLength(1);
    });

    test('should send a source not sent yet', async () => {
      modalService.mockClosedModal(createFakeTransformerModal(), newTransformer);
      const tester = new NorthTransformersComponentTester(northConnector, true);
      await tester.notSentToggle.click();

      await tester.root.getByRole('button', { name: 'Send OIAnalytics setpoints to this North' }).click();

      expect(northConnectorService.addOrEditTransformer).toHaveBeenCalledWith('northId1', { ...newTransformer, id: '' });
      expect(notificationService.success).toHaveBeenCalledWith('north.transformers.added');
    });

    test('should save nothing when the source did not change', async () => {
      mockSourceModal({ saved: [], removed: [] });
      const tester = new NorthTransformersComponentTester(northConnector, true);

      await tester.source('South 1').click();

      expect(northConnectorService.addOrEditTransformer).not.toHaveBeenCalled();
      expect(notificationService.success).not.toHaveBeenCalled();
    });
  });
});

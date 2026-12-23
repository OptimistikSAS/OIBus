import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { NorthConnectorManifest, NorthType } from '@oibus/shared/connector/north-manifest.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { buildEngineSettings } from '../../../test/builders';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { ScanModeService } from '../../services/scan-mode.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { TransformerService } from '../../services/transformer.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { chooseSelectOrCreateEntry } from '../../shared/form/select-or-create/select-or-create.testing';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { FormServerTrustService } from '../../shared/server-trust/form-server-trust.service';
import { ServerTrustModalComponent } from '../../shared/server-trust/server-trust-modal/server-trust-modal.component';
import { TestConnectionResultModalComponent } from '../../shared/test-connection-result-modal/test-connection-result-modal.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { NorthSourceModalComponent } from '../north-transformers/north-source-modal/north-source-modal.component';
import { EditNorthComponent, NORTH_EDITION, NorthConnectorStep, NorthEdition } from './edit-north.component';

const manifest: NorthConnectorManifest = {
  ...testData.north.manifest,
  id: 'file-writer',
  settings: {
    ...testData.north.manifest.settings,
    attributes: [
      {
        type: 'string',
        key: 'outputFolder',
        translationKey: 'configuration.oibus.manifest.north.file-writer.output-folder',
        defaultValue: null,
        validators: [{ type: 'REQUIRED', arguments: [] }],
        displayProperties: { row: 0, columns: 4, displayInViewMode: true }
      }
    ]
  }
};

/** A manifest of a connector checking the identity of its server */
const sftpManifest: NorthConnectorManifest = {
  ...manifest,
  id: 'sftp',
  serverIdentity: 'ssh-host-key',
  settings: {
    ...manifest.settings,
    attributes: [
      ...manifest.settings.attributes,
      {
        type: 'string',
        key: 'host',
        translationKey: 'configuration.oibus.manifest.north.sftp.host',
        defaultValue: null,
        validators: [],
        displayProperties: { row: 1, columns: 4, displayInViewMode: true }
      }
    ]
  }
};

/** A manifest of a connector authenticating on its host: REST, with a bearer token by default */
const restManifest: NorthConnectorManifest = {
  ...sftpManifest,
  id: 'rest',
  serverIdentity: 'x509',
  settings: {
    ...sftpManifest.settings,
    attributes: [
      ...sftpManifest.settings.attributes,
      {
        type: 'object',
        key: 'authentication',
        translationKey: 'configuration.oibus.manifest.north.rest.authentication',
        attributes: [
          {
            type: 'string-select',
            key: 'type',
            translationKey: 'configuration.oibus.manifest.north.rest.authentication.type',
            selectableValues: ['none', 'bearer'],
            defaultValue: 'bearer',
            validators: [],
            displayProperties: { row: 0, columns: 4, displayInViewMode: true }
          }
        ],
        enablingConditions: [],
        validators: [],
        displayProperties: { visible: true, wrapInBox: false }
      }
    ]
  }
};

const identity = testData.serverTrust.identities.sshHostKey;
const { presented } = testData.serverTrust;

class EditNorthComponentTester {
  readonly fixture = TestBed.createComponent(EditNorthComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 4 });
  readonly name = this.root.getByLabelText('Name', { exact: true });
  readonly description = this.root.getByLabelText('Description', { exact: true });
  readonly outputFolder = this.root.getByLabelText('Output folder');
  readonly host = this.root.getByLabelText('Host');
  readonly scanMode = this.root.getByLabelText('Schedule');
  readonly numberOfElements = this.root.getByLabelText('Number of elements');
  readonly maxQueuedContents = this.root.getByLabelText('Maximum contents waiting to be cached');
  readonly maxQueuedContentSize = this.root.getByLabelText('Maximum memory of the contents waiting to be cached');
  // the sources sending data to the North: without south, only the OIBus API
  readonly dataSources = this.root.getByCss('oi-north-transformers tr.data-source');
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly testButton = this.root.getByRole('button', { name: 'Test settings' });
  readonly nextButton = this.root.getByRole('button', { name: 'Next' });
  readonly backButton = this.root.getByRole('button', { name: 'Back' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
  readonly closeButton = this.root.getByRole('button', { name: 'Close' });
  readonly reviewErrors = this.root.getByCss('#review-errors');
  readonly reviewChanges = this.root.getByCss('#review-changes');
  readonly transformerChanges = this.root.getByCss('#transformer-changes');
  readonly cachingSummary = this.root.getByCss('#caching-summary');

  /** Stops sending the data of the OIBus API, from the modal of its source */
  async stopSendingTheApi(transformers: Array<TransformerDTOWithOptions>) {
    TestBed.inject(MockModalService).mockClosedModal(createMock(NorthSourceModalComponent), {
      saved: [],
      removed: transformers.filter(transformer => transformer.source.type === 'oibus-api')
    });
    await this.root.getByRole('button', { name: 'Edit the transformers of OIBus API data source' }).click();
  }

  step(step: NorthConnectorStep) {
    return this.root.getByCss(`#north-step-${step}`);
  }

  async goTo(step: NorthConnectorStep) {
    await this.step(step).click();
  }

  /** The button of a mode of the connector step: "Duplicate existing" or "New settings" */
  connectorMode(name: 'Duplicate existing' | 'New settings') {
    return this.root.getByRole('button', { name, exact: true });
  }

  /** The card of an existing connector or of a type of the connector step, by the name it starts with */
  connectorCard(name: string) {
    return this.root.getByRole('button', { name: new RegExp(`^${name}`) });
  }
}

describe('EditNorthComponent', () => {
  let northConnectorService: MockObject<NorthConnectorService>;
  let notificationService: MockObject<NotificationService>;
  let unsavedChangesConfirmationService: MockObject<UnsavedChangesConfirmationService>;
  let activeModal: MockObject<NgbActiveModal>;
  let northConnector: NorthConnectorDTO;

  function configure(edition: NorthEdition) {
    const engineService = createMock(EngineService);
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));
    const engineSettings = buildEngineSettings();
    engineService.getEngineSettings.mockReturnValue(
      of({
        ...engineSettings,
        webServer: {
          ...engineSettings.webServer,
          contentEndpoint: { enabled: true, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
        }
      })
    );
    engineService.getRegistrationSettings.mockReturnValue(of(testData.oIAnalytics.registration.completed));
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideRouter([]),
        provideModalTesting(),
        { provide: NORTH_EDITION, useValue: edition },
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: ScanModeService, useValue: scanModeService },
        { provide: CertificateService, useValue: certificateService },
        { provide: TransformerService, useValue: transformerService },
        { provide: SouthConnectorService, useValue: southConnectorService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService },
        { provide: EngineService, useValue: engineService },
        { provide: UnsavedChangesConfirmationService, useValue: unsavedChangesConfirmationService }
      ]
    });
    TestBed.createComponent(DefaultValidationErrorsComponent);
  }

  let scanModeService: MockObject<ScanModeService>;
  let certificateService: MockObject<CertificateService>;
  let transformerService: MockObject<TransformerService>;
  let southConnectorService: MockObject<SouthConnectorService>;
  let confirmationService: MockObject<ConfirmationService>;

  beforeEach(() => {
    northConnectorService = createMock(NorthConnectorService);
    scanModeService = createMock(ScanModeService, { created: signal([]) });
    certificateService = createMock(CertificateService, { created: signal([]) });
    transformerService = createMock(TransformerService);
    southConnectorService = createMock(SouthConnectorService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    unsavedChangesConfirmationService = createMock(UnsavedChangesConfirmationService);
    activeModal = createMock(NgbActiveModal);

    northConnector = structuredClone(testData.north.list[0]);
    northConnectorService.getNorthManifest.mockReturnValue(of(manifest));
    northConnectorService.list.mockReturnValue(of(testData.north.listLight));
    northConnectorService.findById.mockReturnValue(of(northConnector));
    northConnectorService.create.mockReturnValue(of(northConnector));
    northConnectorService.update.mockReturnValue(of(undefined));
    scanModeService.list.mockReturnValue(of(testData.scanMode.list));
    certificateService.list.mockReturnValue(of([]));
    transformerService.list.mockReturnValue(of([]));
    southConnectorService.list.mockReturnValue(of([]));
    confirmationService.confirm.mockReturnValue(of(undefined));
    unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(true));
  });

  describe('create mode', () => {
    beforeEach(() => configure({ type: 'file-writer' }));

    test('should display an empty form with default values', async () => {
      const tester = new EditNorthComponentTester();

      await expect.element(tester.title).toHaveTextContent('Create File writer north connector');
      expect(northConnectorService.getNorthManifest).toHaveBeenCalledWith('file-writer');
      expect(northConnectorService.findById).not.toHaveBeenCalled();
      await expect.element(tester.name).toHaveValue('');
      await tester.goTo('caching');
      await expect.element(tester.numberOfElements).toHaveValue(1000);
      await expect.element(tester.dataSources).toHaveLength(0);
    });

    test('should go through the steps of a new connector, the next one opening once the current one is valid', async () => {
      const tester = new EditNorthComponentTester();
      // the settings come first, to be tested right away
      await expect.element(tester.step('settings')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.testButton).toBeVisible();
      await expect.element(tester.saveButton).not.toBeInTheDocument();
      await expect.element(tester.backButton).not.toBeInTheDocument();

      await tester.nextButton.click();
      await expect.element(tester.step('settings')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('settings')).toHaveClass('modal-step-invalid');

      await tester.outputFolder.fill('/out');
      // Enter in a field opens the next step too
      await userEvent.keyboard('{Enter}');
      await expect.element(tester.step('caching')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.numberOfElements).toBeVisible();
      // the schedule is required
      await tester.nextButton.click();
      await expect.element(tester.step('caching')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('caching')).toHaveClass('modal-step-invalid');

      await chooseSelectOrCreateEntry(tester.scanMode, 'scanMode1');
      await tester.nextButton.click();
      await expect.element(tester.root.getByRole('heading', { name: 'Data sources' })).toBeVisible();
      await tester.backButton.click();
      await expect.element(tester.step('caching')).toHaveAttribute('aria-current', 'step');
      await tester.nextButton.click();
      await tester.nextButton.click();
      await expect.element(tester.step('general')).toHaveAttribute('aria-current', 'step');
      // the name is required
      await tester.nextButton.click();
      await expect.element(tester.step('general')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('general')).toHaveClass('modal-step-invalid');

      await tester.name.fill('New north');
      await tester.nextButton.click();
      await expect.element(tester.step('review')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.saveButton).toBeVisible();
      await expect.element(tester.nextButton).not.toBeInTheDocument();
      await expect.element(tester.reviewErrors).not.toBeInTheDocument();
      await expect.element(tester.reviewChanges).not.toBeInTheDocument();
      await expect.element(tester.cachingSummary).toMatchTextContent(/Schedule\s*scanMode1/);
      await expect.element(tester.cachingSummary).toMatchTextContent(/Minimum delay between two transmissions\s*200 ms/);
    });

    test('should list the steps to fix in the review, and open them', async () => {
      const tester = new EditNorthComponentTester();
      await tester.goTo('review');

      await expect.element(tester.reviewErrors).toMatchTextContent(/Fix these steps before saving:\s*Settings\s*Cache\s*General/);
      await tester.reviewErrors.getByRole('button', { name: 'Cache' }).click();

      await expect.element(tester.step('caching')).toHaveAttribute('aria-current', 'step');
    });

    test('should not save an invalid form', async () => {
      const tester = new EditNorthComponentTester();
      await tester.goTo('review');

      await tester.saveButton.click();

      // the first step with an error opens
      await expect.element(tester.step('settings')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.root.getByText('This field is required').first()).toBeVisible();
      expect(northConnectorService.create).not.toHaveBeenCalled();
    });

    test('should check that the name is unique', async () => {
      const tester = new EditNorthComponentTester();
      await tester.goTo('general');

      await tester.name.fill(' north 2 ');
      await tester.goTo('review');
      await tester.saveButton.click();

      await expect.element(tester.step('general')).toHaveClass('modal-step-invalid');
      await tester.goTo('general');
      await expect.element(tester.root.getByText('Must be unique')).toBeVisible();
      expect(northConnectorService.create).not.toHaveBeenCalled();
    });

    test('should create a north connector', async () => {
      const tester = new EditNorthComponentTester();

      await tester.outputFolder.fill('/out');
      await tester.goTo('caching');
      await chooseSelectOrCreateEntry(tester.scanMode, 'scanMode1');
      await tester.goTo('general');
      await tester.name.fill('New north');
      await tester.description.fill('my description');
      await tester.goTo('review');
      await tester.saveButton.click();

      expect(northConnectorService.create).toHaveBeenCalledWith(
        {
          name: 'New north',
          type: 'file-writer',
          description: 'my description',
          enabled: true,
          settings: { outputFolder: '/out' },
          caching: {
            trigger: { scanModeId: 'scanModeId1', scanModeName: null, numberOfElements: 1000, numberOfFiles: 1 },
            throttling: { runMinDelay: 200, maxSize: 0, maxNumberOfElements: 10000, maxQueuedContents: 100, maxQueuedContentSize: 64 },
            error: { retryInterval: 5000, retryCount: 3, retentionDuration: 0, maxSize: 0 },
            archive: { enabled: false, retentionDuration: 72, maxSize: 0 }
          },
          transformers: []
        },
        ''
      );
      expect(notificationService.success).toHaveBeenCalledWith('north.created', { name: 'New north' });
      await vi.waitFor(() => expect(activeModal.close).toHaveBeenCalledWith(northConnector));
    });

    test('should create a north connector with the limits of its queue', async () => {
      const tester = new EditNorthComponentTester();

      await tester.outputFolder.fill('/out');
      await tester.goTo('caching');
      await chooseSelectOrCreateEntry(tester.scanMode, 'scanMode1');
      await expect.element(tester.maxQueuedContents).toHaveValue(100);
      await expect.element(tester.maxQueuedContentSize).toHaveValue(64);
      await tester.maxQueuedContents.fill('0');
      // the error shows once the field is left
      await tester.maxQueuedContentSize.click();
      await expect.element(tester.root.getByText(/must be at least 1/)).toBeInTheDocument();
      await tester.maxQueuedContents.fill('20');
      await tester.maxQueuedContentSize.fill('16');
      await tester.goTo('general');
      await tester.name.fill('New north');
      await tester.goTo('review');
      await expect.element(tester.cachingSummary).toMatchTextContent(/Maximum contents waiting to be cached\s*20/);
      await expect.element(tester.cachingSummary).toMatchTextContent(/Maximum memory of the contents waiting to be cached\s*16 MiB/);
      await tester.saveButton.click();

      expect(northConnectorService.create.mock.lastCall![0].caching.throttling).toEqual({
        runMinDelay: 200,
        maxSize: 0,
        maxNumberOfElements: 10000,
        maxQueuedContents: 20,
        maxQueuedContentSize: 16
      });
    });

    test('should test the connection with the settings only', async () => {
      const modalService = TestBed.inject(MockModalService);
      const fakeModal = createMock(TestConnectionResultModalComponent);
      modalService.mockClosedModal(fakeModal);
      const tester = new EditNorthComponentTester();
      await tester.goTo('settings');

      await tester.testButton.click();
      await expect.element(tester.root.getByText('This field is required').first()).toBeVisible();
      expect(fakeModal.runTest).not.toHaveBeenCalled();

      await tester.outputFolder.fill('/out');
      await tester.testButton.click();

      expect(fakeModal.runTest).toHaveBeenCalledWith('north', null, { outputFolder: '/out' }, 'file-writer');
    });

    test('should ask for confirmation before leaving a modified form', async () => {
      const tester = new EditNorthComponentTester();
      await expect.element(tester.name).toBeInTheDocument();
      expect(tester.fixture.componentInstance.canDismiss()).toBe(true);

      await tester.goTo('general');
      await tester.name.fill('New north');

      await expect(tester.fixture.componentInstance.canDismiss()).resolves.toBe(true);
      expect(unsavedChangesConfirmationService.confirmUnsavedChanges).toHaveBeenCalled();
    });

    test('should not leave a modified form when the confirmation is cancelled', async () => {
      const tester = new EditNorthComponentTester();
      await tester.goTo('general');
      await tester.name.fill('New north');
      unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(false));

      await expect(tester.fixture.componentInstance.canDismiss()).resolves.toBe(false);
    });

    test('should dismiss the editor with its Cancel and close buttons', async () => {
      const tester = new EditNorthComponentTester();

      await tester.cancelButton.click();
      expect(activeModal.dismiss).toHaveBeenCalledTimes(1);

      await tester.closeButton.click();
      expect(activeModal.dismiss).toHaveBeenCalledTimes(2);
    });
  });

  describe('edit mode', () => {
    beforeEach(() => configure({ northId: 'northId1' }));

    test('should display the north connector without mutating it', async () => {
      const tester = new EditNorthComponentTester();

      await expect.element(tester.title).toHaveTextContent('Edit North 1');
      expect(northConnectorService.findById).toHaveBeenCalledWith('northId1');
      await expect.element(tester.name).toHaveValue('North 1');
      await tester.goTo('settings');
      await expect.element(tester.outputFolder).toHaveValue('output-folder');
      await tester.goTo('caching');
      await expect.element(tester.scanMode).toHaveTextContent('scanMode1');
      await expect.element(tester.numberOfElements).toHaveValue(250);
      await tester.goTo('transformers');
      await expect.element(tester.dataSources).toHaveLength(1);
      expect(northConnector).toEqual(testData.north.list[0]);
    });

    test('should save an edited connector from any step', async () => {
      const tester = new EditNorthComponentTester();
      await expect.element(tester.name).toHaveValue('North 1');
      await tester.goTo('caching');
      // Save is the main action, Next a subtle one
      await expect.element(tester.nextButton).toHaveClass('btn-subtle');

      await tester.saveButton.click();

      expect(northConnectorService.update).toHaveBeenCalledWith('northId1', expect.objectContaining({ name: 'North 1' }));
    });

    test('should show what changed since the edited connector was saved', async () => {
      const tester = new EditNorthComponentTester();
      await expect.element(tester.name).toHaveValue('North 1');
      await tester.goTo('review');
      await expect.element(tester.reviewChanges).toHaveTextContent('No change since the connector was saved');
      await expect.element(tester.transformerChanges).not.toBeInTheDocument();

      await tester.goTo('general');
      await tester.description.fill('changed description');
      await tester.goTo('caching');
      await tester.numberOfElements.fill('300');
      await tester.goTo('transformers');
      await tester.stopSendingTheApi(northConnector.transformers);
      await tester.goTo('review');

      await expect.element(tester.reviewChanges).toHaveTextContent('Changes since the connector was saved: 3');
      await expect.element(tester.transformerChanges).toHaveTextContent('Transformers added: 0 · changed: 0 · removed: 1');
      await expect.element(tester.cachingSummary).toMatchTextContent(/Number of elements\s*Changed\s*300\s*Was\s*250/);
    });

    test('should accept its own name', async () => {
      const tester = new EditNorthComponentTester();
      await expect.element(tester.name).toHaveValue('North 1');

      await tester.goTo('general');
      await tester.name.fill('north 1');
      await tester.saveButton.click();

      expect(northConnectorService.update).toHaveBeenCalled();
    });

    test('should update the north connector with the in-memory transformers', async () => {
      const tester = new EditNorthComponentTester();
      await expect.element(tester.name).toHaveValue('North 1');

      await tester.goTo('transformers');
      await expect.element(tester.dataSources).toHaveLength(1);
      await tester.stopSendingTheApi(northConnector.transformers);
      await tester.goTo('general');
      await tester.description.fill('updated');
      await tester.saveButton.click();

      expect(northConnectorService.removeTransformer).not.toHaveBeenCalled();
      const [northId, command] = northConnectorService.update.mock.lastCall!;
      expect(northId).toBe('northId1');
      expect(command).toEqual(
        expect.objectContaining({
          name: 'North 1',
          description: 'updated',
          caching: expect.objectContaining({
            trigger: { scanModeId: 'scanModeId1', scanModeName: null, numberOfElements: 250, numberOfFiles: 1 }
          })
        })
      );
      expect(command.transformers.map(transformer => transformer.id)).toEqual(['northTransformerId1', 'northTransformerId3']);
      expect(command.transformers[0]).toEqual(expect.objectContaining({ id: 'northTransformerId1', transformerId: 'transformerId1' }));
      expect(notificationService.success).toHaveBeenCalledWith('north.updated', { name: 'North 1' });
      expect(northConnectorService.findById).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(activeModal.close).toHaveBeenCalledWith(northConnector));
    });

    test('should test the connection of the edited connector', async () => {
      const modalService = TestBed.inject(MockModalService);
      const fakeModal = createMock(TestConnectionResultModalComponent);
      modalService.mockClosedModal(fakeModal);
      const tester = new EditNorthComponentTester();
      await tester.goTo('settings');
      await expect.element(tester.outputFolder).toHaveValue('output-folder');

      await tester.testButton.click();

      expect(fakeModal.runTest).toHaveBeenCalledWith('north', 'northId1', { outputFolder: 'output-folder' }, 'file-writer');
    });
  });

  describe('duplicate mode', () => {
    beforeEach(() => configure({ duplicateId: 'northId1' }));

    test('should create a copy of the duplicated connector', async () => {
      const tester = new EditNorthComponentTester();

      await expect.element(tester.title).toHaveTextContent('Create File writer north connector');
      expect(northConnectorService.findById).toHaveBeenCalledWith('northId1');
      // the copy has its own name
      await expect.element(tester.name).toHaveValue('North 1 copy');
      await tester.goTo('review');
      // a copy is new: nothing to compare with
      await expect.element(tester.reviewChanges).not.toBeInTheDocument();
      await tester.saveButton.click();

      expect(northConnectorService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'North 1 copy', type: 'file-writer' }),
        'northId1'
      );
      expect(northConnectorService.create.mock.lastCall![0].transformers).toHaveLength(3);
    });
  });

  describe('connector step', () => {
    const northTypes: Array<NorthType> = [
      { id: 'console', category: 'debug', types: ['file'] },
      { id: 'file-writer', category: 'file', types: ['file'] }
    ];

    beforeEach(() => {
      northConnectorService.getNorthTypes.mockReturnValue(of(northTypes));
      configure({});
    });

    test('should start a new connector with the type chosen in the first step, opening the next step', async () => {
      const tester = new EditNorthComponentTester();
      await expect.element(tester.step('connector')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.title).toHaveTextContent('Create a north connector');
      await expect.element(tester.connectorMode('New settings')).toHaveAttribute('aria-pressed', 'true');
      await expect.element(tester.root.getByRole('group', { name: 'Debug' })).toBeInTheDocument();
      await expect.element(tester.name).not.toBeInTheDocument();

      // a type is required
      await tester.nextButton.click();
      await expect.element(tester.root.getByText('This field is required')).toBeVisible();
      await expect.element(tester.step('connector')).toHaveClass('modal-step-invalid');
      expect(northConnectorService.getNorthManifest).not.toHaveBeenCalled();
      // the other steps cannot be opened before
      await expect.element(tester.step('settings')).toBeDisabled();

      // choosing the type opens the next step, without Next
      await tester.connectorCard('File writer').click();

      await expect.element(tester.step('settings')).toHaveAttribute('aria-current', 'step');
      await expect.element(tester.step('general')).toBeEnabled();
      await expect.element(tester.title).toHaveTextContent('Create File writer north connector');
      expect(northConnectorService.getNorthManifest).toHaveBeenCalledWith('file-writer');
      expect(northConnectorService.findById).not.toHaveBeenCalled();
    });

    test('should duplicate the existing connector chosen in the first step', async () => {
      const tester = new EditNorthComponentTester();

      await tester.connectorMode('Duplicate existing').click();
      await tester.connectorCard('North 1').click();
      await tester.goTo('general');
      await expect.element(tester.name).toHaveValue('North 1 copy');
      expect(northConnectorService.findById).toHaveBeenCalledWith('northId1');
      await tester.goTo('review');
      await tester.saveButton.click();

      expect(northConnectorService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'North 1 copy', type: 'file-writer' }),
        'northId1'
      );
      expect(northConnectorService.create.mock.lastCall![0].transformers).toHaveLength(3);
    });

    test('should start the connector over, once confirmed, when another one is chosen', async () => {
      const tester = new EditNorthComponentTester();
      await tester.connectorMode('Duplicate existing').click();
      await tester.connectorCard('North 1').click();
      await expect.element(tester.step('settings')).toHaveAttribute('aria-current', 'step');

      // back to the same connector: it is kept
      await tester.goTo('connector');
      await tester.goTo('caching');
      await expect.element(tester.step('caching')).toHaveAttribute('aria-current', 'step');
      expect(confirmationService.confirm).not.toHaveBeenCalled();
      expect(northConnectorService.findById).toHaveBeenCalledTimes(1);

      // a type starts it over, without the transformers of the duplicated connector
      await tester.goTo('connector');
      await tester.connectorMode('New settings').click();
      await tester.connectorCard('Console').click();
      // coming back to the step, choosing another connector does not leave it: Next does, once confirmed
      await expect.element(tester.step('connector')).toHaveAttribute('aria-current', 'step');
      expect(confirmationService.confirm).not.toHaveBeenCalled();
      await tester.nextButton.click();
      expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'north.steps.confirm-connector-change', danger: true });
      await expect.element(tester.step('settings')).toHaveAttribute('aria-current', 'step');
      expect(northConnectorService.getNorthManifest).toHaveBeenLastCalledWith('console');
      await tester.goTo('general');
      await expect.element(tester.name).toHaveValue('');
      await tester.goTo('transformers');
      await expect.element(tester.dataSources).toHaveLength(0);
    });

    test('should not open the next step when a type is chosen again after going back to the connector step', async () => {
      const tester = new EditNorthComponentTester();
      await tester.connectorCard('File writer').click();
      await expect.element(tester.step('settings')).toHaveAttribute('aria-current', 'step');

      await tester.backButton.click();
      await expect.element(tester.step('connector')).toHaveAttribute('aria-current', 'step');
      // picking a type no longer leaves the step: Next does
      await tester.connectorCard('File writer').click();
      await tester.connectorCard('Console').click();

      await expect.element(tester.step('connector')).toHaveAttribute('aria-current', 'step');
      expect(northConnectorService.getNorthManifest).toHaveBeenCalledTimes(1);
      expect(confirmationService.confirm).not.toHaveBeenCalled();
    });

    test('should not ask for confirmation to leave once the connector is saved', async () => {
      const tester = new EditNorthComponentTester();
      await tester.connectorCard('File writer').click();
      await tester.outputFolder.fill('/out');
      await tester.goTo('caching');
      await chooseSelectOrCreateEntry(tester.scanMode, 'scanMode1');
      await tester.goTo('general');
      await tester.name.fill('New north');
      await tester.goTo('review');

      await tester.saveButton.click();

      expect(northConnectorService.create).toHaveBeenCalled();
      expect(tester.fixture.componentInstance.canDismiss()).toBe(true);
      expect(unsavedChangesConfirmationService.confirmUnsavedChanges).not.toHaveBeenCalled();
    });

    test('should ask for confirmation before leaving once a connector is chosen', async () => {
      const tester = new EditNorthComponentTester();
      await expect.element(tester.step('connector')).toHaveAttribute('aria-current', 'step');
      expect(tester.fixture.componentInstance.canDismiss()).toBe(true);
      unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(false));

      await tester.connectorCard('Console').click();

      await expect(tester.fixture.componentInstance.canDismiss()).resolves.toBe(false);
    });
  });

  describe('credentials sent without TLS', () => {
    beforeEach(() => {
      northConnectorService.getNorthManifest.mockReturnValue(of(restManifest));
      configure({ type: 'rest' });
    });

    test('should warn while the settings send the credentials over HTTP', async () => {
      const tester = new EditNorthComponentTester();
      const hint = tester.root.getByCss('.clear-text-credentials-hint');

      await tester.host.fill('http://api.example.com');
      await expect
        .element(hint)
        .toHaveTextContent(
          'With these settings, the credentials cross the network in clear: use a URL with TLS (https://, mqtts://, wss://, or ' +
            'the https protocol), FTPS in an FTP connector, or tls=true in a MongoDB connection string, unless OIBus reaches the server through a trusted ' +
            'network.'
        );

      await tester.host.fill('https://api.example.com');
      await expect.element(hint).not.toBeInTheDocument();
    });
  });

  describe('server identity', () => {
    let modalService: MockModalService<unknown>;
    let testModal: MockObject<TestConnectionResultModalComponent>;
    let trustModal: MockObject<ServerTrustModalComponent>;

    beforeEach(() => {
      northConnectorService.getNorthManifest.mockReturnValue(of(sftpManifest));
      testModal = createMock(TestConnectionResultModalComponent);
      trustModal = createMock(ServerTrustModalComponent);
    });

    describe('create mode', () => {
      beforeEach(() => {
        configure({ type: 'sftp' });
        modalService = TestBed.inject(MockModalService);
      });

      async function fillNewConnector(tester: EditNorthComponentTester) {
        await tester.goTo('caching');
        await chooseSelectOrCreateEntry(tester.scanMode, 'scanMode1');
        await tester.goTo('general');
        await tester.name.fill('New north');
        await tester.goTo('review');
      }

      test('should trust the identity of the server in the form from the connection test, and save it', async () => {
        modalService.mockClosedModal(testModal);
        northConnectorService.retrieveServerIdentity.mockReturnValue(of(presented.trusted));
        const tester = new EditNorthComponentTester();
        await tester.outputFolder.fill('/out');
        await tester.host.fill('server');

        await tester.testButton.click();
        expect(testModal.runTest).toHaveBeenCalledWith('north', null, { outputFolder: '/out', host: 'server' }, 'sftp');
        const options = testModal.allowServerTrust.mock.lastCall![0];
        expect(options.trusted).toBeNull();
        await firstValueFrom(options.trust(identity));
        // kept in the form, not saved yet
        expect(TestBed.inject(FormServerTrustService).get('north')).toEqual(identity);
        expect(northConnectorService.create).not.toHaveBeenCalled();

        // the next test shows it as trusted
        await tester.testButton.click();
        expect(testModal.allowServerTrust.mock.lastCall![0].trusted).toEqual(identity);

        await fillNewConnector(tester);
        await tester.saveButton.click();

        expect(northConnectorService.retrieveServerIdentity).toHaveBeenCalledWith(
          'create',
          { outputFolder: '/out', host: 'server' },
          'sftp'
        );
        expect(northConnectorService.create).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'New north', serverTrust: { identity } }),
          ''
        );
      });

      test('should drop the identity trusted in the form when the settings connect to another server', async () => {
        modalService.mockClosedModal(testModal);
        northConnectorService.retrieveServerIdentity.mockReturnValue(of(null));
        const tester = new EditNorthComponentTester();
        await tester.outputFolder.fill('/out');
        await tester.host.fill('server');
        await tester.testButton.click();
        await firstValueFrom(testModal.allowServerTrust.mock.lastCall![0].trust(identity));
        const formServerTrust = TestBed.inject(FormServerTrustService);

        // another setting keeps it
        await tester.outputFolder.fill('/out2');
        expect(formServerTrust.get('north')).toEqual(identity);

        await tester.host.fill('other-server');
        expect(formServerTrust.get('north')).toBeNull();

        await fillNewConnector(tester);
        await tester.saveButton.click();

        expect(northConnectorService.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'New north' }), '');
        expect(northConnectorService.create.mock.lastCall![0].serverTrust).toBeUndefined();
      });

      test('should forget the identity trusted in the form when the form is left', async () => {
        modalService.mockClosedModal(testModal);
        const tester = new EditNorthComponentTester();
        await tester.outputFolder.fill('/out');
        await tester.testButton.click();
        await firstValueFrom(testModal.allowServerTrust.mock.lastCall![0].trust(identity));

        tester.fixture.destroy();

        expect(TestBed.inject(FormServerTrustService).get('north')).toBeNull();
      });
    });

    describe('edit mode', () => {
      beforeEach(() => {
        configure({ northId: 'northId1' });
        modalService = TestBed.inject(MockModalService);
      });

      test('should test the connection with the identity the connector trusts', async () => {
        const trusted = testData.serverTrust.trustedIdentities.otherSshHostKey;
        northConnector.serverTrust = { identity: trusted };
        modalService.mockClosedModal(testModal);
        const tester = new EditNorthComponentTester();
        await tester.goTo('settings');
        await expect.element(tester.outputFolder).toHaveValue('output-folder');

        await tester.testButton.click();

        expect(testModal.allowServerTrust).toHaveBeenCalledWith({ trusted, trust: expect.any(Function) });
        expect(testModal.runTest).toHaveBeenCalledWith('north', 'northId1', { outputFolder: 'output-folder', host: null }, 'file-writer');
      });

      test.each([presented.unknown, presented.changed])(
        'should save with the identity of the server, $status, once trusted',
        async presentedIdentity => {
          northConnectorService.retrieveServerIdentity.mockReturnValue(of(presentedIdentity));
          modalService.mockClosedModal(trustModal, 'trust');
          const tester = new EditNorthComponentTester();
          await expect.element(tester.name).toHaveValue('North 1');

          await tester.saveButton.click();

          expect(northConnectorService.retrieveServerIdentity).toHaveBeenCalledWith(
            'northId1',
            { outputFolder: 'output-folder', host: null },
            'file-writer'
          );
          expect(trustModal.prepare).toHaveBeenCalledWith('save', presentedIdentity, null);
          expect(northConnectorService.update).toHaveBeenCalledWith(
            'northId1',
            expect.objectContaining({ name: 'North 1', serverTrust: { identity } })
          );
          expect(TestBed.inject(FormServerTrustService).get('north')).toEqual(identity);
        }
      );

      test('should save without the identity of the server when the user goes on without trusting it', async () => {
        northConnectorService.retrieveServerIdentity.mockReturnValue(of(presented.changed));
        modalService.mockClosedModal(trustModal, 'skip');
        const tester = new EditNorthComponentTester();
        await expect.element(tester.name).toHaveValue('North 1');

        await tester.saveButton.click();

        expect(trustModal.prepare).toHaveBeenCalled();
        expect(northConnectorService.update).toHaveBeenCalledWith('northId1', expect.objectContaining({ name: 'North 1' }));
        expect(northConnectorService.update.mock.lastCall![1].serverTrust).toBeUndefined();
      });

      test('should not save when the review of the identity of the server is cancelled', async () => {
        northConnectorService.retrieveServerIdentity.mockReturnValue(of(presented.unknown));
        modalService.mockDismissedModal(trustModal);
        const tester = new EditNorthComponentTester();
        await expect.element(tester.name).toHaveValue('North 1');

        await tester.saveButton.click();

        expect(trustModal.prepare).toHaveBeenCalled();
        expect(northConnectorService.update).not.toHaveBeenCalled();
        await expect.element(tester.saveButton).toBeEnabled();
      });

      test.each([
        { description: 'is trusted', presented$: of(presented.trusted) },
        { description: 'is not checked', presented$: of(null) },
        { description: 'cannot be retrieved', presented$: throwError(() => new Error('unreachable')) }
      ])('should save directly when the identity of the server $description', async ({ presented$ }) => {
        northConnector.serverTrust = { identity: null };
        northConnectorService.retrieveServerIdentity.mockReturnValue(presented$);
        const tester = new EditNorthComponentTester();
        await expect.element(tester.name).toHaveValue('North 1');

        // no modal is set up: opening one would fail
        await tester.saveButton.click();

        expect(northConnectorService.retrieveServerIdentity).toHaveBeenCalled();
        expect(northConnectorService.update).toHaveBeenCalledWith('northId1', expect.objectContaining({ name: 'North 1' }));
        expect(northConnectorService.update.mock.lastCall![1].serverTrust).toBeUndefined();
      });

      test('should not retrieve the identity of the server of a disabled connector', async () => {
        northConnector.enabled = false;
        const tester = new EditNorthComponentTester();
        await expect.element(tester.name).toHaveValue('North 1');

        await tester.saveButton.click();

        expect(northConnectorService.retrieveServerIdentity).not.toHaveBeenCalled();
        expect(northConnectorService.update).toHaveBeenCalledWith('northId1', expect.objectContaining({ enabled: false }));
      });
    });

    test('should not retrieve the identity of the server when the connector does not check it', async () => {
      northConnectorService.getNorthManifest.mockReturnValue(of(manifest));
      configure({ northId: 'northId1' });
      TestBed.inject(MockModalService).mockClosedModal(testModal);
      const tester = new EditNorthComponentTester();
      await expect.element(tester.name).toHaveValue('North 1');

      await tester.goTo('settings');
      await tester.testButton.click();
      await tester.saveButton.click();

      expect(testModal.allowServerTrust).not.toHaveBeenCalled();
      expect(northConnectorService.retrieveServerIdentity).not.toHaveBeenCalled();
      expect(northConnectorService.update).toHaveBeenCalled();
    });
  });
});

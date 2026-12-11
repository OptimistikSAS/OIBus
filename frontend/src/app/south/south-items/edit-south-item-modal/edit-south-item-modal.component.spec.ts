import { HttpErrorResponse } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthItemGroupDTO,
  SouthItemNorthTransformerCommandDTO,
  SouthItemTransformerScope
} from '@oibus/shared/api/south-connector.model';
import { OIBusScanModeAttribute } from '@oibus/shared/connector/form.model';
import { OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildSouthItemGroup, buildSouthItemGroupCommand } from '../../../../test/builders';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { TransformerService } from '../../../services/transformer.service';
import { DefaultValidationErrorsComponent } from '../../../shared/default-validation-errors/default-validation-errors.component';
import { chooseSelectOrCreateEntry, selectOrCreateEntryNames } from '../../../shared/form/select-or-create/select-or-create.testing';
import { MockModalService, provideModalTesting } from '../../../shared/mock-modal.service.testing';
import { UnsavedChangesConfirmationService } from '../../../shared/unsaved-changes-confirmation.service';
import { EditSouthItemGroupModalComponent } from '../edit-south-item-group-modal/edit-south-item-group-modal.component';
import { SentToTransformerModalComponent } from '../sent-to-transformer-modal/sent-to-transformer-modal.component';
import { FakeSouthItemGroups, fakeSouthItemGroups } from '../south-item-groups.testing';
import EditSouthItemModalComponent from './edit-south-item-modal.component';

const manifest = testData.south.manifest;
const opcuaManifest: SouthConnectorManifest = { ...manifest, id: 'opcua' };
const mqttManifest: SouthConnectorManifest = { ...manifest, id: 'mqtt' };
const subscriptionManifest: SouthConnectorManifest = {
  ...manifest,
  items: {
    ...manifest.items,
    rootAttribute: {
      ...manifest.items.rootAttribute,
      attributes: manifest.items.rootAttribute.attributes.map(attribute =>
        attribute.key === 'scanMode' ? { ...(attribute as OIBusScanModeAttribute), acceptableType: 'SUBSCRIPTION' } : attribute
      )
    }
  }
};
const southConnectorCommand = testData.south.command;
const scanModes = testData.scanMode.list;
const southId = testData.south.list[0].id;
const [savedItem1, savedItem2] = testData.south.list[0].items;
// North 2 gets no data of the south: a transformer is attached to it in the Sent to section
const northTransformer: SouthItemNorthTransformerCommandDTO = {
  northId: 'northId2',
  scope: 'item',
  transformerId: 'transformerId2',
  options: {}
};

class EditSouthItemModalComponentTester {
  readonly fixture = TestBed.createComponent(EditSouthItemModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 4 });
  readonly name = this.root.getByLabelText('Name', { exact: true });
  readonly description = this.root.getByLabelText('Description', { exact: true });
  readonly groupToggle = this.root.getByRole('button', { name: 'Group', exact: true });
  readonly scanMode = this.root.getByLabelText('Schedule');
  readonly enabled = this.root.getByLabelText('Enabled');
  /** The Disabled choice of the status, by its label: its radio button is hidden behind it */
  readonly disable = this.root.getByCss('label[for="item-enabled-disabled"]');
  readonly groupSettingsInfo = this.root.getByCss('#group-settings-info');
  readonly maxReadInterval = this.root.getByLabelText('Max read interval');
  readonly readDelay = this.root.getByLabelText('Read delay');
  readonly startTimeOffset = this.root.getByLabelText('Start time offset');
  readonly endTimeOffset = this.root.getByLabelText('End time offset');
  readonly recoveryStrategy = this.root.getByLabelText('Recovery strategy');
  readonly emptyIntervalStrategy = this.root.getByLabelText('When no data is found');
  readonly cachingStrategy = this.root.getByLabelText('Caching strategy');
  readonly thresholdType = this.root.getByLabelText('Threshold type');
  readonly threshold = this.root.getByLabelText('Threshold', { exact: true });
  readonly rangeLow = this.root.getByLabelText('Range low');
  readonly rangeHigh = this.root.getByLabelText('Range high');
  readonly maxCachingInterval = this.root.getByLabelText('Max caching interval');
  readonly saveButton = this.root.getByRole('button', { name: 'Save', exact: true });
  readonly okButton = this.root.getByRole('button', { name: 'OK', exact: true });
  readonly saveAndAddAnotherButton = this.root.getByRole('button', { name: 'Save & add another' });
  readonly okAndAddAnotherButton = this.root.getByRole('button', { name: 'OK & add another' });
  readonly cancelButton = this.root.getByCss('.modal-footer').getByRole('button', { name: 'Cancel' });
  readonly createGroupButton = this.root.getByRole('button', { name: 'Create a new group...' });
  readonly mustBeUnique = this.root.getByText('Must be unique');
  readonly groupScanMode = this.root.getByCss('#group-scan-mode');
  /** The toggle of the history and caching settings, folded at first */
  readonly advancedToggle = this.root.getByCss('#advanced-toggle');
  readonly changeCount = this.root.getByCss('#change-count');
  readonly runTestButton = this.root.getByCss('#item-test #test-item');

  /** The row of a North in the Sent to section */
  northRow(northName: string) {
    return this.root.getByRole('listitem').filter({ hasText: northName });
  }

  /** Sends the item to a North through "my transformer 2", chosen in the modal opened from the Sent to section */
  async attachTransformer(northName: string, scope: SouthItemTransformerScope = 'item') {
    const northId = testData.north.list.find(north => north.name === northName)!.id;
    TestBed.inject(MockModalService).mockClosedModal(createMock(SentToTransformerModalComponent), {
      northId,
      scope,
      transformerId: 'transformerId2',
      options: {}
    });
    await this.root.getByRole('button', { name: `Send the item to ${northName}` }).click();
  }

  async save() {
    await this.saveButton.click();
  }

  groupOption(name: string) {
    return this.root.getByRole('button', { name, exact: true });
  }

  async selectGroup(name: string) {
    await this.groupToggle.click();
    await this.groupOption(name).click();
  }
}

describe('EditSouthItemModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let unsavedChangesService: MockObject<UnsavedChangesConfirmationService>;
  let groupA: SouthItemGroupDTO;
  let groupB: SouthItemGroupDTO;
  let groups: FakeSouthItemGroups;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    unsavedChangesService = createMock(UnsavedChangesConfirmationService);
    groupA = buildSouthItemGroup('group1', 'GroupA', scanModes[0], {
      historySettings: {
        startTimeOffset: 500,
        endTimeOffset: 600,
        maxReadInterval: 60,
        readDelay: 10,
        recoveryStrategy: 'newest',
        emptyIntervalStrategy: 'advance',
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      }
    });
    groupB = buildSouthItemGroup('group2', 'GroupB', scanModes[1]);
    groups = fakeSouthItemGroups([groupA, groupB]);

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideHttpClientTesting(),
        provideModalTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: SouthConnectorService, useValue: createMock(SouthConnectorService) },
        {
          provide: NorthConnectorService,
          useValue: createMock(NorthConnectorService, {
            list: () => of(testData.north.listLight),
            findById: (northId: string) => of(testData.north.list.find(north => north.id === northId)!),
            getNorthManifest: (type: OIBusNorthType) => of({ ...testData.north.manifest, id: type })
          })
        },
        { provide: TransformerService, useValue: createMock(TransformerService, { list: () => of(testData.transformers.customList) }) },
        { provide: UnsavedChangesConfirmationService, useValue: unsavedChangesService }
      ]
    });

    TestBed.createComponent(DefaultValidationErrorsComponent);
  });

  interface OpenOptions {
    item?: SouthConnectorItemDTO | SouthConnectorItemCommandDTO;
    itemList?: Array<SouthConnectorItemDTO | SouthConnectorItemCommandDTO>;
    itemManifest?: SouthConnectorManifest;
    tableIndex?: number;
    directSave?: boolean;
    previousItem?: SouthConnectorItemCommandDTO;
    /** The item a new one starts from, e.g. the one the tables of a database give */
    prefill?: SouthConnectorItemCommandDTO;
    /** False to keep the history and caching settings folded, as they are at first */
    unfold?: boolean;
  }

  /** Opens the modal like its openers do: for creation, or for edition / copy of `item`, its folded settings unfolded by default. */
  async function open(mode: 'create' | 'edit' | 'copy', options: OpenOptions = {}) {
    const {
      item = savedItem1,
      itemList = [],
      itemManifest = manifest,
      tableIndex = 0,
      directSave = true,
      previousItem = null,
      prefill = null,
      unfold = true
    } = options;
    const tester = new EditSouthItemModalComponentTester();
    const component = tester.fixture.componentInstance;
    component.directSave = directSave;
    switch (mode) {
      case 'create':
        component.prepareForCreation(itemList, scanModes, [], groups, itemManifest, southId, southConnectorCommand, previousItem, prefill);
        break;
      case 'edit':
        component.prepareForEdition(itemList, scanModes, [], groups, itemManifest, item, southId, southConnectorCommand, tableIndex);
        break;
      case 'copy':
        component.prepareForCopy(itemList, scanModes, [], groups, itemManifest, item, southId, southConnectorCommand);
        break;
    }
    if (unfold && component.advancedTitleKey()) {
      await tester.advancedToggle.click();
    }
    return tester;
  }

  function savedCommand(): SouthConnectorItemCommandDTO {
    return activeModal.close.mock.lastCall![0];
  }

  test('should populate the form in edit mode', async () => {
    const tester = await open('edit');

    await expect.element(tester.title).toHaveTextContent('Edit item');
    await expect.element(tester.name).toHaveValue(savedItem1.name);
    await expect.element(tester.scanMode).toHaveTextContent(scanModes[0].name);
    await expect.element(tester.enabled).toBeChecked();
    await expect.element(tester.groupToggle).toHaveTextContent('None');
    await expect.element(tester.groupSettingsInfo).not.toBeInTheDocument();
  });

  test.each([
    { mode: 'create' as const, title: 'Add a new item to the south connector' },
    { mode: 'edit' as const, title: 'Edit item' }
  ])('should default the historian fields in $mode mode when they are not set', async ({ mode, title }) => {
    const itemWithNullHistorianFields: SouthConnectorItemDTO = {
      ...savedItem1,
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      emptyIntervalStrategy: null
    };
    const tester = await open(mode, { item: itemWithNullHistorianFields });

    await expect.element(tester.title).toHaveTextContent(title);
    await expect.element(tester.maxReadInterval).toHaveValue(3600);
    await expect.element(tester.readDelay).toHaveValue(200);
    await expect.element(tester.startTimeOffset).toHaveValue(0);
    await expect.element(tester.endTimeOffset).toHaveValue(0);
    await expect.element(tester.recoveryStrategy).toHaveDisplayValue('From oldest to newest');
    await expect.element(tester.emptyIntervalStrategy).toHaveDisplayValue('Query the same period again next time');
  });

  test('should only offer polling schedules to a polling connector', async () => {
    const tester = await open('create');

    expect(await selectOrCreateEntryNames(tester.scanMode)).toEqual([scanModes[0].name, scanModes[1].name, 'Create a new scan mode...']);
  });

  test('should create an item', async () => {
    const tester = await open('create');

    await tester.name.fill('new item');
    await chooseSelectOrCreateEntry(tester.scanMode, scanModes[1].name);
    await tester.disable.click();
    await tester.maxReadInterval.fill('60');
    await tester.save();

    expect(savedCommand()).toEqual(
      expect.objectContaining({
        id: '',
        name: 'new item',
        enabled: false,
        scanModeId: scanModes[1].id,
        scanModeName: scanModes[1].name,
        groupId: null,
        groupName: null,
        maxReadInterval: 60,
        readDelay: 200,
        startTimeOffset: 0,
        endTimeOffset: 0,
        recoveryStrategy: 'oldest',
        emptyIntervalStrategy: 'keep',
        cachingStrategy: 'allValues',
        thresholdType: null,
        threshold: null
      })
    );
  });

  test('should save the edited item with its id', async () => {
    const tester = await open('edit');

    await tester.name.fill('renamed');
    await tester.saveButton.click();

    expect(savedCommand()).toEqual(expect.objectContaining({ id: savedItem1.id, name: 'renamed', scanModeId: scanModes[0].id }));
  });

  test('should load and save the description of an edited item', async () => {
    const tester = await open('edit', { item: { ...savedItem1, description: 'Reactor inlet' } });

    await expect.element(tester.description).toHaveValue('Reactor inlet');
    await tester.description.fill('  Temperature of the reactor inlet  ');
    await tester.saveButton.click();

    expect(savedCommand()).toEqual(expect.objectContaining({ id: savedItem1.id, description: 'Temperature of the reactor inlet' }));
  });

  test('should save a blank description as none', async () => {
    const tester = await open('edit', { item: { ...savedItem1, description: 'Reactor inlet' } });

    await tester.description.fill('   ');
    await tester.saveButton.click();

    expect(savedCommand()).toEqual(expect.objectContaining({ description: null }));
  });

  test('should create an item without description', async () => {
    const tester = await open('create');

    await expect.element(tester.description).toHaveValue('');
    await tester.name.fill('new item');
    await chooseSelectOrCreateEntry(tester.scanMode, scanModes[0].name);
    await tester.save();

    expect(savedCommand()).toEqual(expect.objectContaining({ name: 'new item', description: null }));
  });

  test('should keep the description of a copied item', async () => {
    const tester = await open('copy', { item: { ...savedItem1, description: 'Reactor inlet' } });

    await expect.element(tester.description).toHaveValue('Reactor inlet');
    await tester.saveButton.click();

    expect(savedCommand()).toEqual(expect.objectContaining({ id: '', name: `${savedItem1.name}-copy`, description: 'Reactor inlet' }));
  });

  test('should not save an invalid item, and show what to fix', async () => {
    const tester = await open('create');

    await tester.save();

    expect(activeModal.close).not.toHaveBeenCalled();
    await expect.element(tester.root.getByText('This field is required').first()).toBeVisible();
  });

  describe('one page', () => {
    test('should save a new item when pressing Enter in a field, once it is valid', async () => {
      const tester = await open('create');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[0].name);

      // not from a radio button, nor before the item is valid
      await tester.disable.click();
      await userEvent.keyboard('{Enter}');
      await tester.name.click();
      await userEvent.keyboard('{Enter}');
      expect(activeModal.close).not.toHaveBeenCalled();

      await tester.name.fill('new item');
      await userEvent.keyboard('{Enter}');

      expect(activeModal.close).toHaveBeenCalledTimes(1);
      expect(savedCommand()).toEqual(expect.objectContaining({ name: 'new item', enabled: false }));
    });

    test('should save an edited item once when pressing Enter in a field', async () => {
      const tester = await open('edit');

      await tester.name.fill('renamed');
      await userEvent.keyboard('{Enter}');

      expect(activeModal.close).toHaveBeenCalledTimes(1);
      expect(savedCommand()).toEqual(expect.objectContaining({ name: 'renamed' }));
    });

    test('should show the item, where its data goes, and its test on one page', async () => {
      const tester = await open('create');

      await expect.element(tester.name).toBeVisible();
      await expect.element(tester.root.getByRole('heading', { level: 5, name: 'Sent to' })).toBeVisible();
      await expect.element(tester.runTestButton).toBeVisible();
      await expect.element(tester.saveButton).toBeVisible();
    });

    test('should fold the history settings, summed up', async () => {
      const tester = await open('edit', { unfold: false });

      await expect.element(tester.advancedToggle).toHaveTextContent('Reading settingsUp to 3600 s per query, 200 ms delay');
      await expect.element(tester.advancedToggle).toHaveAttribute('aria-expanded', 'false');
      await expect.element(tester.maxReadInterval).not.toBeVisible();

      await tester.advancedToggle.click();

      await expect.element(tester.advancedToggle).toHaveTextContent('Reading settings');
      await expect.element(tester.maxReadInterval).toBeVisible();
    });

    test('should sum up the settings of the group the item uses', async () => {
      const item: SouthConnectorItemDTO = { ...savedItem1, group: groupA };
      const tester = await open('edit', { item, unfold: false });

      await expect.element(tester.advancedToggle).toHaveTextContent('Reading settingsSettings of the group GroupA');
    });

    test('should sum up the caching strategy of an IoT connector', async () => {
      const item: SouthConnectorItemDTO = { ...savedItem1, cachingStrategy: 'threshold', thresholdType: 'absolute', threshold: 5 };
      const tester = await open('edit', { item, itemManifest: opcuaManifest, unfold: false });

      await expect.element(tester.advancedToggle).toMatchTextContent(/^Reading and caching.*· Threshold$/);
    });

    test('should unfold the folded settings to show their errors', async () => {
      const tester = await open('edit', { unfold: false });
      tester.fixture.componentInstance.form.controls.maxReadInterval.setValue(-1);

      await tester.saveButton.click();

      expect(activeModal.close).not.toHaveBeenCalled();
      await expect.element(tester.advancedToggle).toHaveAttribute('aria-expanded', 'true');
      await expect.element(tester.maxReadInterval).toBeVisible();
    });

    test('should count what changed since the edited item was saved', async () => {
      const tester = await open('edit');
      await expect.element(tester.changeCount).not.toBeInTheDocument();

      await tester.name.fill('renamed');
      await tester.maxReadInterval.fill('60');

      await expect.element(tester.changeCount).toHaveTextContent('2 change(s) since the item was saved');
    });

    test('should not compare a new item with anything', async () => {
      const tester = await open('copy', { itemList: [] });

      await tester.name.fill('renamed');

      await expect.element(tester.changeCount).not.toBeInTheDocument();
    });
  });

  test('should save a subscription item without schedule selection', async () => {
    const tester = await open('create', { itemManifest: subscriptionManifest });

    await tester.name.fill('new item');
    await expect.element(tester.scanMode).not.toBeInTheDocument();
    await tester.save();

    expect(savedCommand()).toEqual(expect.objectContaining({ scanModeId: 'subscription', scanModeName: '' }));
  });

  test('should prefill a copy of the item, without its id', async () => {
    const tester = await open('copy', { itemList: [savedItem1] });

    await expect.element(tester.title).toHaveTextContent('Add a new item to the south connector');
    await expect.element(tester.name).toHaveValue(`${savedItem1.name}-copy`);
    await tester.saveButton.click();

    expect(savedCommand()).toEqual(expect.objectContaining({ id: '', name: `${savedItem1.name}-copy`, scanModeId: scanModes[0].id }));
    expect(testData.south.list[0].items[0].name).toBe('item1');
  });

  describe('groups', () => {
    test('should apply the selected group, whose settings apply to the item', async () => {
      const tester = await open('create');
      await tester.name.fill('new item');

      await tester.selectGroup('GroupA');

      await expect.element(tester.groupToggle).toHaveTextContent('GroupA');
      await expect.element(tester.scanMode).not.toBeInTheDocument();
      await expect.element(tester.groupScanMode).toHaveTextContent(`Schedule ${scanModes[0].name} (from the group)`);
      await expect
        .element(tester.groupSettingsInfo)
        .toHaveTextContent('The settings of the group GroupA apply to its items: change them in the group.');
      await expect.element(tester.maxReadInterval).toBeDisabled();
      await expect.element(tester.maxReadInterval).toHaveValue(60);
      await expect.element(tester.readDelay).toHaveValue(10);
      await expect.element(tester.startTimeOffset).toHaveValue(500);
      await expect.element(tester.endTimeOffset).toHaveValue(600);
      await expect.element(tester.recoveryStrategy).toHaveDisplayValue('From newest to oldest');
      await expect.element(tester.emptyIntervalStrategy).toBeDisabled();
      await expect.element(tester.emptyIntervalStrategy).toHaveDisplayValue('Skip this period next time');

      await tester.save();
      // the historian fields are the group's
      expect(savedCommand()).toEqual(
        expect.objectContaining({
          groupId: 'group1',
          groupName: 'GroupA',
          scanModeId: scanModes[0].id,
          maxReadInterval: null,
          readDelay: null,
          startTimeOffset: null,
          endTimeOffset: null,
          recoveryStrategy: null,
          emptyIntervalStrategy: null,
          cachingStrategy: null
        })
      );
    });

    test('should fall back to the default historian values of a legacy group with null fields', async () => {
      groupA.historySettings = {
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        readDelay: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      };
      const tester = await open('create');

      await tester.selectGroup('GroupA');

      await expect.element(tester.maxReadInterval).toHaveValue(3600);
      await expect.element(tester.readDelay).toHaveValue(200);
      await expect.element(tester.startTimeOffset).toHaveValue(0);
      await expect.element(tester.endTimeOffset).toHaveValue(0);
      await expect.element(tester.recoveryStrategy).toHaveDisplayValue('From oldest to newest');
      await expect.element(tester.emptyIntervalStrategy).toHaveDisplayValue('Query the same period again next time');
    });

    test('should apply the settings and schedule of the group an item switches to', async () => {
      const tester = await open('create');
      await tester.name.fill('new item');
      await tester.selectGroup('GroupA');

      await tester.selectGroup('GroupB');

      await expect.element(tester.maxReadInterval).toBeDisabled();
      await expect.element(tester.maxReadInterval).toHaveValue(3600);
      await tester.save();
      expect(savedCommand()).toEqual(expect.objectContaining({ groupId: 'group2', scanModeId: scanModes[1].id, maxReadInterval: null }));
    });

    test('should give the item the settings of its group as its own when the group is deselected', async () => {
      const tester = await open('create');
      await tester.name.fill('new item');
      await tester.selectGroup('GroupA');

      await tester.selectGroup('None');

      await expect.element(tester.groupToggle).toHaveTextContent('None');
      await expect.element(tester.groupSettingsInfo).not.toBeInTheDocument();
      await expect.element(tester.scanMode).toBeInTheDocument();
      await expect.element(tester.maxReadInterval).toBeEnabled();
      await tester.save();
      expect(savedCommand()).toEqual(
        expect.objectContaining({ groupId: null, maxReadInterval: 60, readDelay: 10, recoveryStrategy: 'newest' })
      );
    });

    test('should apply the group of an edited item', async () => {
      const item: SouthConnectorItemDTO = { ...savedItem1, group: groupA };
      const tester = await open('edit', { item });

      await expect.element(tester.groupToggle).toHaveTextContent('GroupA');
      await expect.element(tester.groupSettingsInfo).toBeInTheDocument();
      await expect.element(tester.maxReadInterval).toBeDisabled();
      await expect.element(tester.maxReadInterval).toHaveValue(60);
    });

    test('should create a group through the groups of the page and select it', async () => {
      const tester = await open('create', { directSave: false });
      const command = buildSouthItemGroupCommand(null, 'GroupC', scanModes[1].id);
      const groupModal = createMock(EditSouthItemGroupModalComponent);
      TestBed.inject(MockModalService).mockClosedModal(groupModal, { mode: 'create', group: command });
      const listedGroups = groups.list();

      await tester.groupToggle.click();
      await tester.createGroupButton.click();

      expect(groupModal.directSave).toBe(false);
      expect(groupModal.prepareForCreation).toHaveBeenCalledWith(
        scanModes.filter(scanMode => scanMode.id !== 'subscription'),
        listedGroups,
        manifest
      );
      expect(groups.save).toHaveBeenCalledWith({ mode: 'create', group: command });
      await expect.element(tester.groupToggle).toHaveTextContent('GroupC');
      await expect.element(tester.groupSettingsInfo).toBeInTheDocument();
      await expect.element(tester.okButton).toBeInTheDocument();
    });

    test('should only select the groups, edited and deleted from the groups beside the items', async () => {
      const tester = await open('create');

      await tester.groupToggle.click();

      await expect.element(tester.groupOption('GroupA')).toBeInTheDocument();
      await expect.element(tester.root.getByRole('button', { name: 'Edit group' })).not.toBeInTheDocument();
      await expect.element(tester.root.getByRole('button', { name: 'Delete', exact: true })).not.toBeInTheDocument();
    });
  });

  describe('caching strategy', () => {
    test('should not be offered to a connector outside the IoT family', async () => {
      const tester = await open('create');

      await expect.element(tester.name).toBeInTheDocument();
      await expect.element(tester.cachingStrategy).not.toBeInTheDocument();
    });

    test('should require a threshold for the threshold strategy', async () => {
      const tester = await open('create', { itemManifest: opcuaManifest });
      await tester.name.fill('new item');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[0].name);

      await tester.cachingStrategy.selectOptions('Threshold');
      await tester.thresholdType.selectOptions('Absolute');
      await tester.save();
      expect(activeModal.close).not.toHaveBeenCalled();

      await tester.threshold.fill('5');
      await tester.maxCachingInterval.fill('1000');
      await tester.save();
      expect(savedCommand()).toEqual(
        expect.objectContaining({ cachingStrategy: 'threshold', thresholdType: 'absolute', threshold: 5, maxCachingInterval: 1000 })
      );
    });

    test('should require a range high above the range low for a percentage threshold', async () => {
      const tester = await open('create', { itemManifest: opcuaManifest });
      await tester.name.fill('new item');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[0].name);
      await tester.cachingStrategy.selectOptions('Threshold');
      await tester.thresholdType.selectOptions('Percentage');
      await tester.threshold.fill('5');

      await tester.rangeLow.fill('10');
      await tester.rangeHigh.fill('20');
      // the range high is checked again when the range low changes
      await tester.rangeLow.fill('20');
      await tester.save();
      expect(activeModal.close).not.toHaveBeenCalled();
      await tester.rangeLow.fill('10');
      await tester.rangeHigh.fill('10');
      await tester.save();
      expect(activeModal.close).not.toHaveBeenCalled();

      await tester.rangeHigh.fill('20');
      await tester.save();
      expect(savedCommand()).toEqual(expect.objectContaining({ thresholdType: 'percentage', rangeLow: 10, rangeHigh: 20 }));
    });

    describe('in a group', () => {
      beforeEach(() => {
        groupA.historySettings = {
          ...groupA.historySettings,
          cachingStrategy: 'threshold',
          thresholdType: 'percentage',
          threshold: 5,
          rangeLow: 0,
          rangeHigh: 100,
          maxCachingInterval: 1000
        };
      });

      test('should use the caching settings of the group, the item overriding the threshold and range it sets', async () => {
        const tester = await open('create', { itemManifest: opcuaManifest });
        await tester.name.fill('new item');
        await tester.selectGroup('GroupA');

        await expect.element(tester.cachingStrategy).toBeDisabled();
        await expect.element(tester.cachingStrategy).toHaveDisplayValue('Threshold');
        await expect.element(tester.thresholdType).toBeDisabled();
        await expect.element(tester.thresholdType).toHaveDisplayValue('Percentage');
        await expect.element(tester.maxCachingInterval).toBeDisabled();
        await expect.element(tester.maxCachingInterval).toHaveValue(1000);
        // the group's values show until overridden
        await expect.element(tester.threshold).toBeEnabled();
        await expect.element(tester.threshold).toHaveValue(null);
        await expect.element(tester.threshold).toHaveAttribute('placeholder', '5');
        await expect.element(tester.rangeHigh).toHaveAttribute('placeholder', '100');

        await tester.threshold.fill('2');
        await tester.save();
        expect(savedCommand()).toEqual(
          expect.objectContaining({
            groupId: 'group1',
            cachingStrategy: null,
            thresholdType: null,
            maxCachingInterval: null,
            threshold: 2,
            rangeLow: null,
            rangeHigh: null
          })
        );
      });

      test('should give the item leaving its group the caching settings of the group, but the threshold and range it overrode', async () => {
        const tester = await open('create', { itemManifest: opcuaManifest });
        await tester.name.fill('new item');
        await tester.selectGroup('GroupA');
        await tester.rangeHigh.fill('50');

        await tester.selectGroup('None');

        await expect.element(tester.cachingStrategy).toBeEnabled();
        await tester.save();
        expect(savedCommand()).toEqual(
          expect.objectContaining({
            groupId: null,
            cachingStrategy: 'threshold',
            thresholdType: 'percentage',
            threshold: 5,
            rangeLow: 0,
            rangeHigh: 50,
            maxCachingInterval: 1000
          })
        );
      });

      test('should require the range the item is cached with to be ordered, the group giving the ends it does not override', async () => {
        const tester = await open('create', { itemManifest: opcuaManifest });
        await tester.name.fill('new item');
        await tester.selectGroup('GroupA');

        // the range high of the item is below the range low of the group
        await tester.rangeHigh.fill('0');
        await tester.save();
        expect(activeModal.close).not.toHaveBeenCalled();

        // the range low of the item is above the range high it now has
        await tester.rangeHigh.fill('');
        await tester.rangeLow.fill('100');
        await tester.save();
        expect(activeModal.close).not.toHaveBeenCalled();

        await tester.rangeLow.fill('20');
        await tester.save();
        expect(savedCommand()).toEqual(expect.objectContaining({ groupId: 'group1', rangeLow: 20, rangeHigh: null }));
      });

      test('should not keep the threshold and range of an item joining a group', async () => {
        const tester = await open('create', { itemManifest: opcuaManifest });
        await tester.name.fill('new item');
        await chooseSelectOrCreateEntry(tester.scanMode, scanModes[0].name);
        await tester.cachingStrategy.selectOptions('Threshold');
        await tester.threshold.fill('3');

        await tester.selectGroup('GroupA');

        await expect.element(tester.threshold).toHaveValue(null);
        await tester.save();
        expect(savedCommand()).toEqual(expect.objectContaining({ groupId: 'group1', threshold: null }));
      });
    });

    test('should hide the threshold fields for the other strategies', async () => {
      const tester = await open('create', { itemManifest: opcuaManifest });

      await tester.cachingStrategy.selectOptions('On change');

      await expect.element(tester.maxCachingInterval).toBeInTheDocument();
      await expect.element(tester.thresholdType).not.toBeInTheDocument();
      await tester.cachingStrategy.selectOptions('All values');
      await expect.element(tester.maxCachingInterval).not.toBeInTheDocument();
    });

    test('should not offer nor accept the threshold strategy for MQTT', async () => {
      const item: SouthConnectorItemDTO = { ...savedItem1, cachingStrategy: 'threshold', threshold: 5, thresholdType: 'absolute' };
      const tester = await open('edit', { item, itemManifest: mqttManifest });

      await expect.element(tester.cachingStrategy.getByRole('option', { name: 'Threshold' })).not.toBeInTheDocument();
      await tester.saveButton.click();
      expect(activeModal.close).not.toHaveBeenCalled();

      await tester.cachingStrategy.selectOptions('On change');
      await tester.saveButton.click();
      expect(savedCommand()).toEqual(expect.objectContaining({ cachingStrategy: 'onChange' }));
    });
  });

  describe('name uniqueness', () => {
    const unsavedItem1: SouthConnectorItemCommandDTO = { ...testData.south.itemCommand, id: '', name: 'unsaved1' };
    const unsavedItem2: SouthConnectorItemCommandDTO = { ...testData.south.itemCommand, id: '', name: 'unsaved2' };
    const itemList: Array<SouthConnectorItemDTO | SouthConnectorItemCommandDTO> = [savedItem1, savedItem2, unsavedItem1, unsavedItem2];

    async function typeName(tester: EditSouthItemModalComponentTester, name: string) {
      await tester.name.fill(name);
      await userEvent.tab();
    }

    test('create mode should reject the name of any existing item', async () => {
      const tester = await open('create', { itemList });

      await typeName(tester, 'brand new');
      await expect.element(tester.mustBeUnique).not.toBeInTheDocument();

      await typeName(tester, savedItem2.name);
      await expect.element(tester.mustBeUnique).toBeInTheDocument();

      await typeName(tester, unsavedItem1.name);
      await expect.element(tester.mustBeUnique).toBeInTheDocument();
    });

    test('copy mode should reject the name of the copied item', async () => {
      const tester = await open('copy', { itemList });

      await typeName(tester, `${savedItem1.name}-copy`);
      await expect.element(tester.mustBeUnique).not.toBeInTheDocument();

      await typeName(tester, savedItem1.name);
      await expect.element(tester.mustBeUnique).toBeInTheDocument();
    });

    test('edit mode should identify a saved item by its id rather than its table index', async () => {
      // the table index points to another item: only the id must be used to exclude the edited item
      const tester = await open('edit', { item: savedItem2, itemList, tableIndex: 0 });

      await typeName(tester, savedItem2.name);
      await expect.element(tester.mustBeUnique).not.toBeInTheDocument();

      await typeName(tester, savedItem1.name);
      await expect.element(tester.mustBeUnique).toBeInTheDocument();
    });

    test('edit mode should reject the name of an unsaved item when editing a saved item', async () => {
      const tester = await open('edit', { item: savedItem1, itemList, tableIndex: 0 });

      await typeName(tester, unsavedItem1.name);
      await expect.element(tester.mustBeUnique).toBeInTheDocument();
    });

    test('edit mode should identify an unsaved item by its table index', async () => {
      const tester = await open('edit', { item: unsavedItem2, itemList, tableIndex: 3 });

      await typeName(tester, unsavedItem2.name);
      await expect.element(tester.mustBeUnique).not.toBeInTheDocument();

      await typeName(tester, unsavedItem1.name);
      await expect.element(tester.mustBeUnique).toBeInTheDocument();

      await typeName(tester, savedItem1.name);
      await expect.element(tester.mustBeUnique).toBeInTheDocument();
    });
  });

  describe('new item from the tables of a database', () => {
    const databaseManifest: SouthConnectorManifest = { ...manifest, id: 'mysql', explore: true, discovery: { kind: 'query' } };

    test('should start from the item the tables checked give, which is completed', async () => {
      const prefill: SouthConnectorItemCommandDTO = {
        ...testData.south.itemCommand,
        id: '',
        name: 'measures_tags',
        scanModeId: null,
        scanModeName: null
      };
      const tester = await open('create', { prefill });

      await expect.element(tester.name).toHaveValue('measures_tags');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[1].name);
      await tester.saveButton.click();

      expect(savedCommand()).toEqual(expect.objectContaining({ name: 'measures_tags', scanModeId: scanModes[1].id }));
    });

    test('should not take the name of another item', async () => {
      const prefill: SouthConnectorItemCommandDTO = { ...testData.south.itemCommand, id: '', name: savedItem2.name };
      const tester = await open('create', { prefill, itemList: [savedItem1, savedItem2] });

      await tester.save();

      expect(activeModal.close).not.toHaveBeenCalled();
      await expect.element(tester.mustBeUnique).toBeVisible();
    });

    test('should show the tables of a database above the query, and end the session once hidden', async () => {
      const southConnectorService = TestBed.inject(SouthConnectorService) as MockObject<SouthConnectorService>;
      southConnectorService.startExplore.mockReturnValue(
        of({ sessionId: 'session1', entries: [{ id: 'measures', name: 'measures', metadata: { type: 'table' }, hasChildren: true }] })
      );
      southConnectorService.closeExplore.mockReturnValue(of(undefined));
      const tester = await open('create', { itemManifest: databaseManifest });
      const browse = tester.root.getByCss('#browse-tables');
      await expect.element(browse).toHaveAttribute('aria-expanded', 'false');

      await browse.click();

      await expect.element(tester.root.getByCss('#item-explore-tree .explore-name')).toHaveTextContent('measures');
      await expect.element(browse).toHaveAttribute('aria-expanded', 'true');
      await expect.element(browse).toHaveTextContent('Hide tables');
      expect(southConnectorService.startExplore).toHaveBeenCalledWith(southId, southConnectorCommand.settings, databaseManifest.id);

      await browse.click();

      await expect.element(tester.root.getByCss('#item-explore-tree')).not.toBeInTheDocument();
      expect(southConnectorService.closeExplore).toHaveBeenCalledWith(southId, 'session1');
    });

    test('should show why the tables of a database cannot be listed above the query', async () => {
      const southConnectorService = TestBed.inject(SouthConnectorService) as MockObject<SouthConnectorService>;
      southConnectorService.startExplore.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 400, error: { message: 'Cannot open database' } }))
      );
      const tester = await open('create', { itemManifest: databaseManifest });

      await tester.root.getByCss('#browse-tables').click();

      await expect
        .element(tester.root.getByCss('#item-explore-tree #explore-error'))
        .toHaveTextContent('Error while exploring the data sourceCannot open database');
    });

    test('should browse a connector being created without a session to scope', async () => {
      const southConnectorService = TestBed.inject(SouthConnectorService) as MockObject<SouthConnectorService>;
      southConnectorService.startExplore.mockReturnValue(of({ sessionId: 'session1', entries: [] }));
      southConnectorService.closeExplore.mockReturnValue(of(undefined));
      const tester = new EditSouthItemModalComponentTester();
      tester.fixture.componentInstance.prepareForCreation(
        [],
        scanModes,
        [],
        groups,
        databaseManifest,
        'create',
        southConnectorCommand,
        null
      );

      await tester.root.getByCss('#browse-tables').click();

      await expect.element(tester.root.getByCss('#item-explore-tree #explore-empty')).toBeVisible();
      expect(southConnectorService.startExplore).toHaveBeenCalledWith('create', southConnectorCommand.settings, databaseManifest.id);
    });

    test('should not offer to browse the tables of a connector that is not a database, or cannot be explored', async () => {
      const iot = await open('create', { itemManifest: { ...manifest, explore: true, discovery: { kind: 'tree' } } });
      await expect.element(iot.root.getByCss('#browse-tables')).not.toBeInTheDocument();

      const notExplorable = await open('create', { itemManifest: { ...databaseManifest, explore: false } });
      await expect.element(notExplorable.root.getByCss('#browse-tables')).not.toBeInTheDocument();
    });
  });

  describe('save and add another', () => {
    test('should be offered for a new item', async () => {
      const tester = await open('create');

      await expect.element(tester.saveAndAddAnotherButton).toBeInTheDocument();
    });

    test.each(['edit' as const, 'copy' as const])('should not be offered in %s mode', async mode => {
      const tester = await open(mode);

      await expect.element(tester.saveButton).toBeInTheDocument();
      await expect.element(tester.saveAndAddAnotherButton).not.toBeInTheDocument();
    });

    test('should save the new item and ask for another one', async () => {
      const tester = await open('create');
      await tester.name.fill('new item');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[1].name);

      await tester.saveAndAddAnotherButton.click();

      expect(savedCommand()).toEqual(expect.objectContaining({ id: '', name: 'new item', scanModeId: scanModes[1].id }));
      expect(tester.fixture.componentInstance.addAnother).toBe(true);
    });

    test('should not ask for another item when saved with the main action', async () => {
      const tester = await open('create');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[1].name);
      // an invalid attempt first, without a name: the main action must not reuse it
      await tester.saveAndAddAnotherButton.click();
      expect(activeModal.close).not.toHaveBeenCalled();

      await tester.name.fill('new item');
      await tester.save();

      expect(savedCommand()).toEqual(expect.objectContaining({ name: 'new item' }));
      expect(tester.fixture.componentInstance.addAnother).toBe(false);
    });

    test('should be worded like the main action when the item is added in memory', async () => {
      const tester = await open('create', { directSave: false });
      await tester.name.fill('new item');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[1].name);
      await expect.element(tester.okButton).toBeInTheDocument();

      await tester.okAndAddAnotherButton.click();

      expect(tester.fixture.componentInstance.addAnother).toBe(true);
    });

    test('should start the next item with the schedule and history settings of the previous one', async () => {
      const previousItem: SouthConnectorItemCommandDTO = {
        ...testData.south.itemCommand,
        name: 'previous item',
        enabled: false,
        scanModeId: scanModes[1].id,
        maxReadInterval: 120,
        readDelay: 50,
        startTimeOffset: 10,
        endTimeOffset: 20,
        recoveryStrategy: 'newest',
        emptyIntervalStrategy: 'advance',
        cachingStrategy: 'onChange',
        maxCachingInterval: 1000
      };
      const tester = await open('create', { itemManifest: opcuaManifest, previousItem, itemList: [previousItem] });

      // a fresh item
      await expect.element(tester.name).toHaveValue('');
      await expect.element(tester.scanMode).toHaveTextContent(scanModes[1].name);
      await expect.element(tester.enabled).not.toBeChecked();
      await expect.element(tester.maxReadInterval).toHaveValue(120);
      await expect.element(tester.readDelay).toHaveValue(50);
      await expect.element(tester.startTimeOffset).toHaveValue(10);
      await expect.element(tester.endTimeOffset).toHaveValue(20);
      await expect.element(tester.recoveryStrategy).toHaveDisplayValue('From newest to oldest');
      await expect.element(tester.emptyIntervalStrategy).toHaveDisplayValue('Skip this period next time');
      await expect.element(tester.cachingStrategy).toHaveDisplayValue('On change');
      await expect.element(tester.maxCachingInterval).toHaveValue(1000);
      // nothing typed yet: no confirmation before dismissing
      expect(tester.fixture.componentInstance.canDismiss()).toBe(true);

      // the name of the item just added is taken
      await tester.name.fill(previousItem.name);
      await userEvent.tab();
      await expect.element(tester.mustBeUnique).toBeInTheDocument();

      await tester.name.fill('next item');
      await tester.save();
      // its connector settings, which tell it apart from the previous one, start from their defaults
      expect(savedCommand()).toEqual(
        expect.objectContaining({
          id: '',
          name: 'next item',
          enabled: false,
          scanModeId: scanModes[1].id,
          maxReadInterval: 120,
          cachingStrategy: 'onChange',
          maxCachingInterval: 1000,
          settings: expect.objectContaining({ objectValue: 1 })
        })
      );
    });

    test('should start the next item in the group of the previous one', async () => {
      const previousItem: SouthConnectorItemCommandDTO = {
        ...testData.south.itemCommand,
        groupId: groupA.id,
        groupName: groupA.standardSettings.name,
        scanModeId: scanModes[0].id,
        maxReadInterval: null,
        readDelay: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null
      };
      const tester = await open('create', { previousItem });

      await expect.element(tester.groupToggle).toHaveTextContent('GroupA');
      await expect.element(tester.groupScanMode).toHaveTextContent(`Schedule ${scanModes[0].name} (from the group)`);
      await expect.element(tester.groupSettingsInfo).toBeInTheDocument();
      await expect.element(tester.maxReadInterval).toBeDisabled();
      await expect.element(tester.maxReadInterval).toHaveValue(60);

      await tester.name.fill('next item');
      await tester.save();
      expect(savedCommand()).toEqual(expect.objectContaining({ groupId: 'group1', scanModeId: scanModes[0].id, maxReadInterval: null }));
    });
  });

  describe('north transformers', () => {
    test('should save the transformers attached in the Sent to section with the item', async () => {
      const tester = await open('create');
      await tester.name.fill('new item');
      await chooseSelectOrCreateEntry(tester.scanMode, scanModes[0].name);

      await tester.attachTransformer('North 2');

      await expect
        .element(tester.northRow('North 2'))
        .toMatchTextContent(/Through my transformer 2, attached to this item\s*Added with this item/);
      await tester.saveButton.click();
      expect(savedCommand()).toEqual(expect.objectContaining({ name: 'new item', northTransformers: [northTransformer] }));
    });

    test('should highlight the north whose transformer the item is tested through', async () => {
      const tester = await open('edit');
      await tester.attachTransformer('North 2');

      await tester.root
        .getByLabelText('Transformer', { exact: true })
        .selectOptions(tester.root.getByRole('option', { name: 'North 2 · my transformer 2' }));

      await expect.element(tester.northRow('North 2')).toHaveClass('oi-sent-to-tested');
    });

    test('should count the transformers attached as changes of an edited item', async () => {
      const tester = await open('edit');

      await tester.attachTransformer('North 2');

      await expect.element(tester.changeCount).toHaveTextContent('1 change(s) since the item was saved');
    });

    test('should ask for confirmation before dismissing once a transformer is attached', async () => {
      const tester = await open('edit');
      const confirmation = of(true);
      unsavedChangesService.confirmUnsavedChanges.mockReturnValue(confirmation);

      await tester.attachTransformer('North 2');

      expect(tester.fixture.componentInstance.canDismiss()).toBe(confirmation);
    });

    test('should keep the transformers attached before to an item edited in memory, but not to its copy', async () => {
      const inMemoryItem: SouthConnectorItemCommandDTO = { ...testData.south.itemCommand, northTransformers: [northTransformer] };

      const tester = await open('edit', { item: inMemoryItem, directSave: false });
      await tester.okButton.click();
      expect(savedCommand().northTransformers).toEqual([northTransformer]);

      const copyTester = await open('copy', { item: inMemoryItem, directSave: false });
      await copyTester.okButton.click();
      expect(savedCommand().northTransformers).toEqual([]);
    });

    test('should drop the transformers attached to the group once the item leaves it', async () => {
      const tester = await open('create');
      await tester.name.fill('new item');
      await tester.selectGroup('GroupA');
      await tester.attachTransformer('North 2', 'group');

      await tester.selectGroup('None');
      await tester.save();

      expect(savedCommand().northTransformers).toEqual([]);
    });
  });

  test('should dismiss on cancel', async () => {
    const tester = await open('create');

    await tester.cancelButton.click();

    expect(activeModal.dismiss).toHaveBeenCalled();
  });

  test('should only ask for confirmation before dismissing when there are unsaved changes', async () => {
    const tester = await open('edit');
    await expect.element(tester.name).toHaveValue(savedItem1.name);
    expect(tester.fixture.componentInstance.canDismiss()).toBe(true);

    const confirmation = of(true);
    unsavedChangesService.confirmUnsavedChanges.mockReturnValue(confirmation);
    await tester.name.fill('changed');

    expect(tester.fixture.componentInstance.canDismiss()).toBe(confirmation);
  });
});

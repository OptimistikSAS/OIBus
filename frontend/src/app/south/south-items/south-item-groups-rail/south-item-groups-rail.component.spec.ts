import { ChangeDetectionStrategy, Component, signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { buildSouthItemGroup, buildSouthItemGroupCommand } from '../../../../test/builders';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { DownloadService } from '../../../services/download.service';
import { ScanModeService } from '../../../services/scan-mode.service';
import { MockModalService, provideModalTesting } from '../../../shared/mock-modal.service.testing';
import { NotificationService } from '../../../shared/notification.service';
import { EditSouthItemGroupModalComponent } from '../edit-south-item-group-modal/edit-south-item-group-modal.component';
import { countItemsByGroup } from '../south-item-groups';
import { FakeSouthItemGroups, fakeSouthItemGroups } from '../south-item-groups.testing';
import { SouthItemGroupSelection, SouthItemGroupsRailComponent } from './south-item-groups-rail.component';

const manifest = testData.south.manifest;
const scanModes = testData.scanMode.list;

@Component({
  template: `<oi-south-item-groups-rail
    [groups]="groups"
    [scanModes]="scanModes"
    [manifest]="manifest"
    [directSave]="directSave()"
    [groupItemCounts]="counts()"
    [itemCount]="6"
    [(selected)]="selected"
  />`,
  imports: [SouthItemGroupsRailComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class HostComponent {
  groups!: FakeSouthItemGroups;
  readonly scanModes = scanModes;
  readonly manifest = manifest;
  readonly directSave = signal(true);
  readonly counts = signal(countItemsByGroup(['group1', 'group1', 'group1', 'group1', 'group1', null]));
  readonly selected = signal<SouthItemGroupSelection>(null);
}

class RailTester {
  readonly fixture: ReturnType<typeof TestBed.createComponent<HostComponent>>;
  readonly host: HostComponent;
  readonly root: ReturnType<typeof page.elementLocator>;

  constructor(groups: FakeSouthItemGroups) {
    this.fixture = TestBed.createComponent(HostComponent);
    this.host = this.fixture.componentInstance;
    this.host.groups = groups;
    this.root = page.elementLocator(this.fixture.nativeElement);
  }

  get entries() {
    return this.root.getByRole('listitem');
  }

  entry(name: string | RegExp) {
    return this.root.getByRole('button', { name });
  }

  get menu() {
    return this.root.getByRole('button', { name: 'More actions on the groups' });
  }

  get importInput() {
    return this.root.getByLabelText('Import');
  }
}

describe('SouthItemGroupsRailComponent', () => {
  let createdScanModes: WritableSignal<Array<ScanModeDTO>>;
  let downloadService: MockObject<DownloadService>;
  let notificationService: MockObject<NotificationService>;
  let groups: FakeSouthItemGroups;
  let tester: RailTester;

  beforeEach(() => {
    createdScanModes = signal([]);
    downloadService = createMock(DownloadService);
    notificationService = createMock(NotificationService);
    groups = fakeSouthItemGroups([
      buildSouthItemGroup('group1', 'Alpha', scanModes[1]),
      buildSouthItemGroup('group2', 'Beta', scanModes[0])
    ]);

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: DownloadService, useValue: downloadService },
        { provide: NotificationService, useValue: notificationService },
        { provide: ScanModeService, useValue: createMock(ScanModeService, { created: createdScanModes }) }
      ]
    });

    tester = new RailTester(groups);
  });

  test('should list all the items, the items without group and the groups, with their item count and schedule', async () => {
    await expect.element(tester.entries).toHaveLength(4);
    await expect.element(tester.entries.nth(0)).toMatchTextContent(/All items\s*6/);
    await expect.element(tester.entries.nth(1)).toMatchTextContent(/No group\s*1\s*Own schedule/);
    await expect.element(tester.entries.nth(2)).toMatchTextContent(new RegExp(`Alpha\\s*5\\s*${scanModes[1].name}`));
    await expect.element(tester.entries.nth(3)).toMatchTextContent(new RegExp(`Beta\\s*0\\s*${scanModes[0].name}`));
    await expect.element(tester.entry(/^All items/)).toHaveAttribute('aria-current', 'true');
  });

  test('should select the group whose items are shown', async () => {
    await tester.entry(/^Alpha/).click();
    expect(tester.host.selected()).toBe('group1');
    await expect.element(tester.entry(/^Alpha/)).toHaveAttribute('aria-current', 'true');
    await expect.element(tester.entry(/^All items/)).toHaveAttribute('aria-current', 'false');

    await tester.entry(/^No group/).click();
    expect(tester.host.selected()).toBe('none');

    await tester.entry(/^All items/).click();
    expect(tester.host.selected()).toBeNull();
  });

  test('should show all the items once the selected group is deleted', async () => {
    tester.host.selected.set('group2');
    await expect.element(tester.entry(/^Beta/)).toHaveAttribute('aria-current', 'true');

    groups.list.update(list => list.filter(group => group.id !== 'group2'));

    await expect.element(tester.entries).toHaveLength(3);
    expect(tester.host.selected()).toBeNull();
  });

  test('should create a group, and select it', async () => {
    tester.host.directSave.set(false);
    const command = buildSouthItemGroupCommand(null, 'Gamma');
    const groupModal = createMock(EditSouthItemGroupModalComponent);
    TestBed.inject(MockModalService).mockClosedModal(groupModal, { mode: 'create', group: command });
    const listedGroups = groups.list();

    await tester.root.getByRole('button', { name: 'New group' }).click();

    expect(groupModal.directSave).toBe(false);
    expect(groupModal.prepareForCreation).toHaveBeenCalledWith(scanModes, listedGroups, manifest);
    expect(groups.save).toHaveBeenCalledWith({ mode: 'create', group: command });
    await expect.element(tester.entries).toHaveLength(5);
    expect(tester.host.selected()).toBe('created-1');
  });

  test('should edit a group, with its item count', async () => {
    const command = buildSouthItemGroupCommand('group1', 'Alpha renamed');
    const groupModal = createMock(EditSouthItemGroupModalComponent);
    TestBed.inject(MockModalService).mockClosedModal(groupModal, { mode: 'edit', group: command });
    const [editedGroup] = groups.list();

    await tester.root.getByRole('button', { name: 'Edit the group Alpha' }).click();

    expect(groupModal.directSave).toBe(true);
    expect(groupModal.prepareForEdition).toHaveBeenCalledWith(scanModes, [editedGroup, groups.list()[1]], manifest, editedGroup, 5);
    expect(groups.save).toHaveBeenCalledWith({ mode: 'edit', group: command });
    await expect.element(tester.entries.nth(2)).toMatchTextContent('Alpha renamed');
  });

  test('should delete a group from its modal', async () => {
    const groupModal = createMock(EditSouthItemGroupModalComponent);
    // the modal deletes the group, then closes without command
    TestBed.inject(MockModalService).mockClosedModal(groupModal, null);
    const [deletedGroup] = groups.list();

    await tester.root.getByRole('button', { name: 'Edit the group Alpha' }).click();
    groupModal.deleteGroup!().subscribe();

    expect(groups.delete).toHaveBeenCalledWith(deletedGroup);
    expect(groups.save).not.toHaveBeenCalled();
    await expect.element(tester.entries).toHaveLength(3);
  });

  test('should export the groups as a CSV file', async () => {
    await tester.menu.click();
    await page.getByRole('button', { name: 'Export' }).click();

    expect(downloadService.downloadFile).toHaveBeenCalledWith({ blob: expect.any(Blob), name: expect.stringMatching(/^groups_.*\.csv$/) });
    const content = await downloadService.downloadFile.mock.lastCall![0].blob.text();
    expect(content.split('\r\n')).toEqual([
      // a folder scanner reads history but caches no values
      'name,scanMode,startTimeOffset,endTimeOffset,maxReadInterval,readDelay,recoveryStrategy,emptyIntervalStrategy',
      `Alpha,${scanModes[1].name},0,0,3600,200,oldest,keep`,
      `Beta,${scanModes[0].name},0,0,3600,200,oldest,keep`
    ]);
  });

  test('should not export when there is no group', async () => {
    groups.list.set([]);

    await tester.menu.click();

    await expect.element(page.getByRole('button', { name: 'Export' })).toBeDisabled();
  });

  test('should import the valid groups of a CSV file and notify the created count', async () => {
    const csvContent = [
      'name,scanMode,startTimeOffset,endTimeOffset,maxReadInterval,readDelay,recoveryStrategy,emptyIntervalStrategy',
      `Gamma,${scanModes[0].name},-1000,0,3600,200,newest,advance`
    ].join('\n');

    await tester.importInput.upload(new File([csvContent], 'groups.csv', { type: 'text/csv' }));

    await expect.element(tester.entries).toHaveLength(5);
    expect(groups.save).toHaveBeenCalledWith({
      mode: 'create',
      group: {
        id: null,
        standardSettings: { name: 'Gamma', scanModeId: scanModes[0].id },
        historySettings: {
          startTimeOffset: -1000,
          endTimeOffset: 0,
          maxReadInterval: 3600,
          readDelay: 200,
          recoveryStrategy: 'newest',
          emptyIntervalStrategy: 'advance',
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null
        }
      }
    });
    expect(notificationService.success).toHaveBeenCalledWith('south.groups.import.success', { count: '1' });
  });

  test('should report the invalid rows of a CSV file without importing them', async () => {
    const csvContent = [
      'name,scanMode,startTimeOffset,endTimeOffset,maxReadInterval,readDelay',
      `,${scanModes[0].name},0,0,3600,200`,
      `alpha,${scanModes[0].name},0,0,3600,200`,
      'Delta,unknown-scan-mode,0,0,3600,200',
      `Gamma,${scanModes[0].name},,,,`,
      `gamma,${scanModes[0].name},,,,`
    ].join('\n');

    await tester.importInput.upload(new File([csvContent], 'groups.csv', { type: 'text/csv' }));

    const errors = tester.root.getByRole('alert');
    await expect.element(errors).toMatchTextContent('4 row(s) could not be imported');
    await expect.element(errors).toMatchTextContent('Row 1: Group name is required');
    await expect.element(errors).toMatchTextContent('Row 2: A group named "alpha" already exists');
    await expect.element(errors).toMatchTextContent('Row 3: Scan mode "unknown-scan-mode" was not found');
    await expect.element(errors).toMatchTextContent('Row 5: A group named "gamma" already exists');
    // the valid row is imported, with the default settings
    expect(groups.save).toHaveBeenCalledExactlyOnceWith({
      mode: 'create',
      group: buildSouthItemGroupCommand(null, 'Gamma', scanModes[0].id, {
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: 3600,
          readDelay: 200,
          recoveryStrategy: 'oldest',
          emptyIntervalStrategy: 'keep',
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null
        }
      })
    });

    await errors.getByRole('button', { name: 'Close' }).click();
    await expect.element(errors).not.toBeInTheDocument();
  });
});

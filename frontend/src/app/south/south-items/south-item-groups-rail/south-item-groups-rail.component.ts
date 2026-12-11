import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';

import { NgbDropdown, NgbDropdownButtonItem, NgbDropdownItem, NgbDropdownMenu, NgbDropdownToggle } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { DateTime } from 'luxon';
import { concatMap, from, toArray } from 'rxjs';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';

import { DownloadService } from '../../../services/download.service';
import { ScanModeService } from '../../../services/scan-mode.service';
import { withCreated } from '../../../shared/form/select-or-create/select-or-create.component';
import { ModalService } from '../../../shared/modal.service';
import { NotificationService } from '../../../shared/notification.service';
import { groupScanModeId, openGroupModal, SouthItemGroup, SouthItemGroups } from '../south-item-groups';
import { GroupImportError, groupsToCsv, parseGroupsCsv } from '../south-item-groups-csv';

/** The group whose items are shown: all the items, the items without group, or the items of a group (its id) */
export type SouthItemGroupSelection = null | 'none' | string;

/**
 * The groups of the items of a south connector, beside the items table: selecting one shows its items in the table.
 * Groups are created, edited and deleted from here (through the group modal), and imported and exported from its menu.
 */
@Component({
  selector: 'oi-south-item-groups-rail',
  templateUrl: './south-item-groups-rail.component.html',
  styleUrl: './south-item-groups-rail.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, NgbDropdown, NgbDropdownToggle, NgbDropdownMenu, NgbDropdownItem, NgbDropdownButtonItem]
})
export class SouthItemGroupsRailComponent {
  private readonly modalService = inject(ModalService);
  private readonly downloadService = inject(DownloadService);
  private readonly notificationService = inject(NotificationService);
  private readonly scanModeService = inject(ScanModeService);

  /** The groups of the page, changed through it only */
  readonly groups = input.required<SouthItemGroups>();
  readonly scanModes = input.required<Array<ScanModeDTO>>();
  readonly manifest = input.required<SouthConnectorManifest>();
  /** True when the groups are saved through the API (south-detail), false when edited in memory (edit-south) */
  readonly directSave = input.required<boolean>();
  /** How many items each group has, by group id, and under `none` how many have no group */
  readonly groupItemCounts = input.required<ReadonlyMap<string, number>>();
  /** How many items the connector has */
  readonly itemCount = input.required<number>();
  readonly selected = model<SouthItemGroupSelection>(null);

  /** With the scan modes created from the group modals opened from here */
  private readonly allScanModes = computed(() => withCreated(this.scanModes(), this.scanModeService.created()));
  protected readonly entries = computed(() => {
    const counts = this.groupItemCounts();
    const scanModes = this.allScanModes();
    return this.groups()
      .list()
      .map(group => ({
        group,
        id: group.id!,
        name: group.standardSettings.name,
        schedule: scanModes.find(scanMode => scanMode.id === groupScanModeId(group))?.name ?? '',
        itemCount: counts.get(group.id!) ?? 0
      }));
  });
  protected readonly importErrors = signal<Array<GroupImportError>>([]);
  protected readonly importing = signal(false);

  constructor() {
    // the selected group is deleted: all the items are shown
    effect(() => {
      const selected = this.selected();
      if (
        selected &&
        selected !== 'none' &&
        !this.groups()
          .list()
          .some(group => group.id === selected)
      ) {
        untracked(() => this.selected.set(null));
      }
    });
  }

  protected select(selection: SouthItemGroupSelection) {
    this.selected.set(selection);
  }

  protected createGroup() {
    this.openGroupModal().subscribe(group => this.selected.set(group.id!));
  }

  protected editGroup(group: SouthItemGroup) {
    this.openGroupModal(group).subscribe();
  }

  private openGroupModal(group?: SouthItemGroup) {
    return openGroupModal(this.modalService, this.groups(), {
      scanModes: this.allScanModes(),
      manifest: this.manifest(),
      directSave: this.directSave(),
      group,
      itemCount: group ? (this.groupItemCounts().get(group.id!) ?? 0) : undefined
    });
  }

  protected exportGroups() {
    const blob = new Blob([groupsToCsv(this.groups().list(), this.allScanModes(), this.manifest())], { type: 'text/csv' });
    this.downloadService.downloadFile({ blob, name: `groups_${DateTime.now().toUTC().toFormat('yyyy_MM_dd_HH_mm_ss_SSS')}.csv` });
  }

  /** Creates the groups of the valid rows of the file, and lists the rows that are not */
  protected async importGroups(event: Event) {
    const fileInput = event.target as HTMLInputElement;
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) {
      return;
    }
    const { commands, errors } = parseGroupsCsv(await file.text(), this.groups().list(), this.allScanModes(), this.manifest());
    this.importErrors.set(errors);
    if (commands.length === 0) {
      return;
    }
    this.importing.set(true);
    from(commands)
      .pipe(
        concatMap(command => this.groups().save({ mode: 'create', group: command })),
        toArray()
      )
      .subscribe({
        next: created => this.notificationService.success('south.groups.import.success', { count: created.length.toString() }),
        complete: () => this.importing.set(false),
        error: () => this.importing.set(false)
      });
  }
}

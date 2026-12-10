import { Signal } from '@angular/core';

import { filter, Observable, switchMap } from 'rxjs';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthItemGroupCommandDTO, SouthItemGroupDTO } from '@oibus/shared/api/south-connector.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';

import { ModalService } from '../../shared/modal.service';
import { EditSouthItemGroupModalComponent } from './edit-south-item-group-modal/edit-south-item-group-modal.component';

/** A group as persisted (south-detail) or as edited in memory (edit-south). */
export type SouthItemGroup = SouthItemGroupDTO | SouthItemGroupCommandDTO;

/** The id of the scan mode of a group, as persisted or as edited in memory */
export function groupScanModeId(group: SouthItemGroup): string {
  return 'scanModeId' in group.standardSettings ? group.standardSettings.scanModeId : group.standardSettings.scanMode.id;
}

/** How many items each group has, by group id, and under `none` how many have no group */
export function countItemsByGroup(groupIds: ReadonlyArray<string | null>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const groupId of groupIds) {
    counts.set(groupId ?? 'none', (counts.get(groupId ?? 'none') ?? 0) + 1);
  }
  return counts;
}

/** What the group modal returns: the group to create, or the new values of the edited group. */
export interface SaveGroupCommand {
  mode: 'create' | 'edit';
  group: SouthItemGroupCommandDTO;
}

/**
 * The groups of a south connector, owned by the page and given to the modals that list or manage them. The modals read
 * `list` and change the groups through `save` and `delete` only: the page saves them (through the API from south-detail,
 * in memory from edit-south) and updates `list`, so that the page and every open modal show the change.
 */
export interface SouthItemGroups {
  readonly list: Signal<ReadonlyArray<SouthItemGroup>>;
  /** Creates or updates the group, then emits it once `list` contains it */
  save(command: SaveGroupCommand): Observable<SouthItemGroup>;
  /** Asks for a confirmation, deletes the group, then emits once `list` no longer contains it */
  delete(group: SouthItemGroup): Observable<void>;
}

/**
 * Opens the group modal to create a group, or to edit `group`, and saves the result through the groups of the page.
 * The edited group can also be deleted from the modal, through the groups of the page too.
 * Emits the saved group; completes without emitting if the modal is dismissed or the group deleted.
 */
export function openGroupModal(
  modalService: ModalService,
  groups: SouthItemGroups,
  options: {
    scanModes: Array<ScanModeDTO>;
    manifest: SouthConnectorManifest;
    directSave: boolean;
    group?: SouthItemGroup;
    /** How many items the edited group has, shown in the modal */
    itemCount?: number;
  }
): Observable<SouthItemGroup> {
  const modalRef = modalService.open(EditSouthItemGroupModalComponent, { backdrop: 'static' });
  const component: EditSouthItemGroupModalComponent = modalRef.componentInstance;
  component.directSave = options.directSave;
  const group = options.group;
  if (group) {
    component.prepareForEdition(options.scanModes, groups.list(), options.manifest, group, options.itemCount ?? null);
    component.deleteGroup = () => groups.delete(group);
  } else {
    component.prepareForCreation(options.scanModes, groups.list(), options.manifest);
  }
  return modalRef.result.pipe(
    // the modal closes without command once the group is deleted
    filter((command: SaveGroupCommand | null): command is SaveGroupCommand => !!command),
    switchMap(command => groups.save(command))
  );
}

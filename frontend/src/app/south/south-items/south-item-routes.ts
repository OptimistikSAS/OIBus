import { catchError, forkJoin, map, Observable, of, switchMap } from 'rxjs';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { SouthConnectorItemCommandDTO, SouthConnectorItemDTO } from '@oibus/shared/api/south-connector.model';

import { NorthConnectorService } from '../../services/north-connector.service';

/** What tells where the data of an item goes: its id (none before it is saved), its group, and what it is tested with */
export type RoutedSouthItem = Pick<SouthConnectorItemCommandDTO, 'id' | 'name' | 'settings' | 'groupId' | 'groupName'>;

/** A North with its transformers, and the data types it accepts */
export interface NorthWithTypes {
  north: NorthConnectorDTO;
  acceptedTypes: Array<string>;
}

/** The Norths with their transformers, and the data types they accept: none when they cannot be loaded */
export function loadNorthsWithTypes(northConnectorService: NorthConnectorService): Observable<Array<NorthWithTypes>> {
  return northConnectorService.list().pipe(
    switchMap(norths => (norths.length ? forkJoin(norths.map(north => northConnectorService.findById(north.id))) : of([]))),
    switchMap(norths => {
      const types = [...new Set(norths.map(north => north.type))];
      if (types.length === 0) return of([]);
      return forkJoin(types.map(type => northConnectorService.getNorthManifest(type))).pipe(
        map(manifests => norths.map(north => ({ north, acceptedTypes: manifests[types.indexOf(north.type)].types })))
      );
    }),
    catchError(() => of([]))
  );
}

/** The group of an item, saved or edited in memory */
export const groupOf = (item: SouthConnectorItemDTO | SouthConnectorItemCommandDTO): { id: string | null; name: string | null } =>
  'group' in item
    ? { id: item.group?.id ?? null, name: item.group?.standardSettings.name ?? null }
    : { id: item.groupId, name: item.groupName };

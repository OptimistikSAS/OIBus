import type { HistoryQueryItemTypedDTO } from '../../shared/model/api/history-query.model';
import type { GetUserInfo } from '../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { SouthItemSettings } from '../../shared/model/connector/south-settings.model';

import type { HistoryQueryItemEntity } from '../model/histor-query.model';
import { encryptionService } from './encryption.service';
import { southManifestList } from './south-manifests';

export const toHistoryQueryItemDTO = (
  historyQueryItem: HistoryQueryItemEntity<SouthItemSettings>,
  southType: string,
  getUserInfo: GetUserInfo
): HistoryQueryItemTypedDTO<SouthItemSettings> => {
  const southManifest = southManifestList.find(element => element.id === southType)!;
  const itemSettingsManifest = southManifest.items.rootAttribute.attributes.find(
    attribute => attribute.key === 'settings'
  )! as OIBusObjectAttribute;
  return {
    id: historyQueryItem.id,
    name: historyQueryItem.name,
    description: historyQueryItem.description,
    enabled: historyQueryItem.enabled,
    settings: encryptionService.filterSecrets<SouthItemSettings>(historyQueryItem.settings, itemSettingsManifest),
    createdBy: getUserInfo(historyQueryItem.createdBy),
    updatedBy: getUserInfo(historyQueryItem.updatedBy),
    createdAt: historyQueryItem.createdAt,
    updatedAt: historyQueryItem.updatedAt
  };
};

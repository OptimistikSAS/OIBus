import { ItemLightDTO, SouthConnectorItemDTO } from '../../../../../backend/shared/model/south-connector.model';
import {
  HistoryTransformerDTOWithOptions,
  SourceOriginSouthDTO,
  TransformerDTOWithOptions
} from '../../../../../backend/shared/model/transformer.model';

/** The id of an element copied from a connector, until the history query is saved: its transformers and items refer to it */
const temporaryId = (id: string) => `temp_${id}`;

const toTemporaryItem = (item: ItemLightDTO): ItemLightDTO => ({
  id: temporaryId(item.id),
  name: item.name,
  enabled: item.enabled,
  createdBy: item.createdBy,
  updatedBy: item.updatedBy,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

/**
 * The transformers of a North applied to a South, for a history query created from both. A history query has no group, and a
 * transformer without items applies to all of them: a transformer limited to a group lists the items of the group instead,
 * and is left out when there are none. The most specific ones come first, as the North looks for the transformer of its data
 * in this order.
 */
export function toHistoryTransformers(
  transformers: Array<TransformerDTOWithOptions>,
  south: { id: string; items: Array<SouthConnectorItemDTO> }
): Array<HistoryTransformerDTOWithOptions> {
  const ofItems: Array<HistoryTransformerDTOWithOptions> = [];
  const ofGroups: Array<HistoryTransformerDTOWithOptions> = [];
  const ofSouth: Array<HistoryTransformerDTOWithOptions> = [];

  for (const element of transformers) {
    // the transformers attached to something else are not useful for this history query
    if (element.source.type !== 'south' || (element.source as SourceOriginSouthDTO).south.id !== south.id) continue;
    const { group, items } = element.source as SourceOriginSouthDTO;
    const copy = { id: temporaryId(element.id), transformer: element.transformer, options: element.options };
    if (items.length > 0) {
      ofItems.push({ ...copy, items: items.map(toTemporaryItem) });
    } else if (group) {
      const groupItems = south.items.filter(item => item.group?.id === group.id);
      if (groupItems.length > 0) {
        ofGroups.push({ ...copy, items: groupItems.map(toTemporaryItem) });
      }
    } else {
      ofSouth.push({ ...copy, items: [] });
    }
  }
  return [...ofItems, ...ofGroups, ...ofSouth];
}

/**
 * The transformers once some items of the history query are removed: they no longer list them, and those left without any
 * item are removed too, as they would apply to all the items
 */
export function withoutRemovedItems(
  transformers: Array<HistoryTransformerDTOWithOptions>,
  remainingItems: Array<{ id: string | null }>
): Array<HistoryTransformerDTOWithOptions> {
  const remainingIds = new Set(remainingItems.map(item => item.id));
  return transformers
    .map(element => ({ ...element, items: element.items.filter(item => remainingIds.has(item.id)) }))
    .filter((element, index) => element.items.length > 0 || transformers[index].items.length === 0);
}

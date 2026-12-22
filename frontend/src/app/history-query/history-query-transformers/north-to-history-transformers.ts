import { ItemLightDTO, SouthConnectorItemDTO } from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';

import { isSouthLevel, resolveItemRouting, secretsSource, southTransformers } from '../../north/north-transformers/transformer-routing';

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
 * The transformers of a North applied to a South, for a history query created from both. A history query has no group nor
 * excluded items, and a transformer without items applies to all of them: a transformer limited to a group, or leaving some
 * items out, lists the items the North routes to it instead, and is left out when there are none. The most specific ones
 * come first, as the North looks for the transformer of its data in this order.
 */
export function toHistoryTransformers(
  transformers: Array<TransformerDTOWithOptions>,
  south: { id: string; items: Array<SouthConnectorItemDTO> }
): Array<HistoryTransformerDTOWithOptions> {
  const ofItems: Array<HistoryTransformerDTOWithOptions> = [];
  const ofGroups: Array<HistoryTransformerDTOWithOptions> = [];
  const ofSouth: Array<HistoryTransformerDTOWithOptions> = [];

  for (const element of southTransformers(transformers, south.id)) {
    const { source } = element;
    const copy = {
      id: temporaryId(element.id),
      transformer: element.transformer,
      options: element.options,
      retrieveSecretsFromTransformer: secretsSource(element)
    };
    if (source.items.length > 0) {
      ofItems.push({ ...copy, items: source.items.map(toTemporaryItem) });
    } else if (isSouthLevel(element) && !source.excludedItems?.length) {
      ofSouth.push({ ...copy, items: [] });
    } else {
      const routedItems = south.items.filter(
        item => resolveItemRouting(transformers, south.id, { id: item.id, groupId: item.group?.id ?? null })?.transformer === element
      );
      if (routedItems.length > 0) {
        (source.group ? ofGroups : ofSouth).push({ ...copy, items: routedItems.map(toTemporaryItem) });
      }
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

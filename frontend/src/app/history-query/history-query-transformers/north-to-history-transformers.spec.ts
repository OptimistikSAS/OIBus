import { describe, expect, test } from 'vitest';

import { toHistoryTransformers, withoutRemovedItems } from './north-to-history-transformers';
import testData from '../../../../../backend/src/tests/utils/test-data';
import { ItemLightDTO, SouthConnectorItemDTO } from '../../../../../backend/shared/model/south-connector.model';
import { SourceOriginSouthDTO, TransformerDTOWithOptions } from '../../../../../backend/shared/model/transformer.model';

const southItem = (id: string, groupId: string | null) =>
  ({
    ...testData.south.list[0].items[0],
    id,
    name: id,
    group: groupId ? { id: groupId } : null
  }) as unknown as SouthConnectorItemDTO;
/** i1 and i2 in the group g1, and i3 without group */
const south = { id: 'southId1', items: [southItem('i1', 'g1'), southItem('i2', 'g1'), southItem('i3', null)] };
const item = (id: string) => ({ id, name: id, enabled: true }) as ItemLightDTO;
const link = (id: string, source: Partial<SourceOriginSouthDTO>, southId = 'southId1') =>
  ({
    id,
    transformer: testData.transformers.list[0],
    options: { option: id },
    source: { type: 'south', south: { id: southId }, items: [], ...source }
  }) as unknown as TransformerDTOWithOptions;
const inGroup = (id: string) => ({ group: { id, name: id } });

/** The id of each history transformer, with the ids of its items */
const convert = (...transformers: Array<TransformerDTOWithOptions>) =>
  toHistoryTransformers(transformers, south).map(element => [element.id, element.items.map(element => element.id)]);

describe('toHistoryTransformers', () => {
  test('should keep the transformers of the south, with temporary ids', () => {
    const otherSource = { ...link('api', {}), source: { type: 'oibus-api', dataSourceId: 'id' } } as TransformerDTOWithOptions;
    const transformers = [link('items', { items: [item('i1')] }), link('otherSouth', {}, 'southId2'), otherSource, link('south', {})];

    expect(toHistoryTransformers(transformers, south)).toEqual([
      {
        id: 'temp_items',
        transformer: testData.transformers.list[0],
        options: { option: 'items' },
        items: [{ ...item('i1'), id: 'temp_i1' }]
      },
      { id: 'temp_south', transformer: testData.transformers.list[0], options: { option: 'south' }, items: [] }
    ]);
  });

  test('should list the items of the group of a transformer', () => {
    expect(convert(link('group', inGroup('g1')))).toEqual([['temp_group', ['temp_i1', 'temp_i2']]]);
  });

  test('should leave out the transformer of an empty group, instead of applying it to all the items', () => {
    expect(convert(link('emptyGroup', inGroup('g2')))).toEqual([]);
  });

  test('should put the most specific transformers first', () => {
    expect(convert(link('south', {}), link('group', inGroup('g1')), link('items', { items: [item('i1')] }))).toEqual([
      ['temp_items', ['temp_i1']],
      ['temp_group', ['temp_i1', 'temp_i2']],
      ['temp_south', []]
    ]);
  });
});

describe('withoutRemovedItems', () => {
  test('should no longer list the removed items, nor keep a transformer whose items are all removed', () => {
    const transformers = toHistoryTransformers(
      [link('some', { items: [item('i1'), item('i2')] }), link('removed', { items: [item('i3')] }), link('south', {})],
      south
    );

    expect(withoutRemovedItems(transformers, [{ id: 'temp_i1' }])).toEqual([
      { ...transformers[0], items: [transformers[0].items[0]] },
      transformers[2]
    ]);
  });
});

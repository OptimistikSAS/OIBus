import { describe, expect, test } from 'vitest';

import { ItemLightDTO, SouthConnectorItemDTO, SouthItemGroupDTO } from '@oibus/shared/api/south-connector.model';
import { SourceOriginSouthDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';

import { buildTransformerWithSecret } from '../../../test/builders';
import testData from '../../../test/test-data';
import { toHistoryTransformers, withoutRemovedItems } from './north-to-history-transformers';

const group = (id: string): SouthItemGroupDTO => ({
  id,
  standardSettings: { name: id, scanMode: testData.scanMode.list[0] },
  historySettings: {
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
  },
  createdBy: { id: '', friendlyName: '' },
  updatedBy: { id: '', friendlyName: '' },
  createdAt: '',
  updatedAt: ''
});
const southItem = (id: string, itemGroup: SouthItemGroupDTO | null): SouthConnectorItemDTO => ({
  ...testData.south.list[0].items[0],
  id,
  name: id,
  group: itemGroup
});
const g1 = group('g1');
/** i1, i2 and i3 in the group g1, and i4 without group */
const south = {
  id: testData.south.list[0].id,
  items: [southItem('i1', g1), southItem('i2', g1), southItem('i3', g1), southItem('i4', null)]
};
const item = (id: string): ItemLightDTO => ({
  id,
  name: id,
  enabled: true,
  createdBy: { id: '', friendlyName: '' },
  updatedBy: { id: '', friendlyName: '' },
  createdAt: '',
  updatedAt: ''
});
const link = (id: string, source: Partial<SourceOriginSouthDTO>): TransformerDTOWithOptions => ({
  id,
  transformer: testData.transformers.customList[0],
  options: { option: id },
  source: { type: 'south', south: testData.south.listLight[0], items: [], ...source }
});
const inGroup = (id: string) => ({ group: { id, name: id } });

/** The id of each history transformer, with the ids of its items */
const convert = (...transformers: Array<TransformerDTOWithOptions>) =>
  toHistoryTransformers(transformers, south).map(element => [element.id, element.items.map(element => element.id)]);

describe('toHistoryTransformers', () => {
  test('should keep the transformers of the south, with temporary ids', () => {
    const items = [item('i1')];
    expect(
      toHistoryTransformers(
        [link('items', { items }), link('otherSouth', { south: testData.south.listLight[1] }), link('south', {})],
        south
      )
    ).toEqual([
      {
        id: 'temp_items',
        transformer: testData.transformers.customList[0],
        options: { option: 'items' },
        items: [{ ...items[0], id: 'temp_i1' }]
      },
      { id: 'temp_south', transformer: testData.transformers.customList[0], options: { option: 'south' }, items: [] }
    ]);
  });

  test('should keep the secrets of the transformers', () => {
    const transformer = link('south', {});
    const withSecret = { ...transformer, transformer: buildTransformerWithSecret(transformer.transformer) };

    expect(toHistoryTransformers([withSecret], south)[0].retrieveSecretsFromTransformer).toBe('south');
  });

  test('should list the items of the group of a transformer', () => {
    expect(convert(link('group', inGroup('g1')))).toEqual([['temp_group', ['temp_i1', 'temp_i2', 'temp_i3']]]);
  });

  test('should leave out the transformer of an empty group, instead of applying it to all the items', () => {
    expect(convert(link('emptyGroup', inGroup('g2')))).toEqual([]);
  });

  test('should not list the excluded items', () => {
    expect(convert(link('group', { ...inGroup('g1'), excludedItems: [item('i2')] }))).toEqual([['temp_group', ['temp_i1', 'temp_i3']]]);
    expect(convert(link('south', { excludedItems: [item('i2')] }))).toEqual([['temp_south', ['temp_i1', 'temp_i3', 'temp_i4']]]);
  });

  test('should keep each item on the transformer the north routes it to, the most specific transformers first', () => {
    expect(
      convert(
        link('southWithout4', { excludedItems: [item('i4')] }),
        link('south', {}),
        link('group', { ...inGroup('g1'), excludedItems: [item('i3')] }),
        link('items', { items: [item('i1')] })
      )
    ).toEqual([
      ['temp_items', ['temp_i1']],
      ['temp_group', ['temp_i2']],
      ['temp_southWithout4', ['temp_i3']],
      ['temp_south', []]
    ]);
  });

  test('should leave out a transformer the north never uses', () => {
    expect(convert(link('south', {}), link('southWithout1', { excludedItems: [item('i1')] }))).toEqual([['temp_south', []]]);
  });
});

describe('withoutRemovedItems', () => {
  test('should no longer list the removed items, nor keep a transformer whose items are all removed', () => {
    const transformers = toHistoryTransformers(
      [link('some', { items: [item('i1'), item('i2')] }), link('removed', { items: [item('i3')] }), link('south', {})],
      south
    );

    expect(withoutRemovedItems(transformers, [{ id: 'temp_i1' }, { id: 'temp_i4' }])).toEqual([
      { ...transformers[0], items: [{ ...item('i1'), id: 'temp_i1' }] },
      transformers[2]
    ]);
  });
});

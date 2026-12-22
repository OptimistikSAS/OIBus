import { describe, expect, test } from 'vitest';

import { ItemLightDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { OIBusAttribute } from '@oibus/shared/connector/form.model';

import { buildTransformerWithSecret } from '../../../test/builders';
import testData from '../../../test/test-data';
import {
  addOrMergeTransformer,
  applyTransformerChanges,
  findDefaultTransformer,
  groupLevelTransformers,
  hasSecret,
  itemLevelTransformers,
  resolveItemRouting,
  secretsSource,
  southCoverage,
  southLevelTransformers,
  transformerChanges,
  unusedTransformerIds
} from './transformer-routing';

const south = testData.south.listLight[0];
const otherSouth = testData.south.listLight[1];
const item = (id: string): ItemLightDTO => ({
  id,
  name: id,
  enabled: true,
  createdBy: { id: '', friendlyName: '' },
  updatedBy: { id: '', friendlyName: '' },
  createdAt: '',
  updatedAt: ''
});
const link = (id: string, source: Partial<Extract<TransformerDTOWithOptions['source'], { type: 'south' }>>): TransformerDTOWithOptions => ({
  id,
  transformer: testData.transformers.customList[0],
  options: {},
  source: { type: 'south', south, items: [], ...source }
});
const standard = (
  functionName: string,
  inputType: TransformerDTO['inputType'],
  outputType: TransformerDTO['outputType']
): TransformerDTO => ({
  id: functionName,
  type: 'standard',
  functionName,
  inputType,
  outputType,
  manifest: testData.transformers.customList[0].manifest
});

describe('transformer routing', () => {
  describe('resolveItemRouting', () => {
    const transformers = [
      link('otherSouth', { south: otherSouth }),
      link('group', { group: { id: 'g1', name: 'Group 1' }, excludedItems: [item('i2')] }),
      link('items', { items: [item('i1')] }),
      link('southWithout3', { excludedItems: [item('i3')] }),
      link('south', {})
    ];

    test('should route an item to its own transformer, then its group one, then its south one', () => {
      expect(resolveItemRouting(transformers, south.id, { id: 'i1', groupId: 'g1' })).toEqual({
        transformer: transformers[2],
        level: 'item'
      });
      expect(resolveItemRouting(transformers, south.id, { id: 'i4', groupId: 'g1' })).toEqual({
        transformer: transformers[1],
        level: 'group'
      });
      expect(resolveItemRouting(transformers, south.id, { id: 'i4', groupId: null })).toEqual({
        transformer: transformers[3],
        level: 'south'
      });
    });

    test('should skip the transformers leaving the item out', () => {
      expect(resolveItemRouting(transformers, south.id, { id: 'i2', groupId: 'g1' })).toEqual({
        transformer: transformers[3],
        level: 'south'
      });
      expect(resolveItemRouting(transformers, south.id, { id: 'i3', groupId: null })).toEqual({
        transformer: transformers[4],
        level: 'south'
      });
      expect(resolveItemRouting([transformers[1]], south.id, { id: 'i2', groupId: 'g1' })).toBeNull();
      expect(resolveItemRouting([], south.id, { id: 'i1', groupId: null })).toBeNull();
    });
  });

  test('should tell whether the data of a south reaches the north', () => {
    expect(southCoverage([], south.id)).toBe('none');
    expect(southCoverage([link('other', { south: otherSouth })], south.id)).toBe('none');
    expect(southCoverage([link('items', { items: [item('i1')] })], south.id)).toBe('some');
    expect(southCoverage([link('group', { group: { id: 'g1', name: 'Group 1' } })], south.id)).toBe('some');
    expect(southCoverage([link('south', { excludedItems: [item('i1')] })], south.id)).toBe('all');
    expect(southCoverage([{ ...link('api', {}), source: { type: 'oibus-api' } }], south.id)).toBe('none');
  });

  test('should find the transformers of each scope of a south', () => {
    const transformers = [
      link('south', {}),
      link('group', { group: { id: 'g1', name: 'Group 1' } }),
      link('items', { items: [item('i1')] })
    ];

    expect(southLevelTransformers(transformers, south.id)).toEqual([transformers[0]]);
    expect(groupLevelTransformers(transformers, south.id, 'g1')).toEqual([transformers[1]]);
    expect(itemLevelTransformers(transformers, south.id)).toEqual([transformers[2]]);
  });

  test('should find the transformers which are never used', () => {
    const api = (id: string, dataSourceId?: string): TransformerDTOWithOptions => ({
      ...link(id, {}),
      source: { type: 'oibus-api', dataSourceId }
    });
    const setpoints = (id: string): TransformerDTOWithOptions => ({ ...link(id, {}), source: { type: 'oianalytics-setpoint' } });
    const transformers = [
      link('south', {}),
      link('southAgain', {}),
      link('southExcluding', { south: otherSouth, excludedItems: [item('i1')] }),
      link('southAfterExcluding', { south: otherSouth }),
      link('group', { group: { id: 'g1', name: 'Group 1' } }),
      link('groupAgain', { group: { id: 'g1', name: 'Group 1' } }),
      link('items', { items: [item('i1'), item('i2')] }),
      link('someItemsAgain', { items: [item('i2'), item('i3')] }),
      link('itemsAgain', { items: [item('i1')] }),
      api('api'),
      api('apiAgain'),
      api('dataSource', 'ds1'),
      setpoints('setpoints'),
      setpoints('setpointsAgain')
    ];

    expect([...unusedTransformerIds(transformers)]).toEqual(['southAgain', 'groupAgain', 'itemsAgain', 'apiAgain', 'setpointsAgain']);
  });

  describe('findDefaultTransformer', () => {
    const transformers = [
      standard('file-to-file', 'file', 'file'),
      standard('record-list-to-file', 'record-list', 'file'),
      standard('record-list-to-oianalytics', 'record-list', 'oianalytics'),
      standard('file-to-oianalytics', 'file', 'oianalytics'),
      standard('record-list-to-mqtt', 'record-list', 'mqtt'),
      standard('record-list-to-opcua', 'record-list', 'opcua'),
      standard('file-to-mqtt', 'file', 'mqtt'),
      testData.transformers.customList[0]
    ];
    const defaultOf = (dataType: TransformerDTO['inputType'] | null, northTypes: Array<string>) =>
      findDefaultTransformer(transformers, dataType, northTypes)?.id ?? null;

    test('should send files as they are when the north accepts files', () => {
      expect(defaultOf('file', ['file', 'oianalytics'])).toBe('file-to-file');
    });

    test("should propose the only transformer producing the north's own format", () => {
      expect(defaultOf('record-list', ['file', 'oianalytics'])).toBe('record-list-to-oianalytics');
      expect(defaultOf('file', ['mqtt'])).toBe('file-to-mqtt');
    });

    test('should fall back to the passthrough of the data type', () => {
      expect(defaultOf('record-list', ['file', 'record-list'])).toBe('record-list-to-file');
    });

    test('should not propose anything without obvious choice', () => {
      expect(defaultOf(null, ['file'])).toBeNull();
      expect(defaultOf('record-list', ['mqtt', 'opcua'])).toBeNull();
    });
  });

  describe('changes', () => {
    test('should tell the transformers added, edited and removed', () => {
      const [first, second, third] = [link('t1', {}), link('t2', { items: [item('i1')] }), link('t3', { group: { id: 'g', name: 'g' } })];
      const edited = { ...second, options: { changed: true } };
      const added = link('temp_1', { items: [item('i2')] });

      expect(transformerChanges([first, second, third], [first, edited, added])).toEqual({ saved: [edited, added], removed: [third] });
      expect(transformerChanges([first], [first])).toEqual({ saved: [], removed: [] });
    });

    test('should apply the changes, an edited transformer keeping its place and a new one coming last', () => {
      const [first, second, third] = [link('t1', {}), link('t2', {}), link('t3', {})];
      const edited = { ...second, options: { changed: true } };
      const added = link('temp_1', {});

      expect(applyTransformerChanges([first, second, third], { saved: [edited, added], removed: [first] })).toEqual([edited, third, added]);
    });

    test('should add the items of a transformer to the one handling items the same way', () => {
      const listed = link('t1', { items: [item('i1')] });
      const other = link('t2', {});

      expect(addOrMergeTransformer([listed, other], link('temp_1', { items: [item('i1'), item('i2')] }))).toEqual([
        { ...listed, source: { ...listed.source, items: [item('i1'), item('i2')] } },
        other
      ]);
      // other options, another group or another south: a transformer is added
      const withOptions = link('temp_2', { items: [item('i3')] });
      withOptions.options = { other: true };
      expect(addOrMergeTransformer([listed], withOptions)).toEqual([listed, withOptions]);
      const group = link('temp_3', { group: { id: 'g', name: 'g' }, items: [] });
      expect(addOrMergeTransformer([listed], group)).toEqual([listed, group]);
      const otherSouthItems = link('temp_4', { south: otherSouth, items: [item('i4')] });
      expect(addOrMergeTransformer([listed], otherSouthItems)).toEqual([listed, otherSouthItems]);
    });

    test('should not merge transformers with a secret, which may differ', () => {
      const withSecret = (id: string, itemId: string): TransformerDTOWithOptions => {
        const transformer = link(id, { items: [item(itemId)] });
        return { ...transformer, transformer: buildTransformerWithSecret(transformer.transformer), options: { token: '' } };
      };
      const [listed, added] = [withSecret('t1', 'i1'), withSecret('temp_1', 'i2')];

      expect(addOrMergeTransformer([listed], added)).toEqual([listed, added]);
    });
  });

  describe('secrets', () => {
    const { manifest } = buildTransformerWithSecret(testData.transformers.customList[0]);
    const without = { ...manifest, attributes: [] };

    test('should tell whether an option is secret, at any level', () => {
      const array: OIBusAttribute = {
        type: 'array',
        key: 'array',
        translationKey: '',
        paginate: false,
        numberOfElementPerPage: 20,
        validators: [],
        rootAttribute: manifest
      };
      expect(hasSecret(manifest)).toBe(true);
      expect(hasSecret({ ...without, attributes: [manifest] })).toBe(true);
      expect(hasSecret({ ...without, attributes: [array] })).toBe(true);
      expect(hasSecret({ ...without, attributes: [{ ...array, rootAttribute: without }] })).toBe(false);
      expect(hasSecret(without)).toBe(false);
    });

    test('should give the saved transformer holding the secrets', () => {
      const transformer = buildTransformerWithSecret(testData.transformers.customList[0]);

      expect(secretsSource({ id: 't1', transformer })).toBe('t1');
      expect(secretsSource({ id: 'temp_1', transformer, retrieveSecretsFromTransformer: 't1' })).toBe('t1');
      expect(secretsSource({ id: 'temp_1', transformer })).toBeUndefined();
      expect(secretsSource({ id: '', transformer })).toBeUndefined();
      expect(secretsSource({ id: 't1', transformer: { ...transformer, manifest: without } })).toBeUndefined();
    });
  });
});
